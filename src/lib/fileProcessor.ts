import { inferMimeType, VAULT_LIMITS } from '../types/vault';
import {
  buildWorkerPolyfillBootstrap,
  needsWorkerPolyfillShim,
} from './polyfills';
import {
  extractPptxSlidesFromBuffer,
  IMAGE_HEAVY_PPTX_WARNING,
  LEGACY_PPT_ERROR,
  PPTX_MIME_TYPE,
} from './pptxParser';
import {
  capCleanTextForAiPayload,
  normalizeExtractedText,
  stripDuplicateHeadersAndFooters,
} from './textNormalization';

let pdfWorkerConfigured = false;
async function loadPdfJs() {
  const [pdfjsLib, workerMod] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ]);
  if (!pdfWorkerConfigured) {
    let configuredPort = false;
    if (
      needsWorkerPolyfillShim() &&
      typeof window !== 'undefined' &&
      typeof Worker !== 'undefined'
    ) {
      try {
        const absoluteWorkerUrl = new URL(workerMod.default, window.location.href).href;
        const shimSource = buildWorkerPolyfillBootstrap(absoluteWorkerUrl);
        const blobUrl = URL.createObjectURL(
          new Blob([shimSource], { type: 'application/javascript' })
        );
        const worker = new Worker(blobUrl, {
          type: 'module',
        });
        setTimeout(() => {
          try {
            URL.revokeObjectURL(blobUrl);
          } catch {
            // Ignore cleanup errors
          }
        }, 15_000);
        pdfjsLib.GlobalWorkerOptions.workerPort = worker;
        configuredPort = true;
      } catch {
        configuredPort = false;
      }
    }
    if (!configuredPort) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = workerMod.default;
    }
    pdfWorkerConfigured = true;
  }
  return pdfjsLib;
}

export { IMAGE_HEAVY_PPTX_WARNING, LEGACY_PPT_ERROR };

export interface ProcessedUploadFile {
  file: File;
  mimeType: string;
  contentText?: string;
  aiPayloadText?: string;
  base64Data?: string;
  kind: 'text' | 'pdf' | 'docx' | 'pptx' | 'image';
  compressedBytes?: number;
  slideCount?: number;
  warning?: string;
}

const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'csv', 'json', 'log']);
const MAX_IMAGE_WIDTH = 1600;
const INITIAL_JPEG_QUALITY = 0.75;
const TARGET_IMAGE_BYTES = 500 * 1024;
const MAX_EXTRACTED_CHARS = VAULT_LIMITS.CONTENT_TEXT_MAX;
const AI_PAYLOAD_MAX_BYTES = 50_000;
const MIN_SELECTABLE_TEXT_CHARS = 20;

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

export function isLegacyPptFile(file: Pick<File, 'name' | 'type'>): boolean {
  const lowerName = file.name.toLowerCase();
  const lowerType = (file.type || '').toLowerCase();
  if (lowerName.endsWith('.pptx') || lowerType.includes('presentationml.presentation')) {
    return false;
  }
  return lowerName.endsWith('.ppt') || lowerType === 'application/vnd.ms-powerpoint';
}

export function isPptxFile(file: Pick<File, 'name' | 'type'>): boolean {
  if (file.type.toLowerCase().includes('presentationml.presentation')) return true;
  return file.name.toLowerCase().endsWith('.pptx');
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

export async function extractPdfTextFromBuffer(
  buffer: ArrayBuffer,
  signal?: AbortSignal
): Promise<string> {
  checkAborted(signal);
  const pdfjsLib = await loadPdfJs();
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
    const maxPages = Math.min(pdf.numPages, 200);
    const pageBlocks: string[] = [];

    for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
      checkAborted(signal);
      const page = await pdf.getPage(pageNum);
      const textContent = await page.getTextContent();
      const pageText = normalizeExtractedText(
        textContent.items
          .map((item) => ('str' in item ? String(item.str) : ''))
          .join(' ')
      );
      if (pageText) {
        pageBlocks.push(`[Page ${pageNum}]\n${pageText}`);
      }
    }

    const cleanedPages = stripDuplicateHeadersAndFooters(pageBlocks);
    return normalizeExtractedText(cleanedPages.join('\n\n'))
      .slice(0, MAX_EXTRACTED_CHARS)
      .trim();
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try {
      await loadingTask.destroy();
    } catch {
      // Ignore cleanup errors
    }
  }
}

