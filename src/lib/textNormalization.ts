export function utf8ByteLength(text: string): number {
  if (!text) return 0;
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  return text.length * 3;
}

export function normalizeExtractedText(raw: string): string {
  if (!raw) return '';
  let text = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ');

  // Rejoin words broken across PDF/DOCX line wraps while avoiding list markers
  text = text.replace(/([a-zA-Z]{2,})-\n([a-z]{2,})/g, '$1$2');

  const cleanedLines = text
    .split('\n')
    .map((line) => {
      const normalizedTrailing = line.replace(/[\t\u00A0]+/g, ' ').trimEnd();
      if (!normalizedTrailing.trim()) return '';
      const bulletMatch = normalizedTrailing.match(/^([ ]{2,4})([-*•]\s+.*)$/);
      if (bulletMatch) {
        return `${bulletMatch[1]}${bulletMatch[2].replace(/[ ]{2,}/g, ' ').trim()}`;
      }
      return normalizedTrailing.replace(/[ ]{2,}/g, ' ').trim();
    });

  const out: string[] = [];
  let consecutiveBlank = 0;
  for (const line of cleanedLines) {
    if (!line) {
      consecutiveBlank++;
      if (consecutiveBlank <= 1 && out.length > 0) {
        out.push('');
      }
      continue;
    }
    consecutiveBlank = 0;
    out.push(line);
  }

  return out.join('\n').trim();
}

const SECTION_MARKER_REGEX = /^\[(?:Page|Slide)\s+\d+(?:[^\]]*)\]/i;
const PAGE_NUMBER_LINE_REGEX = /^(?:page|slide)?\s*\d+(?:\s*(?:\/|of)\s*\d+)?$/i;

function normalizeHeaderFooterKey(line: string): string {
  return line
    .toLowerCase()
    .replace(/\b\d+\b/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Strips repeated edge headers/footers (e.g. university course banners, copyright footers,
 * bare page/slide numbers) when 3 or more pages/slides are present, while preserving [Page N] / [Slide N] markers.
 */
export function stripDuplicateHeadersAndFooters(pagesOrSlides: string[]): string[] {
  if (!Array.isArray(pagesOrSlides) || pagesOrSlides.length < 3) {
    return pagesOrSlides.map((block) => normalizeExtractedText(block));
  }

  const parsedBlocks = pagesOrSlides.map((block) => {
    const lines = normalizeExtractedText(block)
      .split('\n')
      .map((l) => l.trimEnd())
      .filter((l, idx, arr) => l.trim().length > 0 || (idx > 0 && idx < arr.length - 1));
    return lines;
  });

  const edgeFreq = new Map<string, number>();

  for (const lines of parsedBlocks) {
    const nonEmptyIndices: number[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].length > 0) nonEmptyIndices.push(i);
    }
    if (nonEmptyIndices.length === 0) continue;

    // Skip leading [Page N] / [Slide N] marker line when inspecting header candidate
    const firstNonMarkerIdx = nonEmptyIndices.find(
      (idx) => !SECTION_MARKER_REGEX.test(lines[idx])
    );
    const lastNonMarkerIdx = [...nonEmptyIndices]
      .reverse()
      .find((idx) => !SECTION_MARKER_REGEX.test(lines[idx]));

    const candidates = new Set<string>();
    if (firstNonMarkerIdx !== undefined) {
      const candidate = lines[firstNonMarkerIdx];
      if (candidate.length >= 2 && candidate.length <= 120) {
        candidates.add(normalizeHeaderFooterKey(candidate));
      }
    }
    if (lastNonMarkerIdx !== undefined && lastNonMarkerIdx !== firstNonMarkerIdx) {
      const candidate = lines[lastNonMarkerIdx];
      if (candidate.length >= 2 && candidate.length <= 120) {
        candidates.add(normalizeHeaderFooterKey(candidate));
      }
    }

    for (const key of candidates) {
      edgeFreq.set(key, (edgeFreq.get(key) || 0) + 1);
    }
  }

  const minRepeatCount = Math.max(2, Math.ceil(parsedBlocks.length * 0.4));

  return parsedBlocks
    .map((lines) => {
      const nonEmptyIndices: number[] = [];
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].length > 0) nonEmptyIndices.push(i);
      }
      if (nonEmptyIndices.length === 0) return '';

      const firstNonMarkerIdx = nonEmptyIndices.find(
        (idx) => !SECTION_MARKER_REGEX.test(lines[idx])
      );
      const lastNonMarkerIdx = [...nonEmptyIndices]
        .reverse()
        .find((idx) => !SECTION_MARKER_REGEX.test(lines[idx]));

      const dropIndices = new Set<number>();

      for (const edgeIdx of [firstNonMarkerIdx, lastNonMarkerIdx]) {
        if (edgeIdx === undefined) continue;
        const rawLine = lines[edgeIdx];
        if (!rawLine || SECTION_MARKER_REGEX.test(rawLine)) continue;
        const key = normalizeHeaderFooterKey(rawLine);
        const freq = edgeFreq.get(key) || 0;
        if (
          PAGE_NUMBER_LINE_REGEX.test(rawLine) ||
          (freq >= minRepeatCount && rawLine.length <= 120)
        ) {
          dropIndices.add(edgeIdx);
        }
      }

      return lines
        .filter((_, idx) => !dropIndices.has(idx))
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    })
    .filter(Boolean);
}

function sliceToUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || !text) return '';
  if (utf8ByteLength(text) <= maxBytes) return text;

  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (utf8ByteLength(text.slice(0, mid)) <= maxBytes) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return text.slice(0, lo).trimEnd();
}

/**
 * Caps clean extracted handout text under maxBytes (default 50 KB UTF-8 so JSON requests
 * stay strictly < 60 KB over mobile data) while retaining opening concepts, middle examples,
 * and final conclusions/formulas.
 */
export function capCleanTextForAiPayload(rawText: string, maxBytes = 50_000): string {
  const normalized = normalizeExtractedText(rawText);
  if (!normalized) return '';
  if (utf8ByteLength(normalized) <= maxBytes) return normalized;

  const divider =
    '\n\n[... condensed middle sections to keep mobile AI payload under 60 KB ...]\n\n';
  const dividerBytes = utf8ByteLength(divider);
  const availableBytes = Math.max(1000, maxBytes - dividerBytes * 2);

  const headBudget = Math.floor(availableBytes * 0.6);
  const midBudget = Math.floor(availableBytes * 0.2);
  const tailBudget = Math.max(0, availableBytes - headBudget - midBudget);

  const head = sliceToUtf8Bytes(normalized, headBudget);

  const midStartChar = Math.max(head.length, Math.floor(normalized.length * 0.48));
  const mid = sliceToUtf8Bytes(normalized.slice(midStartChar), midBudget);

  let tail = '';
  if (tailBudget > 0) {
    const approxCharsFromEnd = Math.min(normalized.length, Math.max(tailBudget, 500));
    const tailCandidate = normalized.slice(-approxCharsFromEnd);
    let lo = 0;
    let hi = tailCandidate.length;
    while (lo < hi) {
      const midChar = Math.ceil((lo + hi) / 2);
      if (utf8ByteLength(tailCandidate.slice(-midChar)) <= tailBudget) {
        lo = midChar;
      } else {
        hi = midChar - 1;
      }
    }
    tail = tailCandidate.slice(-lo).trimStart();
  }

  let assembled = `${head}${divider}${mid}${divider}${tail}`.trim();
  if (utf8ByteLength(assembled) > maxBytes) {
    assembled = sliceToUtf8Bytes(assembled, maxBytes);
  }
  return assembled;
}
