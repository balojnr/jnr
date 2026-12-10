import { VAULT_LIMITS } from '../types/vault.ts';
import {
  normalizeExtractedText,
  stripDuplicateHeadersAndFooters,
} from './textNormalization.ts';

export const LEGACY_PPT_ERROR =
  'Legacy .ppt format detected—please save as .pptx or PDF in PowerPoint/WPS and re-upload.';

export const IMAGE_HEAVY_PPTX_WARNING =
  'This PowerPoint contains mostly scanned images—export as PDF or add text notes for best AI quiz results';

export const PPTX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation';

const MAX_EXTRACTED_CHARS = VAULT_LIMITS.CONTENT_TEXT_MAX;
const MIN_SELECTABLE_PPTX_CHARS = 100;

export interface ExtractedPptxResult {
  slideCount: number;
  selectableCharCount: number;
  contentText: string;
  warning?: string;
}

interface XmlNode {
  tagName: string;
  localName: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

function getLocalName(tagName: string): string {
  const idx = tagName.indexOf(':');
  return idx >= 0 ? tagName.slice(idx + 1) : tagName;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function domElementToXmlNode(el: Element): XmlNode {
  const attrs: Record<string, string> = {};
  for (let i = 0; i < el.attributes.length; i++) {
    const attr = el.attributes[i];
    attrs[attr.name] = attr.value;
    const local = getLocalName(attr.name);
    if (!(local in attrs)) {
      attrs[local] = attr.value;
    }
  }

  const children: XmlNode[] = [];
  let text = '';
  for (let i = 0; i < el.childNodes.length; i++) {
    const child = el.childNodes[i];
    if (child.nodeType === 1) {
      children.push(domElementToXmlNode(child as Element));
    } else if (child.nodeType === 3 || child.nodeType === 4) {
      text += child.nodeValue || '';
    }
  }

  return {
    tagName: el.tagName,
    localName: el.localName || getLocalName(el.tagName),
    attrs,
    children,
    text,
  };
}

function parseXmlFallback(xml: string): XmlNode | null {
  const root: XmlNode = {
    tagName: '__root__',
    localName: '__root__',
    attrs: {},
    children: [],
    text: '',
  };
  const stack: XmlNode[] = [root];

  const attrRegex = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let cursor = 0;

  while (cursor < xml.length) {
    const lt = xml.indexOf('<', cursor);
    if (lt < 0) {
      const trailing = decodeXmlEntities(xml.slice(cursor));
      if (trailing) stack[stack.length - 1].text += trailing;
      break;
    }

    if (lt > cursor) {
      const textChunk = decodeXmlEntities(xml.slice(cursor, lt));
      if (textChunk) stack[stack.length - 1].text += textChunk;
    }

    if (xml.startsWith('<!--', lt)) {
      const endComment = xml.indexOf('-->', lt + 4);
      cursor = endComment >= 0 ? endComment + 3 : xml.length;
      continue;
    }

    if (xml.startsWith('<![CDATA[', lt)) {
      const endCdata = xml.indexOf(']]>', lt + 9);
      if (endCdata >= 0) {
        stack[stack.length - 1].text += xml.slice(lt + 9, endCdata);
        cursor = endCdata + 3;
      } else {
        cursor = xml.length;
      }
      continue;
    }

    if (xml.startsWith('<?', lt) || xml.startsWith('<!', lt)) {
      const endPi = xml.indexOf('>', lt + 2);
      cursor = endPi >= 0 ? endPi + 1 : xml.length;
      continue;
    }

    const gt = xml.indexOf('>', lt + 1);
    if (gt < 0) break;

    const rawTag = xml.slice(lt + 1, gt).trim();
    cursor = gt + 1;
    if (!rawTag) continue;

    if (rawTag.startsWith('/')) {
      const closingName = rawTag.slice(1).trim();
      for (let i = stack.length - 1; i >= 1; i--) {
        if (
          stack[i].tagName === closingName ||
          stack[i].localName === getLocalName(closingName)
        ) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const selfClosing = rawTag.endsWith('/');
    const tagBody = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const spaceIdx = tagBody.search(/\s/);
    const tagName = spaceIdx >= 0 ? tagBody.slice(0, spaceIdx) : tagBody;
    const attrStr = spaceIdx >= 0 ? tagBody.slice(spaceIdx + 1) : '';

    const attrs: Record<string, string> = {};
    attrRegex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = attrRegex.exec(attrStr)) !== null) {
      const key = m[1];
      const val = decodeXmlEntities(m[2] ?? m[3] ?? '');
      attrs[key] = val;
      const local = getLocalName(key);
      if (!(local in attrs)) attrs[local] = val;
    }

    const node: XmlNode = {
      tagName,
      localName: getLocalName(tagName),
      attrs,
      children: [],
      text: '',
    };

    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }

  return root.children[0] || null;
}

function parseXmlDocument(xmlString: string): XmlNode | null {
  if (!xmlString || !xmlString.trim()) return null;

  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(xmlString, 'application/xml');
      const parserErrors = doc.getElementsByTagName('parsererror');
      if (parserErrors.length === 0 && doc.documentElement) {
        return domElementToXmlNode(doc.documentElement);
      }
    } catch {
      // Fall back to lightweight tokenizer
    }
  }

