import type { CourseFolder, LectureNote } from '../types/vault';
import { getCanonicalPublicOrigin } from './shareUrl';

export interface SharedCourseNotePayload {
  title: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  contentText: string;
  topics: string[];
}

export interface SharedCourseBundle {
  code: string;
  name: string;
  color: string;
  notes: SharedCourseNotePayload[];
}

interface CompactSharedPayload {
  v: 1;
  c: string;
  n: string;
  k: string;
  d: Array<{
    t: string;
    f: string;
    m: string;
    s: number;
    x: string;
    g: string[];
  }>;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function compressDeflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate-raw');
  const writer = cs.writable.getWriter();
  await writer.write(new Uint8Array(bytes));
  await writer.close();
  const buffer = await new Response(cs.readable).arrayBuffer();
  return new Uint8Array(buffer);
}

const MAX_SHARE_DECOMPRESSED_BYTES = 1024 * 1024; // 1 MB hard cap

async function decompressDeflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.byteLength > 256 * 1024) {
    throw new Error('Shared course token is too large.');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const writePromise = writer
    .write(new Uint8Array(bytes))
    .then(() => writer.close());

  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > MAX_SHARE_DECOMPRESSED_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw new Error('Shared course data exceeds safe size limit.');
        }
        chunks.push(value);
      }
    }
    await writePromise;
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export async function encodeCourseShareToken(
  course: CourseFolder,
  courseNotes: LectureNote[]
): Promise<string> {
  const MAX_SAFE_TOKEN_LEN = 7400;
  let noteLimit = Math.min(20, courseNotes.length);
  let totalBudget = 16000;

  for (let attempt = 0; attempt < 5; attempt++) {
    const cappedNotes = courseNotes.slice(0, noteLimit);
    const perNoteBudget = Math.max(
      240,
      Math.floor(totalBudget / Math.max(1, cappedNotes.length))
    );

    const compact: CompactSharedPayload = {
      v: 1,
      c: course.code,
      n: course.name || course.code,
      k: course.color || '#2563EB',
      d: cappedNotes.map((note) => ({
        t: note.title.slice(0, 140),
        f: note.fileName.slice(0, 180),
        m: note.mimeType || 'text/markdown',
        s: note.fileSize,
        x: (note.contentText || '').slice(0, perNoteBudget),
        g: Array.isArray(note.topics) ? note.topics.slice(0, 5) : [],
      })),
    };

    const jsonBytes = new TextEncoder().encode(JSON.stringify(compact));
    let token: string;

    if (typeof CompressionStream !== 'undefined') {
      try {
        const compressed = await compressDeflateRaw(jsonBytes);
        token = `z_${bytesToBase64Url(compressed)}`;
      } catch {
        token = `p_${bytesToBase64Url(jsonBytes)}`;
      }
    } else {
      token = `p_${bytesToBase64Url(jsonBytes)}`;
    }

    if (token.length <= MAX_SAFE_TOKEN_LEN || attempt === 4) {
      return token;
    }

    totalBudget = Math.floor(totalBudget * 0.55);
    if (attempt >= 2 && noteLimit > 8) {
      noteLimit = Math.max(8, Math.floor(noteLimit * 0.7));
    }
  }

  return '';
}

export async function decodeCourseShareToken(token: string): Promise<SharedCourseBundle | null> {
  try {
    if (!token || token.length < 4) return null;
    let jsonText = '';

    if (token.startsWith('z_') && typeof DecompressionStream !== 'undefined') {
      const compressedBytes = base64UrlToBytes(token.slice(2));
      const decompressed = await decompressDeflateRaw(compressedBytes);
      jsonText = new TextDecoder().decode(decompressed);
    } else if (token.startsWith('p_')) {
      const bytes = base64UrlToBytes(token.slice(2));
      jsonText = new TextDecoder().decode(bytes);
    } else {
      return null;
    }

    const parsed = JSON.parse(jsonText) as Partial<CompactSharedPayload>;
    if (parsed.v !== 1 || typeof parsed.c !== 'string' || !Array.isArray(parsed.d)) {
      return null;
    }

    return {
      code: parsed.c.trim().slice(0, 32) || 'SHARED',
      name: (typeof parsed.n === 'string' ? parsed.n : parsed.c).trim().slice(0, 100),
      color: typeof parsed.k === 'string' ? parsed.k.slice(0, 24) : '#2563EB',
      notes: parsed.d
        .filter((item) => item && typeof item.t === 'string')
        .map((item) => ({
          title: item.t.slice(0, 160),
          fileName: (typeof item.f === 'string' ? item.f : 'shared_note.md').slice(0, 200),
          mimeType: (typeof item.m === 'string' ? item.m : 'text/markdown').slice(0, 150),
          fileSize: typeof item.s === 'number' && item.s >= 0 ? item.s : (item.x || '').length,
          contentText: (typeof item.x === 'string' ? item.x : '').slice(0, 60000),
          topics: Array.isArray(item.g) ? item.g.map(String).slice(0, 8) : [],
        })),
    };
  } catch {
    return null;
  }
}

export async function buildCourseShareUrl(
  course: CourseFolder,
  courseNotes: LectureNote[]
): Promise<string> {
  const token = await encodeCourseShareToken(course, courseNotes);
  const url = new URL(getCanonicalPublicOrigin());
  url.pathname = '/';
  url.search = '';
  url.hash = '';
  url.searchParams.set('courseShare', token);
  return url.toString();
}
