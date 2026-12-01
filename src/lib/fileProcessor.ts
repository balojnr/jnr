import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import JSZip from 'jszip';
import { inferMimeType, VAULT_LIMITS } from '../types/vault';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface ProcessedUploadFile {
  file: File;
  mimeType: string;
  contentText?: string;
  base64Data?: string;
  kind: 'text' | 'pdf' | 'docx' | 'image';
  compressedBytes?: number;
}

const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'csv', 'json', 'log']);
const MAX_IMAGE_WIDTH = 1600;
const INITIAL_JPEG_QUALITY = 0.75;
const TARGET_IMAGE_BYTES = 500 * 1024;
const MAX_EXTRACTED_CHARS = 60_000;

function checkAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new DOMException('Operation aborted', 'AbortError');
  }
}

export function isPlainTextFile(file: File): boolean {
  if (file.type.startsWith('text/') || file.type === 'application/json') return true;
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  return TEXT_EXTENSIONS.has(ext);
}

export function isImageFile(file: File): boolean {
  if (file.type.startsWith('image/')) return true;
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  return ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'webp';
}

export function isPdfFile(file: File): boolean {
  if (file.type === 'application/pdf') return true;
  return file.name.toLowerCase().endsWith('.pdf');
}

export function isDocxFile(file: File): boolean {
  if (file.type.includes('wordprocessingml')) return true;
  return file.name.toLowerCase().endsWith('.docx');
}

function readWithFileReader<T extends string | ArrayBuffer>(
  file: Blob,
  mode: 'text' | 'arrayBuffer' | 'dataUrl',
  signal?: AbortSignal
): Promise<T> {
  return new Promise((resolve, reject) => {
    checkAborted(signal);
    const reader = new FileReader();

    const onAbort = () => {
      try {
        reader.abort();
      } catch {
        // Ignore
      }
      reject(new DOMException('File read timed out or was canceled.', 'AbortError'));
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    reader.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      resolve(reader.result as T);
    };

    reader.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('Unable to read the selected file from your device.'));
    };

    if (mode === 'text') reader.readAsText(file);
    else if (mode === 'arrayBuffer') reader.readAsArrayBuffer(file);
    else reader.readAsDataURL(file);
  });
}

export async function blobToBase64String(blob: Blob, signal?: AbortSignal): Promise<string> {
  const dataUrl = await readWithFileReader<string>(blob, 'dataUrl', signal);
  const comma = dataUrl.indexOf(',');
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}

function loadHtmlImage(src: string, signal?: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    checkAborted(signal);
    const img = new Image();
    const onAbort = () => reject(new DOMException('Image compression aborted.', 'AbortError'));
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    img.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      resolve(img);
    };
    img.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('Could not decode image file.'));
    };
    img.src = src;
  });
}

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Failed to compress image on canvas.'));
          return;
        }
        resolve(blob);
      },
      'image/jpeg',
      quality
    );
  });
}

async function compressImageInBrowser(
  file: File,
  signal?: AbortSignal
): Promise<{ file: File; base64Data: string }> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadHtmlImage(objectUrl, signal);
    const origW = img.naturalWidth || img.width || 1;
    const origH = img.naturalHeight || img.height || 1;

    const renderScaled = async (maxDim: number, quality: number): Promise<Blob> => {
      const scale = Math.min(1, maxDim / Math.max(origW, origH));
      const targetW = Math.max(1, Math.round(origW * scale));
      const targetH = Math.max(1, Math.round(origH * scale));
      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Canvas 2D context is unavailable.');
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.drawImage(img, 0, 0, targetW, targetH);
      return canvasToJpegBlob(canvas, quality);
    };

    let compressedBlob = await renderScaled(MAX_IMAGE_WIDTH, INITIAL_JPEG_QUALITY);
    if (compressedBlob.size > TARGET_IMAGE_BYTES) {
      const tighterBlob = await renderScaled(1280, 0.6);
      if (tighterBlob.size < compressedBlob.size) {
        compressedBlob = tighterBlob;
      }
    }

    const baseName = file.name.replace(/\.[^/.]+$/, '') || 'note-image';
    const compressedFile = new File([compressedBlob], `${baseName}.jpg`, {
      type: 'image/jpeg',
      lastModified: file.lastModified || Date.now(),
    });
    const base64Data = await blobToBase64String(compressedBlob, signal);
    return { file: compressedFile, base64Data };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function compressImageFile(
  file: File,
  signal?: AbortSignal
): Promise<{
  file: File;
  mimeType: string;
  base64Data: string;
  dataUrl: string;
}> {
  if (!isImageFile(file)) {
    throw new Error('Please choose a PNG, JPG, or WEBP image.');
  }
  if (file.size <= 0) {
    throw new Error(`"${file.name}" is empty (0 bytes).`);
  }
  if (file.size > VAULT_LIMITS.MAX_FILE_BYTES) {
    const maxMb = Math.round(VAULT_LIMITS.MAX_FILE_BYTES / (1024 * 1024));
    throw new Error(`Image must be ${maxMb} MB or smaller.`);
  }
  const { file: compressedFile, base64Data } = await compressImageInBrowser(file, signal);
  return {
    file: compressedFile,
    mimeType: 'image/jpeg',
    base64Data,
    dataUrl: `data:image/jpeg;base64,${base64Data}`,
  };
}

