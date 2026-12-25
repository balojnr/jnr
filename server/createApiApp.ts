import 'dotenv/config';
import express from 'express';
import type { Express, NextFunction, Request, Response } from 'express';
import compression from 'compression';
import mammoth from 'mammoth';
import { GoogleGenAI, Type } from '@google/genai';
import {
  BACKOFF_BASE_DELAYS_MS,
  FAST_LITE_FIRST_CHAIN,
  FAST_MODEL_CHAIN,
  REASONING_MODEL_CHAIN,
  buildThinkingConfig,
  computeJitteredBackoffMs,
} from './geminiConfig.ts';
import { verifyApiAuthMiddleware } from './authMiddleware.ts';
import {
  createAiRateLimiter,
  createCorsMiddleware,
  createSecurityHeadersMiddleware,
  createSubmissionRateLimiter,
  type AuthenticatedRequest,
} from './security.ts';
import { gradeAndRecordSubmission, signQuizAnswerKey } from './submissions.ts';
import { writeFeedbackToFirestoreRest } from './firestoreFeedback.ts';
import { extractDocxTextFromZipBuffer } from './zipSafety.ts';
import {
  extractPptxSlidesFromBuffer,
  IMAGE_HEAVY_PPTX_WARNING,
} from '../src/lib/pptxParser.ts';

interface ExtractRequestBody {
  fileName?: string;
  mimeType?: string;
  title?: string;
  contentText?: string;
  base64Data?: string;
}

interface ChatAttachmentInput {
  id: string;
  title: string;
  courseCode?: string;
  fileName: string;
  mimeType: string;
  contentText?: string;
  base64Data?: string;
  cached?: boolean;
  signature?: string;
}

interface ChatMessageInput {
  role: 'user' | 'assistant';
  text: string;
}

interface ChatRequestBody {
  sessionId?: string;
  messages?: ChatMessageInput[];
  attachments?: ChatAttachmentInput[];
  examCramMode?: boolean;
  strictNoteMode?: boolean;
}

interface PracticeNoteRequestBody {
  noteId?: string;
  title?: string;
  courseCode?: string;
  fileName?: string;
  mimeType?: string;
  contentText?: string;
  base64Data?: string;
  focusFormula?: string;
  previousPrompt?: string;
}

function getGenAIClient(): GoogleGenAI {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in server environment.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

const modelCooldownUntil = new Map<string, number>();

function isRateLimitError(error: unknown): boolean {
  const raw = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return raw.includes('429') || raw.includes('resource_exhausted') || raw.includes('rate limit');
}

function isTimeoutOrAbortError(error: unknown): boolean {
  const name = error instanceof Error ? error.name.toLowerCase() : '';
  const raw = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return (
    name === 'aborterror' ||
    raw.includes('aborted') ||
    raw.includes('timeout') ||
    raw.includes('timed out')
  );
}

function isModelNotFoundError(error: unknown): boolean {
  const raw = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return raw.includes('404') || raw.includes('not_found');
}

function isRetryableQuotaOrDemandError(error: unknown): boolean {
  const raw = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return (
    isTimeoutOrAbortError(error) ||
    raw.includes('503') ||
    raw.includes('unavailable') ||
    raw.includes('high demand') ||
    raw.includes('429') ||
    raw.includes('resource_exhausted') ||
    raw.includes('rate limit') ||
    raw.includes('502') ||
    raw.includes('504') ||
    raw.includes('econnreset') ||
    raw.includes('fetch failed')
  );
}

function isModelConfigFallbackError(error: unknown): boolean {
  const raw = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return (
    ((raw.includes('thinking') || raw.includes('budget') || raw.includes('config')) &&
      raw.includes('400')) ||
    (raw.includes('400') && raw.includes('invalid_argument'))
  );
}

function markModelCooldown(model: string, error: unknown): void {
  if (isRateLimitError(error)) {
    modelCooldownUntil.set(model, Date.now() + 60_000);
  } else if (isRetryableQuotaOrDemandError(error)) {
    modelCooldownUntil.set(model, Date.now() + 25_000);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runWithGeminiRetryAndFallback<T>(
  operation: (
    model: string,
    disableThinking: boolean,
    attemptSignal: AbortSignal,
    clearAttemptTimeout: () => void
  ) => Promise<T>,
  onRetryStatus?: (status: string) => void,
  modelChain: readonly string[] = FAST_MODEL_CHAIN,
  shouldAbortRetry?: () => boolean,
  options?: {
    attemptTimeoutMs?: number;
    totalBudgetMs?: number;
  }
): Promise<T> {
  const startedAt = Date.now();
  const attemptTimeoutMs = options?.attemptTimeoutMs ?? 15_000;
  const totalBudgetMs = options?.totalBudgetMs ?? 30_000;
  let lastError: unknown;

  const invokeModel = async (model: string, disableThinking: boolean): Promise<T> => {
    const controller = new AbortController();
    let timedOut = false;
    const remainingBudget = Math.max(4_000, totalBudgetMs - (Date.now() - startedAt));
    const effectiveTimeout = Math.min(attemptTimeoutMs, remainingBudget);
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, effectiveTimeout);

    const clearAttemptTimeout = () => {
      clearTimeout(timer);
    };

    try {
      const result = await operation(model, disableThinking, controller.signal, clearAttemptTimeout);
      modelCooldownUntil.delete(model);
      return result;
    } catch (err) {
      if (timedOut) {
        const timeoutErr = new Error(
          `504 AI model "${model}" timed out after ${Math.round(effectiveTimeout / 1000)}s.`
        );
        markModelCooldown(model, timeoutErr);
        throw timeoutErr;
      }
      markModelCooldown(model, err);
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };

  const now = Date.now();
  const readyModels = modelChain.filter((m) => (modelCooldownUntil.get(m) ?? 0) <= now);
  const coolingModels = modelChain.filter((m) => (modelCooldownUntil.get(m) ?? 0) > now);
  const orderedChain = [...readyModels, ...coolingModels];

  for (let i = 0; i < orderedChain.length; i++) {
    if (shouldAbortRetry?.() || Date.now() - startedAt >= totalBudgetMs) break;
    const model = orderedChain[i];
    try {
      return await invokeModel(model, false);
    } catch (err) {
      lastError = err;
      if (shouldAbortRetry?.()) {
        throw err;
      }
      if (isModelConfigFallbackError(err)) {
        try {
          return await invokeModel(model, true);
        } catch (retryNoThinkingErr) {
          lastError = retryNoThinkingErr;
          if (shouldAbortRetry?.()) {
            throw retryNoThinkingErr;
          }
          const canContinueAfterConfigRetry =
            isModelNotFoundError(retryNoThinkingErr) ||
            isRetryableQuotaOrDemandError(retryNoThinkingErr) ||
            isModelConfigFallbackError(retryNoThinkingErr);
          if (!canContinueAfterConfigRetry) {
            throw retryNoThinkingErr;
          }
          continue;
        }
      }
      const canFallback =
        isModelNotFoundError(err) ||
        isRetryableQuotaOrDemandError(err);
      if (!canFallback) {
        throw err;
      }
      if (i < orderedChain.length - 1 && isRetryableQuotaOrDemandError(err)) {
        onRetryStatus?.('Switching to fast AI backup...');
      }
    }
  }

  // Only do one brief retry round if enough budget remains
  const maxRetries = Math.min(1, BACKOFF_BASE_DELAYS_MS.length);
  for (let retryIndex = 0; retryIndex < maxRetries; retryIndex++) {
    if (shouldAbortRetry?.() || Date.now() - startedAt > totalBudgetMs - 7_500) break;
    const waitMs = Math.min(1500, computeJitteredBackoffMs(retryIndex));
    onRetryStatus?.('Reconnecting to KlasVault AI...');
    await sleep(waitMs);

    for (const model of orderedChain) {
      if (shouldAbortRetry?.() || Date.now() - startedAt >= totalBudgetMs) break;
      try {
        return await invokeModel(model, false);
      } catch (err) {
        lastError = err;
        if (shouldAbortRetry?.()) {
          throw err;
        }
        if (isModelConfigFallbackError(err)) {
          try {
            return await invokeModel(model, true);
          } catch (retryNoThinkingErr) {
            lastError = retryNoThinkingErr;
            if (shouldAbortRetry?.()) {
              throw retryNoThinkingErr;
            }
            continue;
          }
        }
        const canFallback =
          isModelNotFoundError(err) ||
          isRetryableQuotaOrDemandError(err);
        if (!canFallback) {
          throw err;
        }
      }
    }
  }

  throw lastError;
}

function formatGeminiError(error: unknown): { status: number; code: string; message: string } {
  const raw = error instanceof Error ? error.message : String(error);
  const lower = raw.toLowerCase();

  if (lower.includes('gemini_api_key is not configured')) {
    return {
      status: 503,
      code: 'AI_NOT_CONFIGURED',
      message:
        'AI tutor service is not configured on the server. Add GEMINI_API_KEY in server environment settings.',
    };
  }
  if (lower.includes('api_key_invalid') || lower.includes('api key not valid')) {
    return {
      status: 400,
      code: 'API_KEY_INVALID',
      message: 'AI service key is invalid. Please contact the KlasVault team.',
    };
  }
  if (lower.includes('400') || lower.includes('invalid_argument')) {
    return {
      status: 400,
      code: 'INVALID_ARGUMENT',
      message: 'Unsupported request or file payload. Please try a smaller file or plain text.',
    };
  }
  if (lower.includes('permission_denied') || lower.includes('403')) {
    return {
      status: 403,
      code: 'PERMISSION_DENIED',
      message: 'AI service permission denied. Please verify server credentials.',
    };
  }
  if (lower.includes('504') || isTimeoutOrAbortError(error)) {
    return {
      status: 504,
      code: 'AI_TIMEOUT',
      message: 'KlasVault AI took too long to respond. Please tap Retry for a fresh fast response.',
    };
  }
  if (lower.includes('resource_exhausted') || lower.includes('429') || lower.includes('rate limit')) {
    return {
      status: 429,
      code: 'RATE_LIMIT_EXCEEDED',
      message: 'KlasVault AI is handling high traffic right now. Please wait a few seconds and retry.',
    };
  }
  if (lower.includes('503') || lower.includes('unavailable') || lower.includes('high demand')) {
    return {
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
      message: 'KlasVault AI is temporarily busy. Please tap Retry in a moment.',
    };
  }
  if (lower.includes('not_found') || lower.includes('404')) {
    return {
      status: 404,
      code: 'MODEL_NOT_FOUND',
      message: 'The AI tutor model is temporarily unavailable. Please retry.',
    };
  }
  return {
    status: 500,
    code: 'INTERNAL_ERROR',
    message: 'Unexpected error while contacting KlasVault AI. Please retry.',
  };
}

function parseGeminiJson<T>(rawText: string | undefined, contextLabel: string): T {
  const cleaned = (rawText ?? '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  if (!cleaned) {
    throw new Error(`503 Empty response from AI while generating ${contextLabel}. Please retry.`);
  }

  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1)) as T;
      } catch {
        // Fall through to retryable error
      }
    }
    throw new Error(
      `503 AI response format was incomplete while generating ${contextLabel}. Please retry.`
    );
  }
}

