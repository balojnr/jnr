import { readFileSync } from 'fs';
import path from 'path';
import type { NextFunction, Request, Response } from 'express';
import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import type { AuthenticatedRequest } from './security.ts';

function resolveServerFirebaseProjectId(): string | undefined {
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
    candidatePaths.push(path.resolve(path.dirname(process.argv[1]), '..', 'firebase-applet-config.json'));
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

let cachedAdminApp: App | null = null;

function getFirebaseAdminApp(): App | null {
  if (cachedAdminApp) return cachedAdminApp;
  const projectId = resolveServerFirebaseProjectId();
  if (!projectId) return null;
  if (getApps().length > 0) {
    cachedAdminApp = getApp();
    return cachedAdminApp;
  }
  // Initialize with projectId ONLY for stateless ID token signature verification (no IAM needed).
  cachedAdminApp = initializeApp({ projectId });
  return cachedAdminApp;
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
      res.status(401).json({ error: 'Missing authentication token. Please sign in again.' });
      return;
    }

    const adminApp = getFirebaseAdminApp();
    if (!adminApp) {
      res.status(500).json({ error: 'Firebase project ID is not configured on the server.' });
      return;
    }

    try {
      const decoded = await getAuth(adminApp).verifyIdToken(idToken);
      authReq.authUser = {
        uid: decoded.uid,
        email: typeof decoded.email === 'string' ? decoded.email : undefined,
        emailVerified: Boolean(decoded.email_verified),
        isGuest: false,
      };
      next();
      return;
    } catch {
      res.status(401).json({
        error: 'Your sign-in session expired or is invalid. Please sign in again.',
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
  });
}
