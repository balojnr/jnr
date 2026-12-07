import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';

export interface AuthenticatedRequest extends Request {
  authUser?: {
    uid: string;
    email?: string;
    emailVerified: boolean;
    isGuest: boolean;
  };
}

export function getAllowedOrigins(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const origins = new Set<string>([
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'https://localhost:3000',
    'https://klasvault.vercel.app',
    'https://klasvault.ai.studio',
  ]);
  const candidates = [
    env.APP_URL,
    env.ALLOWED_ORIGINS,
    env.VITE_APP_URL,
    env.VERCEL_URL ? `https://${env.VERCEL_URL}` : undefined,
    env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}`
      : undefined,
  ];
  for (const raw of candidates) {
    if (!raw) continue;
    for (const part of raw.split(',')) {
      const trimmed = part.trim().replace(/\/+$/, '');
      if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
        origins.add(trimmed);
      }
    }
  }
  return origins;
}

export function isOriginAllowed(
  origin: string | undefined,
  reqHostHeader: string | undefined,
  allowedOrigins: Set<string>
): boolean {
  if (!origin) return true; // Same-origin navigation / non-CORS server call
  const cleanOrigin = origin.trim().replace(/\/+$/, '');
  if (allowedOrigins.has(cleanOrigin)) return true;
  if (reqHostHeader) {
    const firstHost = reqHostHeader.split(',')[0]?.trim().toLowerCase();
    try {
      const parsed = new URL(cleanOrigin);
      if (parsed.host.toLowerCase() === firstHost) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

export function createCorsMiddleware(allowedOrigins = getAllowedOrigins()) {
  return (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    const reqHost =
      (typeof req.headers['x-forwarded-host'] === 'string' && req.headers['x-forwarded-host']) ||
      req.headers.host;

    if (origin) {
      if (!isOriginAllowed(origin, reqHost, allowedOrigins)) {
        res.status(403).json({ error: 'Origin not permitted.' });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-KlasVault-Guest'
      );
      res.setHeader('Access-Control-Max-Age', '600');
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };
}

export function createSecurityHeadersMiddleware() {
  return helmet({
    // Keep AI Studio preview iframe, Google Search Console live test, and Firebase Google Sign-In popup functional
    frameguard: false,
    contentSecurityPolicy: false,
    crossOriginOpenerPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  });
}

function getRateLimitKey(req: Request): string {
  const authReq = req as AuthenticatedRequest;
  if (authReq.authUser?.uid && !authReq.authUser.isGuest) {
    return `uid:${authReq.authUser.uid}`;
  }
  const ip = req.ip || req.socket?.remoteAddress || '0.0.0.0';
  return `ip:${ipKeyGenerator(ip)}`;
}

export function createAiRateLimiter() {
  return rateLimit({
    windowMs: 60 * 1000,
    limit: (req: Request) => {
      const authReq = req as AuthenticatedRequest;
      return authReq.authUser && !authReq.authUser.isGuest ? 25 : 10;
    },
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: getRateLimitKey,
    handler: (_req: Request, res: Response) => {
      res.status(429).json({
        error: 'Too many AI requests right now. Please wait a few seconds and try again.',
      });
    },
  });
}

export function createSubmissionRateLimiter() {
  return rateLimit({
    windowMs: 60 * 1000,
    limit: 120,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: getRateLimitKey,
    handler: (_req: Request, res: Response) => {
      res.status(429).json({
        error: 'Submission rate limit reached. Your answers are saved safely on your device and will retry automatically.',
      });
    },
  });
}
