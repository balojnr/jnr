import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import type { AuthenticatedRequest } from './security.ts';

const FIREBASE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const CLOCK_SKEW_SECONDS = 300;
const MIN_CACHE_TTL_MS = 60_000;
const DEFAULT_CACHE_TTL_MS = 3_600_000;

interface CachedCertStore {
  certs: Record<string, string>;
  fetchedAtMs: number;
  expiresAtMs: number;
}

let cachedCertStore: CachedCertStore | null = null;
let inflightCertFetch: Promise<Record<string, string>> | null = null;

export function resolveServerFirebaseProjectId(): string | undefined {
  const fromEnv =
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
    process.env.VITE_FIREBASE_PROJECT_ID ||
    process.env.FIREBASE_PROJECT_ID ||
    process.env.GOOGLE_CLOUD_PROJECT;
  if (fromEnv && fromEnv.trim()) {
    return fromEnv.trim();
  }

  const candidatePaths = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(process.cwd(), '..', 'firebase-applet-config.json'),
  ];
  if (typeof process.argv[1] === 'string' && process.argv[1]) {
    candidatePaths.push(path.resolve(path.dirname(process.argv[1]), 'firebase-applet-config.json'));
    candidatePaths.push(
      path.resolve(path.dirname(process.argv[1]), '..', 'firebase-applet-config.json')
    );
  }

  for (const configPath of candidatePaths) {
    try {
      const raw = readFileSync(configPath, 'utf8');
      const parsed = JSON.parse(raw) as { projectId?: unknown };
      if (typeof parsed.projectId === 'string' && parsed.projectId.trim()) {
        return parsed.projectId.trim();
      }
    } catch {
      // Try next fallback candidate path
    }
  }
  return undefined;
}

function parseCacheMaxAgeMs(cacheControlHeader: string | null): number {
  if (!cacheControlHeader) return DEFAULT_CACHE_TTL_MS;
  const match = /max-age=(\d+)/i.exec(cacheControlHeader);
  if (!match) return DEFAULT_CACHE_TTL_MS;
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds) || seconds <= 0) return DEFAULT_CACHE_TTL_MS;
  return Math.max(MIN_CACHE_TTL_MS, seconds * 1000);
}

async function fetchGoogleFirebaseCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && cachedCertStore && now < cachedCertStore.expiresAtMs) {
    return cachedCertStore.certs;
  }

  if (inflightCertFetch) {
    return inflightCertFetch;
  }

  inflightCertFetch = (async () => {
    try {
      const response = await fetch(FIREBASE_CERTS_URL, {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) {
        throw new Error(`Failed to fetch Firebase public keys (${response.status}).`);
      }
      const certs = (await response.json()) as Record<string, string>;
      if (!certs || typeof certs !== 'object' || Object.keys(certs).length === 0) {
        throw new Error('Firebase public key response was empty.');
      }
      const ttlMs = parseCacheMaxAgeMs(response.headers.get('cache-control'));
      const fetchedAtMs = Date.now();
      cachedCertStore = {
        certs,
        fetchedAtMs,
        expiresAtMs: fetchedAtMs + ttlMs,
      };
      return certs;
    } finally {
      inflightCertFetch = null;
    }
  })();

  return inflightCertFetch;
}

function decodeBase64UrlJson<T>(segment: string): T {
  const json = Buffer.from(segment, 'base64url').toString('utf8');
  return JSON.parse(json) as T;
}

export interface VerifiedFirebaseToken {
  uid: string;
  email?: string;
  emailVerified: boolean;
}

export async function verifyFirebaseIdToken(
  idToken: string,
  expectedProjectId: string,
  options?: {
    nowSec?: number;
    getCerts?: (forceRefresh: boolean) => Promise<Record<string, string>>;
  }
): Promise<VerifiedFirebaseToken> {
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase ID token.');
  }

  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  if (!encodedHeader || !encodedPayload || !encodedSignature) {
    throw new Error('Malformed Firebase ID token segments.');
  }

  const header = decodeBase64UrlJson<{ alg?: unknown; kid?: unknown }>(encodedHeader);
  if (header.alg !== 'RS256') {
    throw new Error('Unsupported Firebase ID token algorithm.');
  }
  if (typeof header.kid !== 'string' || !header.kid) {
    throw new Error('Firebase ID token missing key ID.');
  }

  const payload = decodeBase64UrlJson<{
    aud?: unknown;
    iss?: unknown;
    sub?: unknown;
    exp?: unknown;
    iat?: unknown;
    auth_time?: unknown;
    email?: unknown;
    email_verified?: unknown;
  }>(encodedPayload);

  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Firebase ID token expired.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + CLOCK_SKEW_SECONDS) {
    throw new Error('Firebase ID token issued-at timestamp is invalid.');
  }
  if (
    payload.auth_time !== undefined &&
    (typeof payload.auth_time !== 'number' || payload.auth_time > nowSec + CLOCK_SKEW_SECONDS)
  ) {
    throw new Error('Firebase ID token auth_time is invalid.');
  }
  if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 128) {
    throw new Error('Firebase ID token subject (uid) is invalid.');
  }
  if (payload.aud !== expectedProjectId) {
    throw new Error('Firebase ID token audience mismatch.');
  }
  if (payload.iss !== `https://securetoken.google.com/${expectedProjectId}`) {
    throw new Error('Firebase ID token issuer mismatch.');
  }

  const getCerts = options?.getCerts ?? fetchGoogleFirebaseCerts;
  let certs = await getCerts(false);
  let pem = certs[header.kid];
  if (!pem) {
    certs = await getCerts(true);
    pem = certs[header.kid];
  }
  if (typeof pem !== 'string' || !pem.trim()) {
    throw new Error('Unable to find matching Firebase signing certificate.');
  }

  const signingInput = Buffer.from(`${encodedHeader}.${encodedPayload}`, 'utf8');
  const signature = Buffer.from(encodedSignature, 'base64url');
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(signingInput);
  verifier.end();

  if (!verifier.verify(pem, signature)) {
    throw new Error('Firebase ID token signature verification failed.');
  }

  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : undefined,
    emailVerified: Boolean(payload.email_verified),
  };
}

export async function verifyApiAuthMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authReq = req as AuthenticatedRequest;
  const authHeader = req.headers.authorization;

  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const idToken = authHeader.slice(7).trim();
    if (!idToken) {
      res.status(401).json({
        error: 'Missing authentication token. Please sign in again.',
        code: 'MISSING_AUTH_TOKEN',
      });
      return;
    }

    const projectId = resolveServerFirebaseProjectId();
    if (!projectId) {
      res.status(500).json({
        error: 'Firebase project ID is not configured on the server.',
        code: 'FIREBASE_PROJECT_NOT_CONFIGURED',
      });
      return;
    }

    try {
      const decoded = await verifyFirebaseIdToken(idToken, projectId);
      authReq.authUser = {
        uid: decoded.uid,
        email: decoded.email,
        emailVerified: decoded.emailVerified,
        isGuest: false,
      };
      next();
      return;
    } catch {
      res.status(401).json({
        error: 'Your sign-in session expired or is invalid. Please sign in again.',
        code: 'INVALID_AUTH_TOKEN',
      });
      return;
    }
  }

  const guestHeader = req.headers['x-klasvault-guest'];
  if (guestHeader === '1') {
    authReq.authUser = {
      uid: 'guest',
      emailVerified: false,
      isGuest: true,
    };
    next();
    return;
  }

  res.status(401).json({
    error: 'Authentication required. Sign in or switch to Demo / Guest Mode.',
    code: 'UNAUTHORIZED',
  });
}