export async function extractDocxTextFromBuffer(
  buffer: ArrayBuffer,
  signal?: AbortSignal
): Promise<string> {
  checkAborted(signal);

  try {
    const mammothMod = await import('mammoth');
    checkAborted(signal);
    const mammothApi = ((mammothMod as { default?: unknown }).default ?? mammothMod) as {
      extractRawText?: (
        input: { arrayBuffer: ArrayBuffer } | { buffer: unknown }
      ) => Promise<{ value?: string }>;
    };

    if (typeof mammothApi?.extractRawText === 'function') {
      const input =
        typeof window === 'undefined' && typeof Buffer !== 'undefined'
          ? { buffer: Buffer.from(buffer) }
          : { arrayBuffer: buffer };
      const result = await mammothApi.extractRawText(input);
      const normalized = normalizeExtractedText(result?.value || '');
      if (normalized.length > 0) {
        return normalized.slice(0, MAX_EXTRACTED_CHARS).trim();
      }
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    // Fallback to direct OOXML XML extraction if mammoth fails
  }

  checkAborted(signal);
  const { default: JSZip } = await import('jszip');
  checkAborted(signal);
  const zip = await JSZip.loadAsync(buffer);
  const docEntry = zip.file('word/document.xml');
  if (!docEntry) return '';

  const xmlString = await docEntry.async('string');
  checkAborted(signal);

  if (typeof DOMParser === 'undefined') {
    return normalizeExtractedText(xmlString.replace(/<[^>]+>/g, ' '))
      .slice(0, MAX_EXTRACTED_CHARS)
      .trim();
  }

  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(xmlString, 'application/xml');
  const paragraphs = Array.from(xmlDoc.getElementsByTagName('w:p'));

  if (paragraphs.length === 0) {
    const allTexts = Array.from(xmlDoc.getElementsByTagName('w:t')).map(
      (n) => n.textContent || ''
    );
    return normalizeExtractedText(allTexts.join(' '))
      .slice(0, MAX_EXTRACTED_CHARS)
      .trim();
  }

  const lines: string[] = [];
  for (const p of paragraphs) {
    const textNodes = Array.from(p.getElementsByTagName('w:t'));
    const line = textNodes.map((t) => t.textContent || '').join('').trim();
    if (line) lines.push(line);
  }
  return normalizeExtractedText(lines.join('\n\n'))
    .slice(0, MAX_EXTRACTED_CHARS)
    .trim();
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

  if (!file || typeof file.arrayBuffer !== 'function') {
    throw new Error('Selected item is not a readable file. Please pick a file from your device storage.');
  }
  if (file.size <= 0) {
    throw new Error(`"${file.name || 'Selected file'}" is empty (0 bytes).`);
  }
  if (file.size > VAULT_LIMITS.MAX_FILE_BYTES) {
    const maxMb = Math.round(VAULT_LIMITS.MAX_FILE_BYTES / (1024 * 1024));
    throw new Error(`"${file.name}" exceeds the ${maxMb} MB file size limit.`);
  }

  const resolvedMime = inferMimeType(file.name, file.type);

  if (isLegacyPptFile(file)) {
    throw new Error(LEGACY_PPT_ERROR);
  }

  if (isPptxFile(file)) {
    options?.onMilestone?.(10, `Reading ${file.name}...`);
    const buffer = await readWithFileReader<ArrayBuffer>(file, 'arrayBuffer', signal);
    options?.onMilestone?.(20, `Extracting PowerPoint slides in browser...`);
    let parsedPptx: Awaited<ReturnType<typeof extractPptxSlidesFromBuffer>>;
    try {
      parsedPptx = await extractPptxSlidesFromBuffer(buffer, {
        fileName: file.name,
        signal,
        onProgress: (slideCount) => {
          if (slideCount > 0) {
            options?.onMilestone?.(
              30,
              `Extracting ${slideCount} ${slideCount === 1 ? 'slide' : 'slides'}...`
            );
          }
        },
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      throw new Error(
        `Could not read "${file.name}". Make sure it is an unencrypted text-based PDF, DOCX, or PPTX handout.`
      );
    }

    if (parsedPptx.selectableCharCount < MIN_SELECTABLE_TEXT_CHARS) {
      throw new Error(
        `No selectable text was found in "${file.name}" (slides appear to be scanned images). Please upload a text-based PDF, DOCX, or PPTX handout.`
      );
    }

    const cleanContent = normalizeExtractedText(parsedPptx.contentText).slice(
      0,
      MAX_EXTRACTED_CHARS
    );
    const aiPayloadText = capCleanTextForAiPayload(cleanContent, AI_PAYLOAD_MAX_BYTES);

    options?.onMilestone?.(
      40,
      parsedPptx.slideCount > 0
        ? `Prepared ${parsedPptx.slideCount} ${parsedPptx.slideCount === 1 ? 'slide' : 'slides'} from ${file.name}...`
        : `Prepared ${file.name}...`
    );
    return {
      file,
      mimeType: resolvedMime === 'application/octet-stream' ? PPTX_MIME_TYPE : resolvedMime,
      contentText: cleanContent,
      aiPayloadText,
      kind: 'pptx',
      slideCount: parsedPptx.slideCount > 0 ? parsedPptx.slideCount : undefined,
      warning: parsedPptx.warning,
    };
  }

  if (isPlainTextFile(file)) {
    options?.onMilestone?.(10, `Reading ${file.name}...`);
    const text = normalizeExtractedText(
      await readWithFileReader<string>(file, 'text', signal)
    );
    if (!text.trim()) {
      throw new Error(`"${file.name}" contains no readable text.`);
    }
    const cleanContent = text.slice(0, MAX_EXTRACTED_CHARS);
    options?.onMilestone?.(40, `Extracted text from ${file.name}...`);
    return {
      file,
      mimeType: resolvedMime,
      contentText: cleanContent,
      aiPayloadText: capCleanTextForAiPayload(cleanContent, AI_PAYLOAD_MAX_BYTES),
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
      throw new Error(
        `Could not extract text from "${file.name}". Make sure the PDF is not password-protected or corrupted, or upload a text-based PDF, DOCX, or PPTX.`
      );
    }
    options?.onMilestone?.(40, `Prepared ${file.name}...`);

    const readableChars = extracted.replace(/\[Page\s+\d+\]/g, '').trim().length;
    if (readableChars < MIN_SELECTABLE_TEXT_CHARS) {
      throw new Error(
        `No selectable text was found in "${file.name}" (this PDF appears to be scanned images). Please upload a text-based PDF, DOCX, or PPTX lecture handout.`
      );
    }

    return {
      file,
      mimeType: 'application/pdf',
      contentText: extracted,
      aiPayloadText: capCleanTextForAiPayload(extracted, AI_PAYLOAD_MAX_BYTES),
      kind: 'pdf',
    };
  }

  if (isDocxFile(file)) {
    options?.onMilestone?.(10, `Reading ${file.name}...`);
    const buffer = await readWithFileReader<ArrayBuffer>(file, 'arrayBuffer', signal);
    options?.onMilestone?.(25, `Extracting Word document text in browser...`);
    let extracted = '';
    try {
      extracted = await extractDocxTextFromBuffer(buffer, signal);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      extracted = '';
    }
    options?.onMilestone?.(40, `Prepared ${file.name}...`);

    if (extracted.trim().length < MIN_SELECTABLE_TEXT_CHARS) {
      throw new Error(
        `No selectable text was found in "${file.name}". Please upload a text-based PDF, DOCX, or PPTX lecture handout.`
      );
    }

    return {
      file,
      mimeType: resolvedMime,
      contentText: extracted,
      aiPayloadText: capCleanTextForAiPayload(extracted, AI_PAYLOAD_MAX_BYTES),
      kind: 'docx',
    };
  }

  throw new Error(
    `Unsupported file "${file.name}". Please upload a text-based PDF, DOCX, PPTX, TXT, MD, CSV, or whiteboard photo.`
  );
}