  return parseXmlFallback(xmlString);
}

function findDirectChild(node: XmlNode, localName: string): XmlNode | undefined {
  return node.children.find((c) => c.localName === localName);
}

function unwrapChildren(children: XmlNode[]): XmlNode[] {
  const out: XmlNode[] = [];
  for (const child of children) {
    if (child.localName === 'AlternateContent') {
      const choice = findDirectChild(child, 'Choice') || findDirectChild(child, 'Fallback');
      if (choice) {
        out.push(...unwrapChildren(choice.children));
      }
    } else {
      out.push(child);
    }
  }
  return out;
}

function findAllByLocalName(node: XmlNode, localName: string): XmlNode[] {
  const results: XmlNode[] = [];
  const visit = (current: XmlNode) => {
    for (const child of unwrapChildren(current.children)) {
      if (child.localName === localName) {
        results.push(child);
      }
      visit(child);
    }
  };
  visit(node);
  return results;
}

function collectRunText(node: XmlNode): string {
  if (node.localName === 't') {
    return node.text;
  }
  if (node.localName === 'br') {
    return '\n';
  }
  if (node.localName === 'tab') {
    return ' ';
  }
  let out = '';
  for (const child of unwrapChildren(node.children)) {
    if (child.localName === 'rPr' || child.localName === 'pPr' || child.localName === 'endParaRPr') {
      continue;
    }
    out += collectRunText(child);
  }
  return out;
}

interface ExtractedParagraph {
  text: string;
  isBullet: boolean;
  level: number;
}

function extractParagraphsFromContainer(
  container: XmlNode,
  defaultBodyBullets: boolean
): ExtractedParagraph[] {
  const paragraphs = findAllByLocalName(container, 'p');
  const results: ExtractedParagraph[] = [];

  for (const p of paragraphs) {
    let rawText = '';
    for (const child of unwrapChildren(p.children)) {
      if (child.localName === 'pPr' || child.localName === 'endParaRPr') continue;
      rawText += collectRunText(child);
    }

    const cleaned = rawText
      .split('\n')
      .map((line) => line.replace(/[ \t]+/g, ' ').trim())
      .filter(Boolean)
      .join(' ')
      .trim();

    if (!cleaned) continue;

    const pPr = findDirectChild(p, 'pPr');
    const buNone = pPr ? Boolean(findDirectChild(pPr, 'buNone')) : false;
    const hasExplicitBullet = pPr
      ? Boolean(findDirectChild(pPr, 'buChar') || findDirectChild(pPr, 'buAutoNum'))
      : false;
    const rawLevel = pPr?.attrs.lvl ? Number(pPr.attrs.lvl) : 0;
    const level = Number.isFinite(rawLevel) && rawLevel > 0 ? Math.min(3, Math.round(rawLevel)) : 0;

    const isBullet = !buNone && (hasExplicitBullet || level > 0 || defaultBodyBullets);
    results.push({ text: cleaned, isBullet, level });
  }

  return results;
}

function extractTableLines(tblNode: XmlNode): { lines: string[]; rawChars: number } {
  const lines: string[] = [];
  let rawChars = 0;

  const rows = unwrapChildren(tblNode.children).filter((c) => c.localName === 'tr');
  for (const row of rows) {
    const cells = unwrapChildren(row.children).filter((c) => c.localName === 'tc');
    const rowCells: string[] = [];

    for (const cell of cells) {
      const cellParagraphs = extractParagraphsFromContainer(cell, false);
      const cellText = cellParagraphs
        .map((cp) => cp.text)
        .join(' ')
        .replace(/\|/g, '/')
        .replace(/\s+/g, ' ')
        .trim();
      rowCells.push(cellText);
      rawChars += cellText.length;
    }

    if (rowCells.some((c) => c.length > 0)) {
      lines.push(rowCells.join(' | '));
    }
  }

  return { lines, rawChars };
}

function getPlaceholderType(spNode: XmlNode): string {
  const nvSpPr = findDirectChild(spNode, 'nvSpPr');
  const nvPr = nvSpPr ? findDirectChild(nvSpPr, 'nvPr') : undefined;
  const ph = nvPr ? findDirectChild(nvPr, 'ph') : undefined;
  return (ph?.attrs.type || '').toLowerCase();
}

