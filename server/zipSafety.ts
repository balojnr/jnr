import zlib from 'zlib';

export const MAX_DOCX_COMPRESSED_BYTES = 10 * 1024 * 1024; // 10 MB compressed entry cap
export const MAX_DOCX_UNCOMPRESSED_BYTES = 10 * 1024 * 1024; // 10 MB XML output cap

export function cleanWordDocumentXml(xml: string): string {
  return xml
    .replace(/<\/w:p>/g, '\n')
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function inflateRawCapped(
  compressedSlice: Buffer,
  maxBytes = MAX_DOCX_UNCOMPRESSED_BYTES
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (compressedSlice.length > MAX_DOCX_COMPRESSED_BYTES) {
      reject(new Error('Compressed DOCX entry exceeds safe limit.'));
      return;
    }

    const inflater = zlib.createInflateRaw({ maxOutputLength: maxBytes });
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      inflater.destroy();
      reject(err);
    };

    inflater.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        fail(new Error('Decompressed DOCX XML exceeds safe 10 MB limit.'));
        return;
      }
      chunks.push(chunk);
    });

    inflater.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, totalBytes));
    });

    inflater.on('error', (err) => {
      fail(err instanceof Error ? err : new Error(String(err)));
    });

    inflater.end(compressedSlice);
  });
}

/**
 * Streaming, size-capped ZIP/XML fallback DOCX text extractor when mammoth cannot parse an archive.
 */
export async function extractDocxTextFromZipBuffer(
  buf: Buffer,
  maxUncompressedBytes = MAX_DOCX_UNCOMPRESSED_BYTES
): Promise<string> {
  try {
    if (buf.length < 30 || buf.length > MAX_DOCX_COMPRESSED_BYTES * 2) return '';

    // 1. Scan ZIP End of Central Directory (PK\x05\x06) from the tail
    const searchStart = Math.max(0, buf.length - 65558);
    let eocdOffset = -1;
    for (let pos = buf.length - 22; pos >= searchStart; pos--) {
      if (
        buf[pos] === 0x50 &&
        buf[pos + 1] === 0x4b &&
        buf[pos + 2] === 0x05 &&
        buf[pos + 3] === 0x06
      ) {
        eocdOffset = pos;
        break;
      }
    }

    if (eocdOffset >= 0) {
      const cdSize = buf.readUInt32LE(eocdOffset + 12);
      const cdOffset = buf.readUInt32LE(eocdOffset + 16);
      const cdEnd = Math.min(buf.length, cdOffset + cdSize);
      let cursor = cdOffset;

      while (cursor + 46 <= cdEnd) {
        if (
          buf[cursor] !== 0x50 ||
          buf[cursor + 1] !== 0x4b ||
          buf[cursor + 2] !== 0x01 ||
          buf[cursor + 3] !== 0x02
        ) {
          break;
        }
        const compression = buf.readUInt16LE(cursor + 10);
        const compressedSize = buf.readUInt32LE(cursor + 20);
        const nameLen = buf.readUInt16LE(cursor + 28);
        const extraLen = buf.readUInt16LE(cursor + 30);
        const commentLen = buf.readUInt16LE(cursor + 32);
        const localHeaderOffset = buf.readUInt32LE(cursor + 42);
        const entryName = buf.toString('utf8', cursor + 46, cursor + 46 + nameLen);

        if (
          entryName === 'word/document.xml' &&
          compressedSize > 0 &&
          compressedSize <= MAX_DOCX_COMPRESSED_BYTES &&
          localHeaderOffset + 30 <= buf.length
        ) {
          const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
          const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
          const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
          const dataEnd = dataStart + compressedSize;
          if (dataEnd <= buf.length) {
            const compressedSlice = buf.subarray(dataStart, dataEnd);
            const xmlBuf =
              compression === 0
                ? compressedSlice.subarray(0, maxUncompressedBytes)
                : await inflateRawCapped(compressedSlice, maxUncompressedBytes);
            return cleanWordDocumentXml(xmlBuf.toString('utf8'));
          }
        }
        cursor += 46 + nameLen + extraLen + commentLen;
      }
    }

    // 2. Fallback: sequential Local File Header scan
    let offset = 0;
    while (offset + 30 <= buf.length) {
      if (
        buf[offset] !== 0x50 ||
        buf[offset + 1] !== 0x4b ||
        buf[offset + 2] !== 0x03 ||
        buf[offset + 3] !== 0x04
      ) {
        break;
      }
      const compression = buf.readUInt16LE(offset + 8);
      const compressedSize = buf.readUInt32LE(offset + 18);
      const fileNameLength = buf.readUInt16LE(offset + 26);
      const extraLength = buf.readUInt16LE(offset + 28);
      const nameStart = offset + 30;
      const nameEnd = nameStart + fileNameLength;
      const entryName = buf.toString('utf8', nameStart, nameEnd);
      const dataStart = nameEnd + extraLength;
      const dataEnd = dataStart + compressedSize;

      if (
        entryName === 'word/document.xml' &&
        compressedSize > 0 &&
        compressedSize <= MAX_DOCX_COMPRESSED_BYTES &&
        dataEnd <= buf.length
      ) {
        const compressedSlice = buf.subarray(dataStart, dataEnd);
        const xmlBuf =
          compression === 0
            ? compressedSlice.subarray(0, maxUncompressedBytes)
            : await inflateRawCapped(compressedSlice, maxUncompressedBytes);
        return cleanWordDocumentXml(xmlBuf.toString('utf8'));
      }

      if (compressedSize === 0 && (buf.readUInt16LE(offset + 6) & 0x08) !== 0) {
        break;
      }
      offset = dataEnd;
    }
  } catch {
    // Ignore malformed or oversized zip structures
  }
  return '';
}