async function extractPdfTextFromBuffer(
  buffer: ArrayBuffer,
  signal?: AbortSignal
): Promise<string> {
  checkAborted(signal);
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
  });

  const onAbort = () => {
    void loadingTask.destroy();
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const pdf = await loadingTask.promise;
    const maxPages = Math.min(pdf.numPages, 150);
    const chunks: string[] = [];
    let totalLen = 0;

    for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
      checkAborted(signal);
      const page = await pdf.getPage(pageNum);
      const textContent = await page.getTextContent();
      const pageText = textContent.items
        .map((item) => ('str' in item ? String(item.str) : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (pageText) {
        const block = `[Page ${pageNum}]\n${pageText}`;
        chunks.push(block);
        totalLen += block.length + 2;
        if (totalLen >= MAX_EXTRACTED_CHARS) break;
      }
    }

    return chunks.join('\n\n').slice(0, MAX_EXTRACTED_CHARS).trim();
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try {
      await loadingTask.destroy();
    } catch {
      // Ignore cleanup errors
    }
  }
}

async function extractDocxTextFromBuffer(
  buffer: ArrayBuffer,
  signal?: AbortSignal
): Promise<string> {
  checkAborted(signal);
  const zip = await JSZip.loadAsync(buffer);
  const docEntry = zip.file('word/document.xml');
  if (!docEntry) return '';

  const xmlString = await docEntry.async('string');
  checkAborted(signal);

  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(xmlString, 'application/xml');
  const paragraphs = Array.from(xmlDoc.getElementsByTagName('w:p'));

  if (paragraphs.length === 0) {
    const allTexts = Array.from(xmlDoc.getElementsByTagName('w:t')).map(
      (n) => n.textContent || ''
    );
    return allTexts.join(' ').replace(/\s+/g, ' ').trim().slice(0, MAX_EXTRACTED_CHARS);
  }

  const lines: string[] = [];
  for (const p of paragraphs) {
    const textNodes = Array.from(p.getElementsByTagName('w:t'));
    const line = textNodes.map((t) => t.textContent || '').join('').trim();
    if (line) lines.push(line);
  }
  return lines.join('\n\n').slice(0, MAX_EXTRACTED_CHARS).trim();
}

export async function processFileForUpload(
  file: File,
  options?: {
    signal?: AbortSignal;
    onMilestone?: (pct: number, status: string) => void;
  }
): Promise<ProcessedUploadFile> {
  const signal = options?.signal;
  checkAborted(signal);

  if (file.size <= 0) {
    throw new Error(`"${file.name}" is empty (0 bytes).`);
  }
  if (file.size > VAULT_LIMITS.MAX_FILE_BYTES) {
    const maxMb = Math.round(VAULT_LIMITS.MAX_FILE_BYTES / (1024 * 1024));
    throw new Error(`"${file.name}" exceeds the ${maxMb} MB file size limit.`);
  }

  const resolvedMime = inferMimeType(file.name, file.type);

  if (isPlainTextFile(file)) {
    options?.onMilestone?.(10, `Reading ${file.name}...`);
    const text = await readWithFileReader<string>(file, 'text', signal);
    if (!text.trim()) {
      throw new Error(`"${file.name}" contains no readable text.`);
    }
    options?.onMilestone?.(40, `Extracted text from ${file.name}...`);
    return {
      file,
      mimeType: resolvedMime,
      contentText: text.slice(0, MAX_EXTRACTED_CHARS),
      kind: 'text',
    };
  }

  if (isImageFile(file)) {
    options?.onMilestone?.(10, `Reading ${file.name}...`);
    await readWithFileReader<ArrayBuffer>(file, 'arrayBuffer', signal);
    options?.onMilestone?.(25, `Compressing ${file.name} for fast upload...`);
    const { file: compressedFile, base64Data } = await compressImageInBrowser(file, signal);
    options?.onMilestone?.(40, `Compressed ${file.name}...`);
    return {
      file: compressedFile,
      mimeType: 'image/jpeg',
      base64Data,
      kind: 'image',
      compressedBytes: compressedFile.size,
    };
  }

  if (isPdfFile(file)) {
    options?.onMilestone?.(10, `Reading ${file.name}...`);
    const buffer = await readWithFileReader<ArrayBuffer>(file, 'arrayBuffer', signal);
    options?.onMilestone?.(25, `Extracting PDF text in browser...`);
    let extracted = '';
    try {
      extracted = await extractPdfTextFromBuffer(buffer, signal);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      extracted = '';
    }
    options?.onMilestone?.(40, `Prepared ${file.name}...`);

    if (extracted.length >= 20) {
      return {
        file,
        mimeType: 'application/pdf',
        contentText: extracted,
        kind: 'pdf',
      };
    }

    // Scanned / image-only PDF fallback: only attach binary if small enough for API route (< 3 MB)
    if (file.size <= 3 * 1024 * 1024) {
      const base64Data = await blobToBase64String(file, signal);
      return {
        file,
        mimeType: 'application/pdf',
        base64Data,
        kind: 'pdf',
      };
    }

    return {
      file,
      mimeType: 'application/pdf',
      contentText: `PDF file "${file.name}" (${(file.size / (1024 * 1024)).toFixed(2)} MB) saved. No embedded text layer was detected (the pages appear to be scanned images).`,
      kind: 'pdf',
    };
  }

  if (isDocxFile(file)) {
    options?.onMilestone?.(10, `Reading ${file.name}...`);
    const buffer = await readWithFileReader<ArrayBuffer>(file, 'arrayBuffer', signal);
    options?.onMilestone?.(25, `Extracting Word document text...`);
    let extracted = '';
    try {
      extracted = await extractDocxTextFromBuffer(buffer, signal);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      extracted = '';
    }
    options?.onMilestone?.(40, `Prepared ${file.name}...`);
    return {
      file,
      mimeType: resolvedMime,
      contentText:
        extracted ||
        `Word document "${file.name}" saved. No plain XML text could be extracted automatically.`,
      kind: 'docx',
    };
  }

  throw new Error(
    `Unsupported file "${file.name}". Please upload PDF, DOCX, TXT, MD, CSV, PNG, JPG, or WEBP.`
  );
}