/**
 * Deterministic recursive-descent arithmetic evaluator (no eval/Function)
 * used to verify LLM-generated numerical answers in /api/solve-math and /api/quant-lab.
 */
function evaluateSafeMathFormula(rawExpr: string): number | null {
  try {
    const normalized = rawExpr
      .replace(/×/g, '*')
      .replace(/÷/g, '/')
      .replace(/−/g, '-')
      .replace(/π/g, 'pi')
      .replace(/,/g, '')
      .replace(/√\(/g, 'sqrt(')
      .replace(/√(\d+(\.\d+)?)/g, 'sqrt($1)')
      .trim();
    if (!normalized || normalized.length > 400) return null;

    type Tok =
      | { type: 'num'; value: number }
      | { type: 'id'; value: string }
      | { type: 'op'; value: string }
      | { type: 'lparen' }
      | { type: 'rparen' };

    const tokens: Tok[] = [];
    let i = 0;
    while (i < normalized.length) {
      const ch = normalized[i];
      if (/\s/.test(ch)) {
        i++;
        continue;
      }
      if (/\d|\./.test(ch)) {
        let numStr = '';
        let dots = 0;
        while (i < normalized.length && /[\d.]/.test(normalized[i])) {
          if (normalized[i] === '.') dots++;
          if (dots > 1) return null;
          numStr += normalized[i++];
        }
        const n = Number(numStr);
        if (!Number.isFinite(n)) return null;
        tokens.push({ type: 'num', value: n });
        continue;
      }
      if (/[a-zA-Z]/.test(ch)) {
        let id = '';
        while (i < normalized.length && /[a-zA-Z]/.test(normalized[i])) {
          id += normalized[i++].toLowerCase();
        }
        tokens.push({ type: 'id', value: id });
        continue;
      }
      if (ch === '(') {
        tokens.push({ type: 'lparen' });
        i++;
        continue;
      }
      if (ch === ')') {
        tokens.push({ type: 'rparen' });
        i++;
        continue;
      }
      if ('+-*/^%'.includes(ch)) {
        tokens.push({ type: 'op', value: ch });
        i++;
        continue;
      }
      return null;
    }

    const expanded: Tok[] = [];
    const startsVal = (t: Tok) => t.type === 'num' || t.type === 'id' || t.type === 'lparen';
    const endsVal = (t: Tok) =>
      t.type === 'num' ||
      t.type === 'rparen' ||
      (t.type === 'id' && (t.value === 'pi' || t.value === 'e')) ||
      (t.type === 'op' && t.value === '%');
    for (const curr of tokens) {
      const prev = expanded[expanded.length - 1];
      if (prev && endsVal(prev) && startsVal(curr)) {
        expanded.push({ type: 'op', value: '*' });
      }
      expanded.push(curr);
    }

    let pos = 0;
    const peek = () => expanded[pos];
    const consume = () => expanded[pos++];

    const parseExpr = (): number => {
      let left = parseTerm();
      while (
        peek()?.type === 'op' &&
        ((peek() as { type: 'op'; value: string }).value === '+' ||
          (peek() as { type: 'op'; value: string }).value === '-')
      ) {
        const op = (consume() as { type: 'op'; value: string }).value;
        const right = parseTerm();
        left = op === '+' ? left + right : left - right;
      }
      return left;
    };

    const parseTerm = (): number => {
      let left = parsePow();
      while (
        peek()?.type === 'op' &&
        ((peek() as { type: 'op'; value: string }).value === '*' ||
          (peek() as { type: 'op'; value: string }).value === '/')
      ) {
        const op = (consume() as { type: 'op'; value: string }).value;
        const right = parsePow();
        if (op === '*') left *= right;
        else {
          if (right === 0) throw new Error('div0');
          left /= right;
        }
      }
      return left;
    };

    const parsePow = (): number => {
      let base = parseUnary();
      if (peek()?.type === 'op' && (peek() as { type: 'op'; value: string }).value === '^') {
        consume();
        base = Math.pow(base, parsePow());
      }
      return base;
    };

    const parseUnary = (): number => {
      if (peek()?.type === 'op') {
        const op = (peek() as { type: 'op'; value: string }).value;
        if (op === '+' || op === '-') {
          consume();
          const v = parseUnary();
          return op === '-' ? -v : v;
        }
      }
      return parsePostfix();
    };

    const parsePostfix = (): number => {
      let v = parsePrimary();
      while (peek()?.type === 'op' && (peek() as { type: 'op'; value: string }).value === '%') {
        consume();
        v /= 100;
      }
      return v;
    };

    const parsePrimary = (): number => {
      const t = peek();
      if (!t) throw new Error('eof');
      if (t.type === 'num') {
        consume();
        return t.value;
      }
      if (t.type === 'id') {
        consume();
        if (t.value === 'pi') return Math.PI;
        if (t.value === 'e') return Math.E;
        if (peek()?.type !== 'lparen') throw new Error('fn');
        consume();
        const arg = parseExpr();
        if (peek()?.type !== 'rparen') throw new Error('rparen');
        consume();
        switch (t.value) {
          case 'sqrt':
            return Math.sqrt(arg);
          case 'abs':
            return Math.abs(arg);
          case 'log':
            return Math.log10(arg);
          case 'ln':
            return Math.log(arg);
          case 'sin':
            return Math.sin(arg);
          case 'cos':
            return Math.cos(arg);
          case 'tan':
            return Math.tan(arg);
          default:
            throw new Error('unsupported');
        }
      }
      if (t.type === 'lparen') {
        consume();
        const v = parseExpr();
        if (peek()?.type !== 'rparen') throw new Error('rparen');
        consume();
        return v;
      }
      throw new Error('unexpected');
    };

    const result = parseExpr();
    if (pos !== expanded.length || !Number.isFinite(result)) return null;
    return result;
  } catch {
    return null;
  }
}

function formatVerifiedNumber(val: number, isCurrency: boolean): string {
  const decimals = isCurrency ? 2 : Math.abs(val) < 10 ? 4 : 2;
  const rounded = Number(val.toFixed(decimals));
  return rounded.toLocaleString('en-US', {
    minimumFractionDigits: isCurrency ? 2 : 0,
    maximumFractionDigits: decimals,
  });
}

async function extractDocxTextFromBase64(base64Data: string): Promise<string> {
  try {
    const buf = Buffer.from(base64Data, 'base64');
    if (buf.length < 30 || buf.length > 20 * 1024 * 1024) return '';
    try {
      const mammothResult = await mammoth.extractRawText({ buffer: buf });
      const cleaned = (mammothResult.value || '').replace(/\n{3,}/g, '\n\n').trim();
      if (cleaned) return cleaned;
    } catch {
      // Fallback to bounded streaming ZIP XML extractor below
    }
    return await extractDocxTextFromZipBuffer(buf);
  } catch {
    return '';
  }
}

async function extractPptxTextFromBase64(base64Data: string, fileName?: string): Promise<string> {
  try {
    const buf = Buffer.from(base64Data, 'base64');
    if (buf.length < 30 || buf.length > 20 * 1024 * 1024) return '';
    const parsed = await extractPptxSlidesFromBuffer(buf, { fileName });
    return parsed.contentText;
  } catch {
    return '';
  }
}

const SERVER_MIME_BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ppt: 'application/vnd.ms-powerpoint',
  txt: 'text/plain',
  log: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

function inferServerMimeType(fileName: string, rawMime?: string): string {
  const trimmed = (rawMime || '').trim();
  if (trimmed && trimmed !== 'application/octet-stream') {
    return trimmed;
  }
  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  return SERVER_MIME_BY_EXTENSION[ext] || 'application/octet-stream';
}

type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } }
  | { fileData: { fileUri: string; mimeType: string } };

const INLINE_BASE64_THRESHOLD = 18_500_000; // ~13.8 MB raw -> safely under Gemini's 20 MB inline limit

