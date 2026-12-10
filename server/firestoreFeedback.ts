import { readFileSync } from 'node:fs';
import path from 'node:path';

export const VALID_FEEDBACK_CATEGORIES = new Set([
  'Bug Report',
  'Feature Request',
  'Study Content',
  'General',
]);

export interface FirestoreFeedbackInput {
  uid: string;
  email?: string;
  category: string;
  message: string;
  courseDepartment?: string;
  userAgent?: string;
  currentRoute?: string;
  feedbackId?: string;
  clientTimestampMs?: number;
}

export interface ServerFirebaseTarget {
  projectId: string;
  databaseId: string;
  apiKey?: string;
}

export function resolveServerFirebaseTarget(
  env: NodeJS.ProcessEnv = process.env
): ServerFirebaseTarget | undefined {
  let fileConfig: {
    projectId?: unknown;
    firestoreDatabaseId?: unknown;
    apiKey?: unknown;
  } = {};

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
      fileConfig = JSON.parse(raw) as typeof fileConfig;
      break;
    } catch {
      // Try next fallback candidate path
    }
  }

  const projectId = (
    env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
    env.VITE_FIREBASE_PROJECT_ID ||
    env.FIREBASE_PROJECT_ID ||
    (typeof fileConfig.projectId === 'string' ? fileConfig.projectId : '')
  ).trim();

  if (!projectId) {
    return undefined;
  }

  const databaseId = (
    env.NEXT_PUBLIC_FIREBASE_DATABASE_ID ||
    env.VITE_FIREBASE_DATABASE_ID ||
    (typeof fileConfig.firestoreDatabaseId === 'string' ? fileConfig.firestoreDatabaseId : '') ||
    '(default)'
  ).trim();

  const apiKey = (
    env.NEXT_PUBLIC_FIREBASE_API_KEY ||
    env.VITE_FIREBASE_API_KEY ||
    (typeof fileConfig.apiKey === 'string' ? fileConfig.apiKey : '')
  ).trim();

  return {
    projectId,
    databaseId,
    apiKey: apiKey || undefined,
  };
}

export function sanitizeFeedbackId(rawId?: string): string {
  const cleaned = (rawId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
  if (cleaned) return cleaned;
  return `fb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function buildFirestoreFeedbackCommitBody(
  target: Pick<ServerFirebaseTarget, 'projectId' | 'databaseId'>,
  input: FirestoreFeedbackInput
): { feedbackId: string; body: Record<string, unknown> } {
  const feedbackId = sanitizeFeedbackId(input.feedbackId);
  const safeUid = sanitizeFeedbackId(input.uid);
  const safeCategory = VALID_FEEDBACK_CATEGORIES.has(input.category)
    ? input.category
    : 'General';
  const cleanMessage = input.message.trim().slice(0, 1000);
  if (!cleanMessage) {
    throw new Error('Feedback message is required.');
  }

  const timestampMs = Math.max(
    0,
    Math.round(
      typeof input.clientTimestampMs === 'number' && Number.isFinite(input.clientTimestampMs)
        ? input.clientTimestampMs
        : Date.now()
    )
  );

  const fields: Record<string, { stringValue: string } | { integerValue: string }> = {
    uid: { stringValue: safeUid },
    category: { stringValue: safeCategory },
    message: { stringValue: cleanMessage },
    userAgent: { stringValue: (input.userAgent || 'unknown').slice(0, 500) },
    currentRoute: { stringValue: (input.currentRoute || '/').slice(0, 200) },
    clientTimestampMs: { integerValue: String(timestampMs) },
  };

  const cleanEmail = input.email?.trim();
  if (cleanEmail) {
    fields.email = { stringValue: cleanEmail.slice(0, 320) };
  }

  const cleanCourse = input.courseDepartment?.trim();
  if (cleanCourse) {
    fields.courseDepartment = { stringValue: cleanCourse.slice(0, 120) };
  }

  const documentName = `projects/${target.projectId}/databases/${target.databaseId}/documents/feedback/${feedbackId}`;

  return {
    feedbackId,
    body: {
      writes: [
        {
          update: {
            name: documentName,
            fields,
          },
          updateTransforms: [
            {
              fieldPath: 'createdAt',
              setToServerValue: 'REQUEST_TIME',
            },
          ],
          currentDocument: {
            exists: false,
          },
        },
      ],
    },
  };
}

export async function writeFeedbackToFirestoreRest(
  idToken: string,
  input: FirestoreFeedbackInput,
  env: NodeJS.ProcessEnv = process.env
): Promise<{ feedbackId: string }> {
  const target = resolveServerFirebaseTarget(env);
  if (!target) {
    throw new Error('Firebase Firestore project is not configured on the server.');
  }

  const { feedbackId, body } = buildFirestoreFeedbackCommitBody(target, input);
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    target.projectId
  )}/databases/${encodeURIComponent(target.databaseId)}/documents:commit`;
  const url = target.apiKey ? `${baseUrl}?key=${encodeURIComponent(target.apiKey)}` : baseUrl;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(
      `Failed to save feedback to Firestore (${response.status}): ${errText.slice(0, 200)}`
    );
  }

  return { feedbackId };
}
