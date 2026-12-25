import { inferMimeType, normalizeCourseCode } from '../types/vault';

export const WHATSAPP_SHARE_CACHE_NAME = 'klasvault-share-target-v1';
export const WHATSAPP_SHARE_INDEX_KEY = '/_kv-share-target-index.json';

interface SharedManifestEntry {
  cacheKey: string;
  fileName: string;
  mimeType: string;
  size: number;
  sharedTitle?: string;
  sharedText?: string;
}

export interface ImportedWhatsAppBatch {
  files: File[];
  inferredCourseCode: string;
}

/**
 * Extracts a likely university course code from WhatsApp handout filenames
 * such as "FIN_301_Capital_Budgeting.pdf", "CSC201-Week3.pptx", or "GST 101.docx".
 */
export function inferCourseCodeFromFilename(fileName: string, fallbackText = ''): string {
  const candidates = [fileName, fallbackText];
  const pattern = /(?:^|[^A-Za-z0-9])([A-Za-z]{2,4})[\s_-]?(\d{3})(?=$|[^0-9])/g;
  const ignoredPrefixes = new Set(['DOC', 'IMG', 'VID', 'AUD', 'PTT', 'STK', 'PDF', 'TXT']);

  for (const source of candidates) {
    if (!source) continue;
    for (const match of source.matchAll(pattern)) {
      const dept = match[1].toUpperCase();
      const num = match[2];
      if (!ignoredPrefixes.has(dept)) {
        return normalizeCourseCode(`${dept} ${num}`);
      }
    }
  }

  return 'GENERAL';
}

/**
 * Reads and clears any pending files shared into KlasVault via the Web Share Target
 * (e.g., WhatsApp -> Share -> KlasVault on Android).
 */
export async function consumePendingWhatsAppShareFiles(): Promise<ImportedWhatsAppBatch | null> {
  if (typeof window === 'undefined' || !('caches' in window)) {
    return null;
  }

  try {
    const cacheNames = await window.caches.keys();
    if (!cacheNames.includes(WHATSAPP_SHARE_CACHE_NAME)) {
      return null;
    }

    const cache = await window.caches.open(WHATSAPP_SHARE_CACHE_NAME);
    const indexRes = await cache.match(WHATSAPP_SHARE_INDEX_KEY);
    if (!indexRes) {
      await window.caches.delete(WHATSAPP_SHARE_CACHE_NAME);
      return null;
    }

    const parsed = (await indexRes.json()) as { items?: SharedManifestEntry[] };
    const entries = Array.isArray(parsed.items) ? parsed.items : [];
    const files: File[] = [];
    let firstHintText = '';

    for (const entry of entries) {
      if (!entry.cacheKey) continue;
      const itemRes = await cache.match(entry.cacheKey);
      if (!itemRes) continue;
      const blob = await itemRes.blob();
      if (blob.size <= 0) continue;

      const resolvedName = entry.fileName || `WhatsApp_Handout_${files.length + 1}`;
      const resolvedMime = inferMimeType(resolvedName, entry.mimeType || blob.type);
      files.push(new File([blob], resolvedName, { type: resolvedMime }));
      if (!firstHintText) {
        firstHintText = `${entry.sharedTitle || ''} ${entry.sharedText || ''}`.trim();
      }
    }

    await window.caches.delete(WHATSAPP_SHARE_CACHE_NAME);

    if (files.length === 0) {
      return null;
    }

    return {
      files,
      inferredCourseCode: inferCourseCodeFromFilename(files[0].name, firstHintText),
    };
  } catch {
    return null;
  }
}