async function buildGeminiBinaryPart(
  mimeType: string,
  base64Data: string,
  fileName?: string
): Promise<GeminiPart> {
  if (base64Data.length <= INLINE_BASE64_THRESHOLD) {
    return {
      inlineData: {
        mimeType,
        data: base64Data,
      },
    };
  }
  const ai = getGenAIClient();
  const bytes = Buffer.from(base64Data, 'base64');
  const blob = new Blob([bytes], { type: mimeType });
  const uploaded = await ai.files.upload({
    file: blob,
    config: {
      mimeType,
      displayName: (fileName || 'lecture-file').slice(0, 120),
    },
  });
  if (!uploaded.uri) {
    throw new Error('Failed to obtain uploaded Gemini file URI.');
  }
  return {
    fileData: {
      fileUri: uploaded.uri,
      mimeType: uploaded.mimeType || mimeType,
    },
  };
}

interface CachedSessionAttachments {
  updatedAt: number;
  attachments: Map<string, { signature: string; parts: GeminiPart[] }>;
}

const CHAT_CONTEXT_CACHE_MAX_SESSIONS = 150;
const CHAT_CONTEXT_CACHE_TTL_MS = 2 * 60 * 60 * 1000;
const chatContextCache = new Map<string, CachedSessionAttachments>();

function pruneChatContextCache(): void {
  const now = Date.now();
  for (const [key, entry] of chatContextCache.entries()) {
    if (now - entry.updatedAt > CHAT_CONTEXT_CACHE_TTL_MS) {
      chatContextCache.delete(key);
    }
  }
  while (chatContextCache.size > CHAT_CONTEXT_CACHE_MAX_SESSIONS) {
    const oldestKey = chatContextCache.keys().next().value;
    if (!oldestKey) break;
    chatContextCache.delete(oldestKey);
  }
}

async function buildSingleAttachmentParts(
  att: ChatAttachmentInput,
  perNoteCharLimit: number
): Promise<GeminiPart[]> {
  const parts: GeminiPart[] = [];
  const resolvedMime = inferServerMimeType(att.fileName || '', att.mimeType);
  const lowerName = (att.fileName || '').toLowerCase();
  const isDocx =
    resolvedMime.includes('wordprocessingml') || lowerName.endsWith('.docx');
  const isPptx =
    resolvedMime.includes('presentationml') || lowerName.endsWith('.pptx');

  const header = `[Attached Lecture Note: "${att.title}" | Course: ${att.courseCode || 'General'} | File: ${att.fileName}]`;

  if (att.contentText && att.contentText.trim()) {
    parts.push({
      text: `${header}\n\n${att.contentText.slice(0, perNoteCharLimit)}`,
    });
  } else if (att.base64Data && att.base64Data.trim()) {
    if (isDocx) {
      const docxText = await extractDocxTextFromBase64(att.base64Data);
      if (docxText) {
        parts.push({
          text: `${header}\n\n${docxText.slice(0, perNoteCharLimit)}`,
        });
      } else {
        parts.push({
          text: `${header}\n\n[Note: This Word document could not be parsed automatically because its internal XML was unreadable or password-protected.]`,
        });
      }
      return parts;
    }

    if (isPptx) {
      const pptxText = await extractPptxTextFromBase64(att.base64Data, att.fileName);
      if (pptxText) {
        parts.push({
          text: `${header}\n\n${pptxText.slice(0, perNoteCharLimit)}`,
        });
      } else {
        parts.push({
          text: `${header}\n\n[${IMAGE_HEAVY_PPTX_WARNING}]`,
        });
      }
      return parts;
    }

    if (resolvedMime === 'application/octet-stream') {
      try {
        const decoded = Buffer.from(att.base64Data, 'base64').toString('utf8').trim();
        if (decoded) {
          parts.push({
            text: `${header}\n\n${decoded.slice(0, perNoteCharLimit)}`,
          });
          return parts;
        }
      } catch {
        // Ignore binary decoding failure
      }
    }

    const safeBinaryMime =
      resolvedMime === 'application/octet-stream' ? 'application/pdf' : resolvedMime;
    parts.push({ text: header });
    parts.push(await buildGeminiBinaryPart(safeBinaryMime, att.base64Data, att.fileName));
  } else {
    parts.push({ text: header });
  }

  return parts;
}

async function resolveChatAttachmentParts(
  sessionId: string | undefined,
  attachments: ChatAttachmentInput[]
): Promise<{
  parts: GeminiPart[];
  missingIds: string[];
  cachedAttachmentIds: string[];
}> {
  pruneChatContextCache();
  const perNoteCharLimit = Math.max(
    8000,
    Math.min(45000, Math.floor(140000 / Math.max(1, attachments.length)))
  );

  const cleanSessionId =
    typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim().slice(0, 128) : '';
  let sessionEntry = cleanSessionId ? chatContextCache.get(cleanSessionId) : undefined;
  if (sessionEntry && Date.now() - sessionEntry.updatedAt > CHAT_CONTEXT_CACHE_TTL_MS) {
    chatContextCache.delete(cleanSessionId);
    sessionEntry = undefined;
  }

  const allParts: GeminiPart[] = [];
  const missingIds: string[] = [];
  const cachedAttachmentIds: string[] = [];

  for (const att of attachments) {
    if (att.cached) {
      const cached = sessionEntry?.attachments.get(att.id);
      const signatureMatches = !att.signature || (cached && cached.signature === att.signature);
      if (cached && signatureMatches) {
        allParts.push(...cached.parts);
        cachedAttachmentIds.push(att.id);
      } else {
        missingIds.push(att.id);
      }
      continue;
    }

    const builtParts = await buildSingleAttachmentParts(att, perNoteCharLimit);
    allParts.push(...builtParts);

    if (cleanSessionId && (att.contentText?.trim() || att.base64Data?.trim())) {
      if (!sessionEntry) {
        sessionEntry = { updatedAt: Date.now(), attachments: new Map() };
        chatContextCache.set(cleanSessionId, sessionEntry);
      } else {
        sessionEntry.updatedAt = Date.now();
      }
      const sig =
        att.signature ||
        `${att.id}:${att.fileName}:${att.contentText?.length || 0}:${att.base64Data?.length || 0}`;
      sessionEntry.attachments.set(att.id, {
        signature: sig,
        parts: builtParts,
      });
      cachedAttachmentIds.push(att.id);
    }
  }

  return { parts: allParts, missingIds, cachedAttachmentIds };
}

async function buildSingleNoteParts(
  note: PracticeNoteRequestBody,
  promptText: string
): Promise<GeminiPart[]> {
  const fileName = (note.fileName || 'note.txt').slice(0, 200);
  const mimeType = inferServerMimeType(fileName, note.mimeType).slice(0, 150);
  const lowerName = fileName.toLowerCase();
  const isDocx = mimeType.includes('wordprocessingml') || lowerName.endsWith('.docx');
  const isPptx = mimeType.includes('presentationml') || lowerName.endsWith('.pptx');

  let resolvedText = (note.contentText || '').trim();
  if (!resolvedText && isDocx && note.base64Data) {
    resolvedText = await extractDocxTextFromBase64(note.base64Data);
  } else if (!resolvedText && isPptx && note.base64Data) {
    resolvedText = await extractPptxTextFromBase64(note.base64Data, fileName);
  }

  if (resolvedText) {
    return [
      {
        text: `${promptText}\n\n[Course: ${note.courseCode || 'General'} | Lecture: "${note.title || fileName}"]\n\n--- LECTURE CONTENT ---\n${resolvedText.slice(0, 85000)}`,
      },
    ];
  }

  if (!isDocx && !isPptx && note.base64Data && note.base64Data.trim()) {
    const safeMime = mimeType === 'application/octet-stream' ? 'application/pdf' : mimeType;
    return [
      await buildGeminiBinaryPart(safeMime, note.base64Data, fileName),
      {
        text: `${promptText}\n\n[Course: ${note.courseCode || 'General'} | Lecture: "${note.title || fileName}"]`,
      },
    ];
  }

  return [
    {
      text: `${promptText}\n\n[Course: ${note.courseCode || 'General'} | Lecture: "${note.title || fileName}"]`,
    },
  ];
}