const SKIP_PLACEHOLDER_TYPES = new Set(['sldnum', 'ftr', 'dt', 'hdr', 'sldimg']);

export function parseSlideXmlContent(
  slideXml: string,
  slideNumber: number,
  notesXml?: string | null
): {
  slideNumber: number;
  title: string;
  formattedBlock: string;
  selectableChars: number;
} {
  const slideRoot = parseXmlDocument(slideXml);
  let explicitTitle = '';
  const bodyLines: string[] = [];
  let selectableChars = 0;

  const processShapeTree = (treeNode: XmlNode) => {
    for (const child of unwrapChildren(treeNode.children)) {
      if (child.localName === 'grpSp') {
        processShapeTree(child);
        continue;
      }

      if (child.localName === 'sp') {
        const phType = getPlaceholderType(child);
        if (SKIP_PLACEHOLDER_TYPES.has(phType)) continue;

        const txBody = findDirectChild(child, 'txBody');
        if (!txBody) continue;

        if (phType === 'title' || phType === 'ctrtitle') {
          const titleParas = extractParagraphsFromContainer(txBody, false);
          const candidateTitle = titleParas.map((p) => p.text).join(' ').trim();
          if (candidateTitle) {
            selectableChars += candidateTitle.length;
            if (!explicitTitle) {
              explicitTitle = candidateTitle;
            } else {
              bodyLines.push(candidateTitle);
            }
          }
          continue;
        }

        const isBodyPh = phType === 'body' || phType === 'obj' || phType === 'subtitle';
        const paras = extractParagraphsFromContainer(txBody, isBodyPh && phType !== 'subtitle');
        for (const para of paras) {
          selectableChars += para.text.length;
          if (para.isBullet) {
            const indent = '  '.repeat(para.level);
            bodyLines.push(`${indent}- ${para.text}`);
          } else {
            bodyLines.push(para.text);
          }
        }
        continue;
      }

      if (child.localName === 'graphicFrame') {
        const tables = findAllByLocalName(child, 'tbl');
        if (tables.length > 0) {
          for (const tbl of tables) {
            const { lines, rawChars } = extractTableLines(tbl);
            selectableChars += rawChars;
            bodyLines.push(...lines);
          }
        } else {
          // Non-table graphicFrame (e.g. SmartArt / embedded text)
          const fallbackParas = extractParagraphsFromContainer(child, false);
          for (const para of fallbackParas) {
            selectableChars += para.text.length;
            bodyLines.push(para.text);
          }
        }
      }
    }
  };

  if (slideRoot) {
    const cSld = findDirectChild(slideRoot, 'cSld');
    const spTree = cSld ? findDirectChild(cSld, 'spTree') : undefined;
    if (spTree) {
      processShapeTree(spTree);
    } else {
      // Fallback if structure differs
      const paras = extractParagraphsFromContainer(slideRoot, false);
      for (const para of paras) {
        selectableChars += para.text.length;
        bodyLines.push(para.text);
      }
    }
  }

  let notesText = '';
  if (notesXml) {
    const notesRoot = parseXmlDocument(notesXml);
    if (notesRoot) {
      const notesLines: string[] = [];
      const shapes = findAllByLocalName(notesRoot, 'sp');
      for (const sp of shapes) {
        const phType = getPlaceholderType(sp);
        if (SKIP_PLACEHOLDER_TYPES.has(phType)) continue;
        const txBody = findDirectChild(sp, 'txBody');
        if (!txBody) continue;
        const paras = extractParagraphsFromContainer(txBody, false);
        for (const p of paras) {
          selectableChars += p.text.length;
          notesLines.push(p.text);
        }
      }
      notesText = notesLines.join('\n').trim();
    }
  }

  let resolvedTitle = explicitTitle;
  if (!resolvedTitle && bodyLines.length > 1) {
    const first = bodyLines[0];
    if (!first.startsWith('- ') && !first.includes(' | ') && first.length <= 100) {
      resolvedTitle = first;
      bodyLines.shift();
    }
  }

  const displayTitle = resolvedTitle || 'Untitled Slide';
  const sectionLines = [`[Slide ${slideNumber}] ${displayTitle}`];
  if (bodyLines.length > 0) {
    sectionLines.push(bodyLines.join('\n'));
  } else if (!notesText && !explicitTitle) {
    sectionLines.push('[Visual / image slide]');
  }
  if (notesText) {
    sectionLines.push(`Speaker Notes: ${notesText}`);
  }

  return {
    slideNumber,
    title: displayTitle,
    formattedBlock: sectionLines.join('\n'),
    selectableChars,
  };
}

