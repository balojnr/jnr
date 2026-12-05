import { ThinkingLevel } from '@google/genai';

/**
 * Verified canonical Gemini model IDs for @google/genai (zero non-existent or deprecated IDs).
 */
export const FAST_MODEL_CHAIN = [
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
] as const;

export const REASONING_MODEL_CHAIN = [
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
] as const;

export const BACKOFF_BASE_DELAYS_MS = [1200, 2600] as const;

export function computeJitteredBackoffMs(
  retryIndex: number,
  randomFn: () => number = Math.random
): number {
  const base = BACKOFF_BASE_DELAYS_MS[Math.min(retryIndex, BACKOFF_BASE_DELAYS_MS.length - 1)] ?? 2600;
  const jitter = Math.round(Math.max(0, Math.min(1, randomFn())) * 650);
  return base + jitter;
}

export function buildThinkingConfig(
  model: string,
  preferredLevel: 'low' | 'medium'
): { thinkingLevel: ThinkingLevel } | undefined {
  if (model === 'gemini-3.1-flash-lite') {
    return {
      thinkingLevel: preferredLevel === 'medium' ? ThinkingLevel.LOW : ThinkingLevel.MINIMAL,
    };
  }
  return {
    thinkingLevel: preferredLevel === 'medium' ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW,
  };
}