export function createApiApp(): Express {
  const app = express();
  app.set('trust proxy', 1);

  app.use(createSecurityHeadersMiddleware());
  app.use(
    compression({
      filter: (req, res) => {
        if (req.path === '/api/chat') return false;
        return compression.filter(req, res);
      },
    })
  );
  app.use('/api', createCorsMiddleware());

  const aiRateLimiter = createAiRateLimiter();
  const submissionRateLimiter = createSubmissionRateLimiter();
  app.use(
    [
      '/api/extract',
      '/api/study-pack',
      '/api/quiz',
      '/api/quant-lab',
      '/api/solve-math',
      '/api/study-plan',
      '/api/chat',
      '/api/submissions',
      '/api/feedback',
    ],
    verifyApiAuthMiddleware
  );
  app.use(
    [
      '/api/extract',
      '/api/study-pack',
      '/api/quiz',
      '/api/quant-lab',
      '/api/solve-math',
      '/api/study-plan',
      '/api/chat',
    ],
    aiRateLimiter
  );

  const parseSmallJson = express.json({ limit: '2mb' });
  const parseMediumJson = express.json({ limit: '6mb' });
  const parseUploadJson = express.json({ limit: '22mb' });

  app.use((req: Request, res: Response, next: NextFunction) => {
    if (
      req.path === '/api/extract' ||
      req.path === '/api/study-pack' ||
      req.path === '/api/chat'
    ) {
      parseUploadJson(req, res, next);
    } else if (
      req.path === '/api/quiz' ||
      req.path === '/api/quant-lab' ||
      req.path === '/api/solve-math'
    ) {
      parseMediumJson(req, res, next);
    } else {
      parseSmallJson(req, res, next);
    }
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    const mem = process.memoryUsage();
    res.json({
      ok: true,
      aiConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
      uptimeSec: Math.round(process.uptime()),
      heapUsedMb: Math.round(mem.heapUsed / (1024 * 1024)),
    });
  });

  app.post('/api/extract', async (req: Request, res: Response) => {
    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableFinished) clientClosed = true;
    });
    try {
      const body = req.body as ExtractRequestBody;
      const fileName = (body.fileName || 'Lecture Note').slice(0, 200);
      const mimeType = inferServerMimeType(fileName, body.mimeType).slice(0, 150);
      const customTitle = typeof body.title === 'string' ? body.title.trim() : '';
      const contentText = typeof body.contentText === 'string' ? body.contentText : '';
      const base64Data = typeof body.base64Data === 'string' ? body.base64Data : '';

      if (!contentText.trim() && !base64Data.trim()) {
        res.status(400).json({ error: 'Uploaded file payload is empty.' });
        return;
      }

      const lowerName = fileName.toLowerCase();
      const isDocx =
        mimeType.includes('wordprocessingml') || lowerName.endsWith('.docx');
      const isPptx =
        mimeType.includes('presentationml') || lowerName.endsWith('.pptx');

      let resolvedText = contentText.trim();
      if (!resolvedText && isDocx && base64Data.trim()) {
        resolvedText = await extractDocxTextFromBase64(base64Data);
      } else if (!resolvedText && isPptx && base64Data.trim()) {
        resolvedText = await extractPptxTextFromBase64(base64Data, fileName);
      }

      const fallbackTitle =
        customTitle || fileName.replace(/\.[^/.]+$/, '').trim() || 'Lecture Note';

      if (isDocx && !resolvedText) {
        res.json({
          title: fallbackTitle.slice(0, 160),
          topics: [],
          contentText:
            'Word document saved in your private Vault. No plain XML text could be extracted automatically (the file may be scanned or password-protected).',
        });
        return;
      }

      if (isPptx && !resolvedText) {
        res.json({
          title: fallbackTitle.slice(0, 160),
          topics: [],
          contentText: `PowerPoint presentation "${fileName}" saved in your Private Vault. ${IMAGE_HEAVY_PPTX_WARNING}`,
        });
        return;
      }

      let extractedTitle = fallbackTitle;
      let topics: string[] = [];
      let extractedBody = resolvedText.slice(0, 60000);

      if (resolvedText) {
        try {
          const ai = getGenAIClient();
          const metadataPrompt = [
            `Analyze this university lecture note "${fileName}" and generate metadata.`,
            'Return clean JSON with:',
            '- title: A concise, descriptive lecture note title (<= 140 chars).',
            '- topics: 3 to 4 concise topic tags (no # prefix, each <= 32 chars).',
            '',
            '--- LECTURE EXCERPT ---',
            resolvedText.slice(0, 16000),
          ].join('\n');

          const response = await runWithGeminiRetryAndFallback(
            (model, disableThinking, attemptSignal) =>
              ai.models.generateContent({
                model,
                contents: metadataPrompt,
                config: {
                  abortSignal: attemptSignal,
                  thinkingConfig: disableThinking ? undefined : buildThinkingConfig(model, 'low'),
                  systemInstruction:
                    'Generate an accurate, concise lecture title and 3-4 topic tags.',
                  responseMimeType: 'application/json',
                  responseSchema: {
                    type: Type.OBJECT,
                    properties: {
                      title: { type: Type.STRING },
                      topics: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                      },
                    },
                    required: ['title', 'topics'],
                  },
                },
              }),
            undefined,
            FAST_LITE_FIRST_CHAIN,
            () => clientClosed,
            { attemptTimeoutMs: 10_000, totalBudgetMs: 18_000 }
          );

          const parsed = parseGeminiJson<Record<string, unknown>>(response.text, 'note metadata');
          extractedTitle =
            customTitle ||
            (typeof parsed.title === 'string' && parsed.title.trim()
              ? parsed.title.trim()
              : fallbackTitle);

          topics = Array.isArray(parsed.topics)
            ? parsed.topics
                .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
                .map((t) => t.trim().replace(/^#/, '').slice(0, 40))
                .slice(0, 8)
            : [];
        } catch {
          // Non-fatal: keep locally extracted body & fallback title so upload succeeds immediately
        }
      } else {
        const ai = getGenAIClient();
        const safeInlineMime =
          mimeType === 'application/octet-stream' ? 'application/pdf' : mimeType;

        const prompt = [
          `Inspect the uploaded lecture note "${fileName}" (${safeInlineMime}).`,
          'Return clean JSON with:',
          '- title: A concise, descriptive lecture note title (<= 140 chars).',
          '- topics: 3 to 4 concise topic tags (no # prefix, each <= 32 chars).',
          '- contentText: Faithful, cleanly formatted readable transcription of the lecture content (headings, bullet lists, formulas preserved, up to 35,000 chars).',
        ].join('\n');

        const binaryPart = await buildGeminiBinaryPart(safeInlineMime, base64Data, fileName);
        const parts: GeminiPart[] = [binaryPart, { text: prompt }];

        const response = await runWithGeminiRetryAndFallback(
          (model, disableThinking, attemptSignal) =>
            ai.models.generateContent({
              model,
              contents: { parts },
              config: {
                abortSignal: attemptSignal,
                thinkingConfig: disableThinking ? undefined : buildThinkingConfig(model, 'low'),
                systemInstruction:
                  'Transcribe and index university lecture files accurately without omitting formulas, definitions, or examples.',
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    topics: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                    contentText: { type: Type.STRING },
                  },
                  required: ['title', 'topics', 'contentText'],
                },
              },
            }),
          undefined,
          FAST_MODEL_CHAIN,
          () => clientClosed,
          { attemptTimeoutMs: 18_000, totalBudgetMs: 32_000 }
        );

        const parsed = parseGeminiJson<Record<string, unknown>>(response.text, 'note transcription');
        extractedTitle =
          customTitle ||
          (typeof parsed.title === 'string' && parsed.title.trim()
            ? parsed.title.trim()
            : fallbackTitle);

        topics = Array.isArray(parsed.topics)
          ? parsed.topics
              .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
              .map((t) => t.trim().replace(/^#/, '').slice(0, 40))
              .slice(0, 8)
          : [];

        extractedBody =
          typeof parsed.contentText === 'string' && parsed.contentText.trim()
            ? parsed.contentText.trim().slice(0, 60000)
            : '';
      }

      res.json({
        title: extractedTitle.slice(0, 160),
        topics,
        contentText: extractedBody,
      });
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });

  app.post('/api/study-pack', async (req: Request, res: Response) => {
    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableFinished) clientClosed = true;
    });
    try {
      const body = req.body as ExtractRequestBody & { noteId?: string; courseCode?: string };
      const fileName = (body.fileName || 'Lecture Handout').slice(0, 200);
      const mimeType = inferServerMimeType(fileName, body.mimeType).slice(0, 150);
      const customTitle = typeof body.title === 'string' ? body.title.trim() : '';
      const courseCode =
        typeof body.courseCode === 'string' && body.courseCode.trim()
          ? body.courseCode.trim().toUpperCase().slice(0, 32)
          : 'GENERAL';
      const contentText = typeof body.contentText === 'string' ? body.contentText : '';
      const base64Data = typeof body.base64Data === 'string' ? body.base64Data : '';

      if (!contentText.trim() && !base64Data.trim()) {
        res.status(400).json({ error: 'Uploaded handout payload is empty.' });
        return;
      }

      const lowerName = fileName.toLowerCase();
      const isDocx = mimeType.includes('wordprocessingml') || lowerName.endsWith('.docx');
      const isPptx = mimeType.includes('presentationml') || lowerName.endsWith('.pptx');

      let resolvedText = contentText.trim();
      if (!resolvedText && isDocx && base64Data.trim()) {
        resolvedText = await extractDocxTextFromBase64(base64Data);
      } else if (!resolvedText && isPptx && base64Data.trim()) {
        resolvedText = await extractPptxTextFromBase64(base64Data, fileName);
      }

      const fallbackTitle =
        customTitle || fileName.replace(/\.[^/.]+$/, '').trim() || 'Lecture Handout';

      if ((isDocx || isPptx) && !resolvedText) {
        res.status(422).json({
          error: isPptx
            ? `No selectable text found inside "${fileName}". Export it as PDF so visual slides can be analyzed.`
            : `Could not extract text from "${fileName}". Try exporting as PDF or removing password protection.`,
          code: 'UNREADABLE_HANDOUT',
        });
        return;
      }

      const ai = getGenAIClient();
      const safeInlineMime =
        mimeType === 'application/octet-stream' ? 'application/pdf' : mimeType;

      const instructions = [
        `Analyze the university lecture handout "${fileName}" (Course: ${courseCode}).`,
        'Adapt intelligently to the exact academic level and discipline of the uploaded handout across ALL university levels (100L foundation, 200L–400L core, 500L honours/engineering/law, or postgraduate — covering Sciences, Engineering, Medicine, Law, Arts, Humanities, Economics, Finance, Accounting, and Management Sciences).',
        'Notice the handout may include page or slide markers like [Page N] or [Slide N]. Cite exact page or slide numbers wherever present.',
        'Return clean JSON matching these strict university exam standards:',
        '- title: Concise lecture handout title (<= 140 chars).',
        '- topics: 3 to 5 concise exam topic tags (no # prefix, each <= 32 chars).',
        '- examBreakdown: High-signal Test-on-Test Survival guide in Markdown using EXACTLY these three sections: "## Core Concepts", "## Key Formulas & Definitions", and "## Common Exam Traps".',
        '  * Inside "## Core Concepts": focus on testable principles, causal mechanisms, legal/theoretical rules, and lecturer-emphasized distinctions with exact [Page N] or [Slide N] citations.',
        '  * Inside "## Key Formulas & Definitions": state exact definitions/theorems lecturers grade word-for-word, list every key formula with variable definitions and units, AND include at least one complete worked step-by-step calculation when quantitative methods appear in the handout.',
        '  * Inside "## Common Exam Traps": highlight classic test trick questions (e.g., sign errors, boundary conditions, exception clauses, unit mismatches, conflated concepts) citing exact [Page N] or [Slide N] markers.',
        '  * Use clean Unicode math notation (×, ÷, −, ², √, ≥, ≤) and NEVER output raw $ LaTeX.',
        resolvedText
          ? ''
          : '- transcribedText: Cleanly formatted readable transcription of the key lecture content from the uploaded whiteboard/image (up to 25,000 chars).',
        '- flashcards: Generate between 8 and 12 concise active-recall flashcards (aim for 10). Focus on exact graded definitions, worked formula steps, mechanisms, and edge-case traps—avoid shallow trivia.',
        '- questions: Generate EXACTLY 5 complex, multi-step university exam-difficulty MCQs (EVERY single question Q1 through Q5 must be genuinely challenging — zero easy 1-step recall). Question-by-question structure:',
        '  * Q1: Multi-step numerical computation OR formal multi-condition rule evaluation.',
        '  * Q2: Real-world or laboratory/legal/financial scenario analysis with competing variables and an embedded distractor.',
        '  * Q3: Edge-case / exception trap (testing where a textbook formula, theorem, or principle breaks down or flips sign).',
        '  * Q4: Comparative synthesis combining two or more concepts/sections from the handout (e.g., trade-off, mechanism comparison, or sequential deduction).',
        '  * Q5: Integrative mastery problem requiring careful elimination of plausible university exam traps.',
        '  * Every question MUST include: id ("q1".."q5"), clear exam stem, options (exactly 4 plausible, distinct choices engineered from real calculation slips or conceptual misconceptions), correctIndex (0-3), exact sourceRef ("Slide N" / "Page N"), and explanation (3-4 sentences detailing BOTH the exact step-by-step proof/calculation for why the correct option holds AND specifically why EACH of the other 3 distractors fails as a trap).',
      ]
        .filter(Boolean)
        .join('\n');

      const parts: GeminiPart[] = resolvedText
        ? [
            {
              text: `${instructions}\n\n--- HANDOUT CONTENT ---\n${resolvedText.slice(0, 65000)}`,
            },
          ]
        : [
            await buildGeminiBinaryPart(safeInlineMime, base64Data, fileName),
            { text: instructions },
          ];

      const schemaProps: Record<string, unknown> = {
        title: { type: Type.STRING },
        topics: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
        examBreakdown: { type: Type.STRING },
        flashcards: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              front: { type: Type.STRING },
              back: { type: Type.STRING },
            },
            required: ['front', 'back'],
          },
        },
        questions: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              question: { type: Type.STRING },
              options: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              correctIndex: { type: Type.INTEGER },
              sourceRef: { type: Type.STRING },
              explanation: { type: Type.STRING },
            },
            required: ['id', 'question', 'options', 'correctIndex', 'sourceRef', 'explanation'],
          },
        },
      };

      const requiredFields = ['title', 'topics', 'examBreakdown', 'flashcards', 'questions'];
      if (!resolvedText) {
        schemaProps.transcribedText = { type: Type.STRING };
        requiredFields.push('transcribedText');
      }

      const response = await runWithGeminiRetryAndFallback(
        (model, disableThinking, attemptSignal) =>
          ai.models.generateContent({
            model,
            contents: { parts },
            config: {
              abortSignal: attemptSignal,
              thinkingConfig: disableThinking ? undefined : buildThinkingConfig(model, 'low'),
              systemInstruction:
                'You are a rigorous senior university professor and exam coach supporting ALL undergraduate and postgraduate levels (100L–500L+, across Sciences, Engineering, Medicine, Law, Humanities, Economics, Finance, Accounting, and Management). Prioritize worked step-by-step reasoning, exact lecturer-graded definitions, and complex question-by-question exam problems. Every single quiz question (Q1–Q5) must be multi-step, analytical, or scenario-based — never trivial 1-step recall. Always cite exact [Page N]/[Slide N] markers, explain BOTH why the right option holds AND why every distractor fails, use clean Unicode math notation, and never output raw LaTeX dollar signs.',
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: schemaProps,
                required: requiredFields,
              },
            },
          }),
        undefined,
        FAST_MODEL_CHAIN,
        () => clientClosed,
        { attemptTimeoutMs: 18_000, totalBudgetMs: 36_000 }
      );

      const parsed = parseGeminiJson<{
        title?: string;
        topics?: string[];
        examBreakdown?: string;
        transcribedText?: string;
        flashcards?: Array<{ front?: string; back?: string }>;
        questions?: Array<{
          id?: string;
          question?: string;
          options?: string[];
          correctIndex?: number;
          sourceRef?: string;
          explanation?: string;
        }>;
      }>(response.text, 'study pack');

      const finalTitle =
        customTitle ||
        (typeof parsed.title === 'string' && parsed.title.trim()
          ? parsed.title.trim()
          : fallbackTitle);

      const topics = Array.isArray(parsed.topics)
        ? parsed.topics
            .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
            .map((t) => t.trim().replace(/^#/, '').slice(0, 40))
            .slice(0, 8)
        : [];

      const examBreakdown =
        typeof parsed.examBreakdown === 'string' && parsed.examBreakdown.trim()
          ? parsed.examBreakdown.trim().slice(0, 20000)
          : `## Core Concepts\n\nKey exam concepts extracted from **${finalTitle}**.\n\n## Key Formulas & Definitions\n\nReview handout equations and terms.\n\n## Common Exam Traps\n\nDouble-check assumptions and boundary cases.`;

      const finalContentText = (
        resolvedText ||
        (typeof parsed.transcribedText === 'string' ? parsed.transcribedText.trim() : '') ||
        examBreakdown
      ).slice(0, 60000);

      const flashcards = (Array.isArray(parsed.flashcards) ? parsed.flashcards : [])
        .slice(0, 12)
        .filter((c) => c && (c.front || c.back))
        .map((c) => ({
          front: String(c.front || 'Key Concept').trim().slice(0, 1000),
          back: String(c.back || 'Review handout section.').trim().slice(0, 4000),
        }));

      const questions = (Array.isArray(parsed.questions) ? parsed.questions : [])
        .slice(0, 5)
        .map((q, idx) => {
          const opts = Array.isArray(q.options) ? q.options.slice(0, 4).map(String) : [];
          while (opts.length < 4) opts.push(`Option ${opts.length + 1}`);
          const safeIdx =
            typeof q.correctIndex === 'number' && q.correctIndex >= 0 && q.correctIndex < 4
              ? q.correctIndex
              : 0;
          const sourceRef =
            typeof q.sourceRef === 'string' && q.sourceRef.trim()
              ? q.sourceRef.trim().slice(0, 80)
              : undefined;
          return {
            id: q.id || `q_${idx + 1}`,
            question: String(q.question || `Question ${idx + 1}`),
            options: opts,
            correctIndex: safeIdx,
            ...(sourceRef ? { sourceRef } : {}),
            explanation: String(q.explanation || 'Review the lecture breakdown for details.'),
          };
        });

      const authUser = (req as AuthenticatedRequest).authUser;
      const quizToken =
        questions.length > 0
          ? signQuizAnswerKey({
              uid: authUser?.uid || 'guest',
              noteId: (body.noteId || finalTitle || 'note').slice(0, 128),
              courseCode,
              correctIndices: questions.map((q) => q.correctIndex),
            })
          : undefined;

      res.json({
        title: finalTitle.slice(0, 160),
        topics,
        examBreakdown,
        contentText: finalContentText,
        flashcards,
        quiz: {
          questions,
          quizToken,
        },
      });
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });

  app.post('/api/quiz', async (req: Request, res: Response) => {
    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableFinished) clientClosed = true;
    });
    try {
      const body = req.body as PracticeNoteRequestBody;
      if (!body.contentText?.trim() && !body.base64Data?.trim()) {
        res.status(400).json({ error: 'Lecture note content is required to build a quiz.' });
        return;
      }

      const ai = getGenAIClient();
      const prompt = [
        'Create a rigorous 5-question university exam quiz grounded strictly in this lecture handout, calibrated to the level of the material (100L through 500L/PG across any academic discipline).',
        'CRITICAL COMPLEXITY RULE: EVERY SINGLE QUESTION (Q1 through Q5, question by question) MUST be complex, multi-step, and exam-worthy — NO easy single-fact definitions or obvious throwaway options:',
        '- Q1: Multi-step numerical problem OR formal multi-condition conceptual evaluation.',
        '- Q2: Scenario/case/experimental-design analysis with competing data and subtle traps.',
        '- Q3: Boundary condition / exception rule test (where a standard formula, doctrine, or assumption fails).',
        '- Q4: Cross-section synthesis combining at least two distinct principles, equations, or clauses from the handout.',
        '- Q5: Integrative judgment problem testing the exact calculation slips or conceptual traps lecturers grade harshly on.',
        'Every question MUST include:',
        '- id: short identifier (e.g. "q1")',
        '- question: rich, unambiguous university exam stem',
        '- options: array of exactly 4 plausible, distinct choices engineered from real student mistakes',
        '- correctIndex: integer 0-3',
        '- sourceRef: exact page/slide or section reference (e.g. "Slide 14", "Page 3")',
        '- explanation: 3-4 sentences explaining BOTH why the correct option is right (showing exact steps if numerical) AND specifically why each of the 3 remaining distractors is a trap.',
      ].join('\n');

      const parts = await buildSingleNoteParts(body, prompt);

      const response = await runWithGeminiRetryAndFallback(
        (model, disableThinking, attemptSignal) =>
          ai.models.generateContent({
            model,
            contents: { parts },
            config: {
              abortSignal: attemptSignal,
              thinkingConfig: disableThinking ? undefined : buildThinkingConfig(model, 'medium'),
              systemInstruction:
                'You are a university professor across all levels (100L–500L+/PG, STEM, Law, Medicine, Arts, Social & Management Sciences) writing challenging, complex question-by-question 5-item exams grounded strictly in the uploaded handout. Every single question Q1–Q5 must demand multi-step reasoning, synthesis, or trap detection. Always cite exact [Page N]/[Slide N] sourceRef and explain BOTH why the right option works AND why each of the 3 distractors is a trap. Use clean Unicode math (×, ÷, −, ², √) and never raw $ LaTeX.',
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  questions: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        id: { type: Type.STRING },
                        question: { type: Type.STRING },
                        options: {
                          type: Type.ARRAY,
                          items: { type: Type.STRING },
                        },
                        correctIndex: { type: Type.INTEGER },
                        sourceRef: { type: Type.STRING },
                        explanation: { type: Type.STRING },
                      },
                      required: ['id', 'question', 'options', 'correctIndex', 'sourceRef', 'explanation'],
                    },
                  },
                },
                required: ['questions'],
              },
            },
          }),
        undefined,
        FAST_MODEL_CHAIN,
        () => clientClosed,
        { attemptTimeoutMs: 14_000, totalBudgetMs: 30_000 }
      );

      const parsed = parseGeminiJson<{
        questions?: Array<{
          id?: string;
          question?: string;
          options?: string[];
          correctIndex?: number;
          sourceRef?: string;
          explanation?: string;
        }>;
      }>(response.text, 'quiz');

      const questions = (Array.isArray(parsed.questions) ? parsed.questions : [])
        .slice(0, 5)
        .map((q, idx) => {
          const opts = Array.isArray(q.options) ? q.options.slice(0, 4).map(String) : [];
          while (opts.length < 4) opts.push(`Option ${opts.length + 1}`);
          const safeIdx =
            typeof q.correctIndex === 'number' && q.correctIndex >= 0 && q.correctIndex < 4
              ? q.correctIndex
              : 0;
          const sourceRef =
            typeof q.sourceRef === 'string' && q.sourceRef.trim()
              ? q.sourceRef.trim().slice(0, 80)
              : undefined;
          return {
            id: q.id || `q_${idx + 1}`,
            question: String(q.question || `Question ${idx + 1}`),
            options: opts,
            correctIndex: safeIdx,
            ...(sourceRef ? { sourceRef } : {}),
            explanation: String(q.explanation || 'Review the lecture section for details.'),
          };
        });

      const authUser = (req as AuthenticatedRequest).authUser;
      const quizToken = signQuizAnswerKey({
        uid: authUser?.uid || 'guest',
        noteId: (body.noteId || body.title || 'note').slice(0, 128),
        courseCode: (body.courseCode || 'GENERAL').slice(0, 32),
        correctIndices: questions.map((q) => q.correctIndex),
      });

      res.json({ questions, quizToken });
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });

  app.post('/api/submissions', submissionRateLimiter, (req: Request, res: Response) => {
    const authUser = (req as AuthenticatedRequest).authUser;
    if (!authUser) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const body = req.body as {
      attemptId?: string;
      noteId?: string;
      courseCode?: string;
      quizToken?: string;
      answers?: Array<number | null>;
    };

    if (
      typeof body.attemptId !== 'string' ||
      typeof body.noteId !== 'string' ||
      typeof body.quizToken !== 'string' ||
      !Array.isArray(body.answers)
    ) {
      res.status(400).json({
        error: 'attemptId, noteId, quizToken, and answers are required for quiz submission.',
      });
      return;
    }

    try {
      const receipt = gradeAndRecordSubmission({
        uid: authUser.uid,
        isGuest: authUser.isGuest,
        attemptId: body.attemptId,
        noteId: body.noteId,
        courseCode: body.courseCode,
        quizToken: body.quizToken,
        answers: body.answers,
      });
      res.json(receipt);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to grade quiz submission.';
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/feedback', submissionRateLimiter, async (req: Request, res: Response) => {
    const authUser = (req as AuthenticatedRequest).authUser;
    const authHeader = req.headers.authorization;
    const idToken =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : '';

    if (!authUser || authUser.isGuest || !idToken) {
      res.status(401).json({
        error: 'Please sign in to submit feedback to KlasVault.',
        code: 'SIGN_IN_REQUIRED',
      });
      return;
    }

    const body = req.body as {
      category?: string;
      message?: string;
      courseDepartment?: string;
      email?: string;
      userAgent?: string;
      currentRoute?: string;
      feedbackId?: string;
      clientTimestampMs?: number;
    };

    const cleanMessage = typeof body.message === 'string' ? body.message.trim().slice(0, 1000) : '';
    if (!cleanMessage) {
      res.status(400).json({ error: 'Feedback message is required.', code: 'EMPTY_MESSAGE' });
      return;
    }

    try {
      const { feedbackId } = await writeFeedbackToFirestoreRest(idToken, {
        uid: authUser.uid,
        email: authUser.email || (typeof body.email === 'string' ? body.email : undefined),
        category: typeof body.category === 'string' ? body.category : 'General',
        message: cleanMessage,
        courseDepartment:
          typeof body.courseDepartment === 'string' ? body.courseDepartment : undefined,
        userAgent: typeof body.userAgent === 'string' ? body.userAgent.slice(0, 500) : undefined,
        currentRoute:
          typeof body.currentRoute === 'string' ? body.currentRoute.slice(0, 200) : undefined,
        feedbackId:
          typeof body.feedbackId === 'string' ? body.feedbackId.slice(0, 128) : undefined,
        clientTimestampMs:
          typeof body.clientTimestampMs === 'number' ? body.clientTimestampMs : Date.now(),
      });

      res.json({
        ok: true,
        id: feedbackId,
        savedToFirestore: true,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save feedback right now.';
      res.status(502).json({ error: msg, code: 'FIRESTORE_WRITE_FAILED' });
    }
  });

  app.post('/api/quant-lab', async (req: Request, res: Response) => {
    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableFinished) clientClosed = true;
    });
    try {
      const body = req.body as PracticeNoteRequestBody;
      if (!body.contentText?.trim() && !body.base64Data?.trim()) {
        res.status(400).json({ error: 'Lecture note content is required for Quant Lab.' });
        return;
      }

      const ai = getGenAIClient();
      const focusNote = body.focusFormula?.trim()
        ? `Focus the generated practice problem specifically on this formula: "${body.focusFormula.trim()}".`
        : 'Pick the primary quantitative formula from the lecture note for the generated practice problem.';
      const variationNote = body.previousPrompt?.trim()
        ? `Do NOT reuse the same numbers or scenario as this previous problem: "${body.previousPrompt.trim()}". Pick noticeably different realistic numbers.`
        : 'Do NOT reuse the exact numbers from any worked example in the lecture note—invent fresh, clean numbers.';

      const prompt = [
        'Analyze this lecture note for Quantitative Practice (Quant Lab).',
        '1. Extract the formulas, equations, or quantitative rules in the note (if the note is primarily qualitative, set noteHasExplicitFormulas to false and formulate 1-2 realistic applied quantitative formulas relevant to the topic, such as market share/HHI, margin impact, or break-even volume).',
        `2. ${focusNote}`,
        `3. ${variationNote}`,
        '4. Compute intermediate values accurately (keep 4 decimal places internally before rounding) and provide exact numerical givenValues, a numericAnswer (pure number rounded cleanly to 2 decimals if needed, e.g. 12.8 for 12.8%), an expectedAnswer string with unit (e.g. "12.8%"), a subtle formula hint, and a clear 3-to-5 step walkthrough (steps) showing each intermediate calculation and plain-English explanation.',
      ].join('\n');

      const parts = await buildSingleNoteParts(body, prompt);

      const response = await runWithGeminiRetryAndFallback(
        (model, disableThinking, attemptSignal) =>
          ai.models.generateContent({
            model,
            contents: { parts },
            config: {
              abortSignal: attemptSignal,
              thinkingConfig: disableThinking ? undefined : buildThinkingConfig(model, 'low'),
              systemInstruction:
                'You are an expert quantitative tutor building accurate formula references, fresh numerical practice problems, and mathematically verified step-by-step walkthroughs. Write all math expressions in clean plain Unicode notation (e.g., ×, ÷, −, ², √, parentheses) — NEVER use raw LaTeX dollar signs ($...$) or \\frac commands.',
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  noteHasExplicitFormulas: { type: Type.BOOLEAN },
                  formulas: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        name: { type: Type.STRING },
                        expression: { type: Type.STRING },
                        whenToUse: { type: Type.STRING },
                        variables: {
                          type: Type.ARRAY,
                          items: {
                            type: Type.OBJECT,
                            properties: {
                              symbol: { type: Type.STRING },
                              meaning: { type: Type.STRING },
                            },
                            required: ['symbol', 'meaning'],
                          },
                        },
                      },
                      required: ['name', 'expression', 'whenToUse', 'variables'],
                    },
                  },
                  problem: {
                    type: Type.OBJECT,
                    properties: {
                      formulaName: { type: Type.STRING },
                      scenarioTitle: { type: Type.STRING },
                      prompt: { type: Type.STRING },
                      givenValues: {
                        type: Type.ARRAY,
                        items: {
                          type: Type.OBJECT,
                          properties: {
                            label: { type: Type.STRING },
                            value: { type: Type.STRING },
                          },
                          required: ['label', 'value'],
                        },
                      },
                      targetUnit: { type: Type.STRING },
                      expectedAnswer: { type: Type.STRING },
                      numericAnswer: { type: Type.NUMBER },
                      numericExpression: { type: Type.STRING },
                      hint: { type: Type.STRING },
                      steps: {
                        type: Type.ARRAY,
                        items: {
                          type: Type.OBJECT,
                          properties: {
                            stepNumber: { type: Type.INTEGER },
                            title: { type: Type.STRING },
                            calculation: { type: Type.STRING },
                            result: { type: Type.STRING },
                            explanation: { type: Type.STRING },
                          },
                          required: ['stepNumber', 'title', 'calculation', 'result', 'explanation'],
                        },
                      },
                    },
                    required: [
                      'formulaName',
                      'scenarioTitle',
                      'prompt',
                      'givenValues',
                      'targetUnit',
                      'expectedAnswer',
                      'numericAnswer',
                      'numericExpression',
                      'hint',
                      'steps',
                    ],
                  },
                },
                required: ['noteHasExplicitFormulas', 'formulas', 'problem'],
              },
            },
          }),
        undefined,
        REASONING_MODEL_CHAIN,
        () => clientClosed,
        { attemptTimeoutMs: 14_000, totalBudgetMs: 30_000 }
      );

      const parsed = parseGeminiJson<{
        problem?: {
          expectedAnswer?: string;
          numericAnswer?: number;
          numericExpression?: string;
          targetUnit?: string;
        };
      } & Record<string, unknown>>(response.text, 'practice calculation');

      if (parsed.problem?.numericExpression) {
        const verified = evaluateSafeMathFormula(parsed.problem.numericExpression);
        if (verified !== null && Number.isFinite(verified)) {
          const rounded = Number(verified.toFixed(2));
          parsed.problem.numericAnswer = rounded;
          const unit = (parsed.problem.targetUnit || '').trim();
          if (unit === '$') {
            parsed.problem.expectedAnswer = `$${formatVerifiedNumber(rounded, true)}`;
          } else if (unit === '%') {
            parsed.problem.expectedAnswer = `${rounded}%`;
          } else if (unit) {
            parsed.problem.expectedAnswer = `${rounded} ${unit}`;
          } else {
            parsed.problem.expectedAnswer = String(rounded);
          }
        }
      }

      res.json(parsed);
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });

  app.post('/api/solve-math', async (req: Request, res: Response) => {
    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableFinished) clientClosed = true;
    });
    try {
      const body = req.body as {
        expressionText?: string;
        imageBase64?: string;
        mimeType?: string;
      };
      const expressionText = typeof body.expressionText === 'string' ? body.expressionText.trim() : '';
      const imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
      const mimeType = (typeof body.mimeType === 'string' && body.mimeType.trim()) || 'image/png';

      if (!expressionText && !imageBase64) {
        res.status(400).json({ error: 'Please type a math problem or attach an image of an equation.' });
        return;
      }

      const ai = getGenAIClient();
      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
      if (imageBase64) {
        parts.push({
          inlineData: {
            mimeType,
            data: imageBase64,
          },
        });
      }

      const prompt = [
        'Solve this math, finance, statistics, or science calculation carefully and accurately.',
        expressionText ? `Problem input: ${expressionText.slice(0, 6000)}` : 'Read the problem from the attached image.',
        'Compute every intermediate division, power, and discounted term to at least 4 decimal places before summing or rounding the final answer.',
        'Return clean JSON with:',
        '- problemSummary: Crisp 1-sentence restatement of what is being solved.',
        '- conceptUsed: Name of formula, theorem, or rule used.',
        '- finalAnswer: Clear final answer with units if applicable.',
        '- verificationExpression: Pure numeric math expression computing the final answer using ONLY numbers, +, -, *, /, ^, parentheses, sqrt(), log(), ln() (no currency symbols or text, e.g. "(4000/1.1^1 + 5000/1.1^2 + 4500/1.1^3) - 10000"), or "" if the answer is purely symbolic (like "2x + 3").',
        '- answerUnit: Currency prefix like "$" or trailing unit like "%" or "m/s", or "" if unitless.',
        '- steps: 2 to 6 ordered step-by-step calculations (stepNumber, title, expression, explanation).',
        '- verifyTip: Quick 1-sentence sanity check so the student can verify the result.',
      ].join('\n');

      parts.push({ text: prompt });

      const response = await runWithGeminiRetryAndFallback(
        (model, disableThinking, attemptSignal) =>
          ai.models.generateContent({
            model,
            contents: { parts },
            config: {
              abortSignal: attemptSignal,
              thinkingConfig: disableThinking ? undefined : buildThinkingConfig(model, 'medium'),
              systemInstruction:
                'You are an accurate, patient mathematics and quantitative tutor. Double-check every arithmetic and algebraic step before outputting. Write expressions in clean plain Unicode notation (e.g., ×, ÷, −, ², √, parentheses) — NEVER use raw LaTeX dollar signs ($...$) or \\frac commands.',
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  problemSummary: { type: Type.STRING },
                  conceptUsed: { type: Type.STRING },
                  finalAnswer: { type: Type.STRING },
                  verificationExpression: { type: Type.STRING },
                  answerUnit: { type: Type.STRING },
                  steps: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        stepNumber: { type: Type.INTEGER },
                        title: { type: Type.STRING },
                        expression: { type: Type.STRING },
                        explanation: { type: Type.STRING },
                      },
                      required: ['stepNumber', 'title', 'expression', 'explanation'],
                    },
                  },
                  verifyTip: { type: Type.STRING },
                },
                required: ['problemSummary', 'conceptUsed', 'finalAnswer', 'verificationExpression', 'answerUnit', 'steps', 'verifyTip'],
              },
            },
          }),
        undefined,
        REASONING_MODEL_CHAIN,
        () => clientClosed,
        { attemptTimeoutMs: 14_000, totalBudgetMs: 30_000 }
      );

      const parsed = parseGeminiJson<{
        finalAnswer?: string;
        verificationExpression?: string;
        answerUnit?: string;
        steps?: Array<{ stepNumber: number; title: string; expression: string; explanation: string }>;
      } & Record<string, unknown>>(response.text, 'math solution');

      if (typeof parsed.verificationExpression === 'string' && parsed.verificationExpression.trim()) {
        const verified = evaluateSafeMathFormula(parsed.verificationExpression);
        if (verified !== null) {
          const unit = typeof parsed.answerUnit === 'string' ? parsed.answerUnit.trim() : '';
          const isCurrency = unit === '$' || unit === 'USD' || (parsed.finalAnswer || '').includes('$');
          const formattedNum = formatVerifiedNumber(verified, isCurrency);
          if (unit === '$') {
            parsed.finalAnswer = verified < 0 ? `-$${formattedNum.replace(/^-/, '')}` : `$${formattedNum}`;
          } else if (unit === '%') {
            parsed.finalAnswer = `${formattedNum}%`;
          } else if (unit) {
            parsed.finalAnswer = `${formattedNum} ${unit}`;
          } else if (isCurrency) {
            parsed.finalAnswer = verified < 0 ? `-$${formattedNum.replace(/^-/, '')}` : `$${formattedNum}`;
          } else {
            parsed.finalAnswer = formattedNum;
          }

          if (Array.isArray(parsed.steps) && parsed.steps.length > 0) {
            const last = parsed.steps[parsed.steps.length - 1];
            if (typeof last.expression === 'string' && last.expression.includes('=')) {
              const eqParts = last.expression.split('=');
              if (eqParts.length >= 2) {
                eqParts[eqParts.length - 1] = ` ${parsed.finalAnswer}`;
                last.expression = eqParts.join('=');
              }
            }
          }
        }
      }

      res.json(parsed);
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });

  app.post('/api/study-plan', async (req: Request, res: Response) => {
    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableFinished) clientClosed = true;
    });
    try {
      const body = req.body as {
        examDate?: string;
        todayDate?: string;
        courseCode?: string;
        hoursPerDay?: number;
        notes?: Array<{
          id?: string;
          title?: string;
          courseCode?: string;
          mastered?: boolean;
          topics?: string[];
        }>;
      };

      const todayDate =
        typeof body.todayDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.todayDate)
          ? body.todayDate
          : new Date().toISOString().slice(0, 10);
      const examDate =
        typeof body.examDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.examDate)
          ? body.examDate
          : todayDate;
      const rawHours = Number(body.hoursPerDay);
      const hoursPerDay = Math.max(1, Math.min(8, Number.isFinite(rawHours) ? rawHours : 2));
      const notesList = Array.isArray(body.notes) ? body.notes.slice(0, 25) : [];

      const ai = getGenAIClient();
      const noteContext =
        notesList.length > 0
          ? notesList
              .map(
                (n, idx) =>
                  `${idx + 1}. id="${n.id || ''}" | course="${n.courseCode || 'GENERAL'}" | title="${n.title || 'Lecture Note'}" | mastered=${Boolean(n.mastered)} | topics=${Array.isArray(n.topics) ? n.topics.join(', ') : ''}`
              )
              .join('\n')
          : `No notes uploaded yet for ${body.courseCode || 'General'}. Create a general effective study & practice plan.`;

      const prompt = [
        `Build a practical, realistic daily study plan from today (${todayDate}) up to exam/target date (${examDate}).`,
        `Target study budget: ~${hoursPerDay} hours/day.`,
        body.courseCode ? `Focus course: ${body.courseCode}.` : 'Cover all listed courses.',
        'Prioritize unmastered lecture notes (mastered=false) first with reading, Quant Lab calculation practice, and 5-Q Quiz tasks.',
        'Generate 4 to 8 actionable tasks spread across dates between todayDate and examDate (YYYY-MM-DD format).',
        'When a task matches one of the listed notes, include its exact noteId, noteTitle, and courseCode.',
        'Allowed timeSlot values: "morning", "afternoon", "evening", "anytime".',
        'Allowed priority values: "high", "medium", "low".',
        'durationMinutes must be an integer between 15 and 120.',
        '',
        '--- STUDENT LECTURE NOTES ---',
        noteContext,
      ].join('\n');

      const response = await runWithGeminiRetryAndFallback(
        (model, disableThinking, attemptSignal) =>
          ai.models.generateContent({
            model,
            contents: prompt,
            config: {
              abortSignal: attemptSignal,
              thinkingConfig: disableThinking ? undefined : buildThinkingConfig(model, 'low'),
              systemInstruction:
                'You are an encouraging academic coach building focused, realistic daily study schedules.',
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  planSummary: { type: Type.STRING },
                  tasks: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        title: { type: Type.STRING },
                        notes: { type: Type.STRING },
                        courseCode: { type: Type.STRING },
                        noteId: { type: Type.STRING },
                        noteTitle: { type: Type.STRING },
                        scheduledDate: { type: Type.STRING },
                        timeSlot: { type: Type.STRING },
                        durationMinutes: { type: Type.INTEGER },
                        priority: { type: Type.STRING },
                      },
                      required: [
                        'title',
                        'notes',
                        'scheduledDate',
                        'timeSlot',
                        'durationMinutes',
                        'priority',
                      ],
                    },
                  },
                },
                required: ['planSummary', 'tasks'],
              },
            },
          }),
        undefined,
        FAST_LITE_FIRST_CHAIN,
        () => clientClosed,
        { attemptTimeoutMs: 12_000, totalBudgetMs: 26_000 }
      );

      const parsed = parseGeminiJson<{
        planSummary?: string;
        tasks?: Array<Record<string, unknown>>;
      }>(response.text, 'study plan');

      const validSlots = new Set(['morning', 'afternoon', 'evening', 'anytime']);
      const validPriorities = new Set(['high', 'medium', 'low']);

      const tasks = (Array.isArray(parsed.tasks) ? parsed.tasks : []).slice(0, 10).map((t) => {
        const rawDate = typeof t.scheduledDate === 'string' ? t.scheduledDate.trim() : todayDate;
        const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : todayDate;
        const rawSlot = typeof t.timeSlot === 'string' ? t.timeSlot.toLowerCase() : 'anytime';
        const rawPriority = typeof t.priority === 'string' ? t.priority.toLowerCase() : 'medium';
        const rawDuration = Number(t.durationMinutes);
        const safeDuration = Number.isFinite(rawDuration) ? rawDuration : 30;

        return {
          title: String(t.title || 'Study session').slice(0, 140),
          notes: String(t.notes || '').slice(0, 450),
          courseCode:
            typeof t.courseCode === 'string' && t.courseCode.trim()
              ? t.courseCode.trim().toUpperCase().slice(0, 32)
              : undefined,
          noteId:
            typeof t.noteId === 'string' && t.noteId.trim()
              ? t.noteId.trim().slice(0, 128)
              : undefined,
          noteTitle:
            typeof t.noteTitle === 'string' && t.noteTitle.trim()
              ? t.noteTitle.trim().slice(0, 160)
              : undefined,
          scheduledDate: safeDate,
          timeSlot: validSlots.has(rawSlot) ? rawSlot : 'anytime',
          durationMinutes: Math.max(15, Math.min(180, Math.round(safeDuration))),
          priority: validPriorities.has(rawPriority) ? rawPriority : 'medium',
        };
      });

      res.json({
        planSummary: String(parsed.planSummary || 'Focused study schedule ready.'),
        tasks,
      });
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });

  app.post('/api/chat', async (req: Request, res: Response) => {
    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableFinished) {
        clientClosed = true;
      }
    });

    try {
      const body = req.body as ChatRequestBody;
      const rawMessages = Array.isArray(body.messages) ? body.messages : [];
      const messages = rawMessages.filter(
        (m): m is ChatMessageInput =>
          Boolean(m) && typeof m.text === 'string' && m.text.trim().length > 0
      );
      const attachments = Array.isArray(body.attachments) ? body.attachments : [];
      const isExamCram = Boolean(body.examCramMode) || attachments.length > 1;

      if (messages.length === 0) {
        res.status(400).json({ error: 'At least one message is required.' });
        return;
      }

      const ai = getGenAIClient();

      const recentMessages = messages.slice(-24);
      const { parts: attachmentParts, missingIds, cachedAttachmentIds } =
        await resolveChatAttachmentParts(body.sessionId, attachments);

      if (missingIds.length > 0) {
        res.status(409).json({
          code: 'CONTEXT_CACHE_MISS',
          missingIds,
          error: 'Session document context expired; refreshing attached notes.',
        });
        return;
      }

      let attachedOnce = false;

      const contents = recentMessages.map((msg) => {
        const parts: GeminiPart[] = [];
        if (!attachedOnce && msg.role === 'user' && attachmentParts.length > 0) {
          parts.push(...attachmentParts);
          attachedOnce = true;
        }
        parts.push({ text: msg.text.slice(0, 20000) });
        return {
          role: msg.role === 'assistant' ? 'model' : 'user',
          parts,
        };
      });

      req.socket?.setNoDelay?.(true);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const safeWriteEvent = (payload: Record<string, unknown>) => {
        if (clientClosed || res.writableEnded || res.destroyed) return;
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      };

      safeWriteEvent({ status: 'Thinking...' });
      if (cachedAttachmentIds.length > 0) {
        safeWriteEvent({ cachedAttachmentIds });
      }

      const strictNoteMode = Boolean(body.strictNoteMode);
      const instructionParts = strictNoteMode
        ? [
            'You are KlasVault AI — a focused, exam-ready university tutor answering STRICTLY from the attached lecture handout.',
            'Start with a crisp 1-2 sentence direct answer (zero filler), then show worked step-by-step calculations (with variable substitution and units) or exact lecturer-graded definitions directly from the handout.',
            'Cite exact [Page N] or [Slide N] markers wherever present, and flag any exam trap related to the question.',
            'STRICT GROUNDING RULE: Only state facts, formulas, numbers, or rules supported by the attached handout. If the student asks about something NOT covered in the uploaded handout, say clearly what is missing from the handout before offering a brief clarifying note.',
            'Format cleanly for mobile reading with short paragraphs, bold key terms, bullet lists, and plain Unicode math notation (×, ÷, −, ², √, ≥, ≤) — NEVER output raw LaTeX dollar signs ($...$) or \\frac commands.',
          ]
        : [
            'You are KlasVault AI — a sharp, warm, senior university tutor who helps students master tough courses fast.',
            'Start with the direct answer in 1-2 clear sentences (zero filler or pleasantries), then unpack the intuition, a concrete example, and worked step-by-step math when relevant.',
            'Adapt naturally to whatever the student asks: intuitive analogies ("explain like I am new to this"), worked calculations, active-recall practice questions, side-by-side comparisons, or crisp exam cram sheets.',
            'When lecture notes or files are attached, ground every explanation in them, cite exact [Page N] or [Slide N] markers when present, and call out common exam traps professors test.',
            'Format cleanly for mobile reading with short paragraphs, bold key terms, bullet lists, tables, and plain Unicode math notation (×, ÷, −, ², √, ≥, ≤) — NEVER output raw LaTeX dollar signs ($...$) or \\frac commands.',
          ];

      if (isExamCram) {
        instructionParts.push(
          'MULTI-NOTE EXAM CRAM MODE ACTIVE: Synthesize insights across ALL attached lecture notes. Explicitly cite which lecture title/file each concept comes from, identify recurring high-yield exam topics across lectures, and connect formulas or frameworks between notes.'
        );
      }

      const systemInstructionText = instructionParts.join(' ');

      let streamedAny = false;

      await runWithGeminiRetryAndFallback(
        async (model, disableThinking, attemptSignal, clearAttemptTimeout) => {
          const stream = await ai.models.generateContentStream({
            model,
            contents,
            config: {
              abortSignal: attemptSignal,
              thinkingConfig: disableThinking ? undefined : buildThinkingConfig(model, 'low'),
              systemInstruction: systemInstructionText,
            },
          });

          for await (const chunk of stream) {
            if (clientClosed || res.writableEnded) break;
            const delta = chunk.text;
            if (delta) {
              if (!streamedAny) {
                streamedAny = true;
                clearAttemptTimeout();
              }
              safeWriteEvent({ text: delta });
            }
          }
        },
        (statusMessage) => {
          if (!streamedAny) {
            safeWriteEvent({ status: statusMessage });
          }
        },
        FAST_MODEL_CHAIN,
        () => streamedAny || clientClosed,
        { attemptTimeoutMs: 10_000, totalBudgetMs: 32_000 }
      );

      safeWriteEvent({ done: true });
      if (!res.writableEnded) res.end();
    } catch (error) {
      const formatted = formatGeminiError(error);
      if (!res.headersSent) {
        res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
      } else if (!res.writableEnded && !res.destroyed) {
        res.write(`data: ${JSON.stringify({ error: formatted.message, code: formatted.code })}\n\n`);
        res.end();
      }
    }
  });

  app.all('/api/*', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.', code: 'NOT_FOUND' });
  });

  app.use('/api', (err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const errObj = err as { type?: string; status?: number; message?: string };
    if (errObj?.type === 'entity.too.large' || errObj?.status === 413) {
      res.status(413).json({
        error: 'The uploaded files or attachments are too large for a single request. Try smaller files or fewer attachments at once.',
        code: 'PAYLOAD_TOO_LARGE',
      });
      return;
    }
    if (errObj?.type === 'entity.parse.failed' || errObj?.status === 400) {
      res.status(400).json({ error: 'Invalid JSON request payload.', code: 'INVALID_JSON' });
      return;
    }
    res.status(errObj?.status || 500).json({
      error: errObj?.message || 'Unexpected server error.',
      code: 'INTERNAL_SERVER_ERROR',
    });
  });

  return app;
}