function resolveNotesPathFromRels(relsXml: string): string | null {
  const relsRoot = parseXmlDocument(relsXml);
  if (!relsRoot) return null;

  const relationships = findAllByLocalName(relsRoot, 'Relationship');
  for (const rel of relationships) {
    const type = rel.attrs.Type || '';
    const target = rel.attrs.Target || '';
    if (type.toLowerCase().includes('/notesslide') && target) {
      const normalized = target
        .replace(/\\/g, '/')
        .replace(/^\/+/, '');
      if (normalized.startsWith('../')) {
        return `ppt/${normalized.slice(3)}`;
      }
      if (normalized.startsWith('ppt/')) {
        return normalized;
      }
      return `ppt/slides/${normalized}`;
    }
  }
  return null;
}

export async function extractPptxSlidesFromBuffer(
  buffer: ArrayBuffer | Uint8Array,
  options?: {
    fileName?: string;
    signal?: AbortSignal;
    onProgress?: (slideCount: number) => void;
  }
): Promise<ExtractedPptxResult> {
  if (options?.signal?.aborted) {
    throw new DOMException('Operation aborted', 'AbortError');
  }

  const { default: JSZip } = await import('jszip');
  if (options?.signal?.aborted) {
    throw new DOMException('Operation aborted', 'AbortError');
  }

  const zip = await JSZip.loadAsync(buffer);
  const slideEntries: Array<{ num: number; path: string }> = [];

  for (const entryPath of Object.keys(zip.files)) {
    const entry = zip.files[entryPath];
    if (entry.dir) continue;
    const match = entryPath.match(/^ppt\/slides\/slide(\d+)\.xml$/i);
    if (match) {
      const num = Number(match[1]);
      if (Number.isFinite(num) && num > 0) {
        slideEntries.push({ num, path: entryPath });
      }
    }
  }

  // Numerical sort so slide2 precedes slide10
  slideEntries.sort((a, b) => a.num - b.num);
  const slideCount = slideEntries.length;

  options?.onProgress?.(slideCount);

  if (slideCount === 0) {
    const label = options?.fileName || 'presentation.pptx';
    return {
      slideCount: 0,
      selectableCharCount: 0,
      warning: IMAGE_HEAVY_PPTX_WARNING,
      contentText: `PowerPoint presentation "${label}" saved in your Private Vault. No slide text layers were found.`,
    };
  }

  const slideBlocks: string[] = [];
  let selectableCharCount = 0;

  for (const slideEntry of slideEntries) {
    if (options?.signal?.aborted) {
      throw new DOMException('Operation aborted', 'AbortError');
    }

    const slideXml = await zip.file(slideEntry.path)!.async('string');

    let notesXml: string | null = null;
    const relsPath = `ppt/slides/_rels/slide${slideEntry.num}.xml.rels`;
    const relsFile = zip.file(relsPath);
    if (relsFile) {
      const relsXml = await relsFile.async('string');
      const targetNotesPath = resolveNotesPathFromRels(relsXml);
      if (targetNotesPath && zip.file(targetNotesPath)) {
        notesXml = await zip.file(targetNotesPath)!.async('string');
      }
    }
    if (!notesXml) {
      const fallbackNotesFile = zip.file(`ppt/notesSlides/notesSlide${slideEntry.num}.xml`);
      if (fallbackNotesFile) {
        notesXml = await fallbackNotesFile.async('string');
      }
    }

    const parsed = parseSlideXmlContent(slideXml, slideEntry.num, notesXml);
    selectableCharCount += parsed.selectableChars;
    slideBlocks.push(parsed.formattedBlock);
  }

  const cleanedBlocks = stripDuplicateHeadersAndFooters(slideBlocks);
  const joinedSlides = normalizeExtractedText(cleanedBlocks.join('\n\n'));

  if (selectableCharCount < MIN_SELECTABLE_PPTX_CHARS) {
    const label = options?.fileName || 'presentation.pptx';
    const header = `PowerPoint presentation "${label}" (${slideCount} ${slideCount === 1 ? 'slide' : 'slides'}) saved in your Private Vault.\n${IMAGE_HEAVY_PPTX_WARNING}`;
    const combined = joinedSlides ? `${header}\n\n${joinedSlides}` : header;
    return {
      slideCount,
      selectableCharCount,
      warning: IMAGE_HEAVY_PPTX_WARNING,
      contentText: combined.slice(0, MAX_EXTRACTED_CHARS).trim(),
    };
  }

  if (joinedSlides.length > MAX_EXTRACTED_CHARS) {
    const suffix = `\n\n[Truncated after 60,000 characters — ${slideCount} ${slideCount === 1 ? 'slide' : 'slides'} total]`;
    const sliced = joinedSlides.slice(0, MAX_EXTRACTED_CHARS - suffix.length).trimEnd();
    return {
      slideCount,
      selectableCharCount,
      contentText: `${sliced}${suffix}`,
    };
  }

  return {
    slideCount,
    selectableCharCount,
    contentText: joinedSlides.trim(),
  };
}
