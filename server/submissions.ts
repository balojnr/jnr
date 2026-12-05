import crypto from 'crypto';

const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');
const QUIZ_TOKEN_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const RECEIPT_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const RECEIPT_CACHE_MAX_ENTRIES = 50_000;

export interface QuizTokenPayload {
  uid: string;
  noteId: string;
  courseCode: string;
  correctIndices: number[];
  issuedAtMs: number;
  expAtMs: number;
}

export interface SubmissionQuestionResult {
  questionIndex: number;
  selectedIndex: number | null;
  correctIndex: number;
  isCorrect: boolean;
}

export interface SubmissionReceipt {
  attemptId: string;
  uid: string;
  noteId: string;
  courseCode: string;
  score: number;
  total: number;
  passed: boolean;
  verified: boolean;
  gradedAtMs: number;
  deduplicated: boolean;
  receiptSignature: string;
  results: SubmissionQuestionResult[];
}

export interface GradeSubmissionInput {
  uid: string;
  isGuest: boolean;
  attemptId: string;
  noteId: string;
  courseCode?: string;
  quizToken: string;
  answers: Array<number | null | undefined>;
}

interface CachedReceiptEntry {
  receipt: SubmissionReceipt;
  expiresAtMs: number;
}

export class SubmissionStore {
  private readonly cache = new Map<string, CachedReceiptEntry>();

  private prune(nowMs: number): void {
    for (const [key, entry] of this.cache.entries()) {
      if (entry.expiresAtMs <= nowMs) {
        this.cache.delete(key);
      }
    }
    while (this.cache.size > RECEIPT_CACHE_MAX_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (!oldestKey) break;
      this.cache.delete(oldestKey);
    }
  }

  get(uid: string, attemptId: string, nowMs = Date.now()): SubmissionReceipt | null {
    const key = `${uid}:${attemptId}`;
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs <= nowMs) {
      this.cache.delete(key);
      return null;
    }
    return { ...entry.receipt, deduplicated: true };
  }

  set(uid: string, attemptId: string, receipt: SubmissionReceipt, nowMs = Date.now()): void {
    this.prune(nowMs);
    const key = `${uid}:${attemptId}`;
    this.cache.set(key, {
      receipt,
      expiresAtMs: nowMs + RECEIPT_CACHE_TTL_MS,
    });
  }
}

export const defaultSubmissionStore = new SubmissionStore();

function resolveSecret(customSecret?: string): string {
  if (customSecret && customSecret.trim()) return customSecret.trim();
  const envSecret = process.env.SUBMISSION_SIGNING_SECRET?.trim();
  if (envSecret) return envSecret;
  return EPHEMERAL_FALLBACK_SECRET;
}

function hmacSignBase64Url(data: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(data).digest('base64url');
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function signQuizAnswerKey(
  input: {
    uid: string;
    noteId?: string;
    courseCode?: string;
    correctIndices: number[];
    issuedAtMs?: number;
  },
  customSecret?: string
): string {
  const secret = resolveSecret(customSecret);
  const nowMs = input.issuedAtMs ?? Date.now();
  const payload: QuizTokenPayload = {
    uid: input.uid || 'guest',
    noteId: (input.noteId || 'note').slice(0, 128),
    courseCode: (input.courseCode || 'GENERAL').slice(0, 32),
    correctIndices: input.correctIndices.map((idx) =>
      Number.isInteger(idx) && idx >= 0 && idx < 4 ? idx : 0
    ),
    issuedAtMs: nowMs,
    expAtMs: nowMs + QUIZ_TOKEN_TTL_MS,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = hmacSignBase64Url(encodedPayload, secret);
  return `${encodedPayload}.${signature}`;
}

export function verifyQuizToken(
  token: string,
  expectedUid: string,
  nowMs = Date.now(),
  customSecret?: string
): QuizTokenPayload {
  if (typeof token !== 'string' || !token.includes('.')) {
    throw new Error('Invalid quiz token format.');
  }
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error('Malformed quiz token.');
  }
  const [encodedPayload, providedSig] = parts;
  const secret = resolveSecret(customSecret);
  const expectedSig = hmacSignBase64Url(encodedPayload, secret);

  if (!timingSafeEqualStr(providedSig, expectedSig)) {
    throw new Error('Quiz token signature verification failed.');
  }

  let parsed: QuizTokenPayload;
  try {
    parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as QuizTokenPayload;
  } catch {
    throw new Error('Quiz token payload could not be decoded.');
  }

  if (parsed.uid !== expectedUid) {
    throw new Error('Quiz token does not belong to the active user.');
  }
  if (typeof parsed.expAtMs !== 'number' || nowMs > parsed.expAtMs) {
    throw new Error('Quiz session expired. Please generate a fresh quiz.');
  }
  if (!Array.isArray(parsed.correctIndices) || parsed.correctIndices.length === 0) {
    throw new Error('Quiz answer key is empty.');
  }

  return parsed;
}

export function gradeAndRecordSubmission(
  input: GradeSubmissionInput,
  options?: {
    store?: SubmissionStore;
    secret?: string;
    nowMs?: number;
  }
): SubmissionReceipt {
  const nowMs = options?.nowMs ?? Date.now();
  const store = options?.store ?? defaultSubmissionStore;
  const secret = resolveSecret(options?.secret);

  const attemptId = typeof input.attemptId === 'string' ? input.attemptId.trim() : '';
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(attemptId)) {
    throw new Error('Invalid attemptId format.');
  }

  const existing = store.get(input.uid, attemptId, nowMs);
  if (existing) {
    return existing;
  }

  const tokenPayload = verifyQuizToken(input.quizToken, input.uid, nowMs, secret);
  const noteId = (input.noteId || tokenPayload.noteId || 'note').trim().slice(0, 128);
  if (tokenPayload.noteId && input.noteId && tokenPayload.noteId !== input.noteId.trim()) {
    throw new Error('Quiz token does not match this lecture note.');
  }

  const rawAnswers = Array.isArray(input.answers) ? input.answers : [];
  const total = tokenPayload.correctIndices.length;
  let score = 0;

  const results: SubmissionQuestionResult[] = tokenPayload.correctIndices.map((correctIdx, qIdx) => {
    const rawChoice = rawAnswers[qIdx];
    const selectedIndex =
      typeof rawChoice === 'number' && Number.isInteger(rawChoice) && rawChoice >= 0 && rawChoice < 4
        ? rawChoice
        : null;
    const isCorrect = selectedIndex !== null && selectedIndex === correctIdx;
    if (isCorrect) score++;
    return {
      questionIndex: qIdx,
      selectedIndex,
      correctIndex: correctIdx,
      isCorrect,
    };
  });

  const passed = total > 0 && score / total >= 0.6;
  const courseCode = (input.courseCode || tokenPayload.courseCode || 'GENERAL')
    .trim()
    .slice(0, 32)
    .toUpperCase();
  const verified = !input.isGuest;
  const canonicalSummary = `${attemptId}:${input.uid}:${noteId}:${courseCode}:${score}:${total}:${passed}:${nowMs}`;
  const receiptSignature = hmacSignBase64Url(canonicalSummary, secret);

  const receipt: SubmissionReceipt = {
    attemptId,
    uid: input.uid,
    noteId,
    courseCode,
    score,
    total,
    passed,
    verified,
    gradedAtMs: nowMs,
    deduplicated: false,
    receiptSignature,
    results,
  };

  store.set(input.uid, attemptId, receipt, nowMs);
  return receipt;
}
