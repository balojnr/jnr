import { getApp, getApps, initializeApp, type FirebaseApp, type FirebaseOptions } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  updateProfile,
  type Auth,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from 'firebase/firestore';
import { getStorage, type FirebaseStorage } from 'firebase/storage';
import bundledAppletConfig from '../../firebase-applet-config.json';

interface EnvFirebaseValues {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  databaseId: string;
}

function pickEnv(primary?: string, secondary?: string): string {
  for (const candidate of [primary, secondary]) {
    if (typeof candidate !== 'string') continue;
    const trimmed = candidate.trim();
    if (trimmed && trimmed !== 'undefined' && trimmed !== 'null') {
      return trimmed;
    }
  }
  return '';
}

function resolveFirebaseSetup(): {
  options: FirebaseOptions;
  databaseId?: string;
  source: 'env' | 'applet-config';
  isValid: boolean;
  missingKeys: string[];
} {
  const envCfg: EnvFirebaseValues = {
    apiKey: pickEnv(
      import.meta.env.NEXT_PUBLIC_FIREBASE_API_KEY,
      import.meta.env.VITE_FIREBASE_API_KEY
    ),
    authDomain: pickEnv(
      import.meta.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
      import.meta.env.VITE_FIREBASE_AUTH_DOMAIN
    ),
    projectId: pickEnv(
      import.meta.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
      import.meta.env.VITE_FIREBASE_PROJECT_ID
    ),
    storageBucket: pickEnv(
      import.meta.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
      import.meta.env.VITE_FIREBASE_STORAGE_BUCKET
    ),
    messagingSenderId: pickEnv(
      import.meta.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
      import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID
    ),
    appId: pickEnv(
      import.meta.env.NEXT_PUBLIC_FIREBASE_APP_ID,
      import.meta.env.VITE_FIREBASE_APP_ID
    ),
    databaseId: pickEnv(
      import.meta.env.NEXT_PUBLIC_FIREBASE_DATABASE_ID,
      import.meta.env.VITE_FIREBASE_DATABASE_ID
    ),
  };

  const hasEnvPrimary = Boolean(
    envCfg.apiKey && envCfg.authDomain && envCfg.projectId && envCfg.appId
  );

  const fallbackCfg = bundledAppletConfig as Partial<{
    apiKey: string;
    authDomain: string;
    projectId: string;
    storageBucket: string;
    messagingSenderId: string;
    appId: string;
    firestoreDatabaseId: string;
  }>;

  const effectiveCfg: EnvFirebaseValues = hasEnvPrimary
    ? envCfg
    : {
        apiKey: pickEnv(envCfg.apiKey, fallbackCfg.apiKey),
        authDomain: pickEnv(envCfg.authDomain, fallbackCfg.authDomain),
        projectId: pickEnv(envCfg.projectId, fallbackCfg.projectId),
        storageBucket: pickEnv(envCfg.storageBucket, fallbackCfg.storageBucket),
        messagingSenderId: pickEnv(envCfg.messagingSenderId, fallbackCfg.messagingSenderId),
        appId: pickEnv(envCfg.appId, fallbackCfg.appId),
        databaseId: pickEnv(envCfg.databaseId, fallbackCfg.firestoreDatabaseId),
      };

  const requiredPairs: Array<[string, string]> = [
    ['NEXT_PUBLIC_FIREBASE_API_KEY', effectiveCfg.apiKey],
    ['NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN', effectiveCfg.authDomain],
    ['NEXT_PUBLIC_FIREBASE_PROJECT_ID', effectiveCfg.projectId],
    ['NEXT_PUBLIC_FIREBASE_APP_ID', effectiveCfg.appId],
  ];
  const missingKeys = requiredPairs.filter(([, val]) => !val).map(([key]) => key);

  if (missingKeys.length > 0) {
    console.error(
      `Missing required Firebase environment variables: ${missingKeys.join(', ')}. Set NEXT_PUBLIC_FIREBASE_* (or VITE_FIREBASE_*) in .env.`
    );
  }

  const rawDatabaseId = effectiveCfg.databaseId.trim();
  const isMeasurementId = /^G-[A-Z0-9]+$/i.test(rawDatabaseId);
  if (isMeasurementId) {
    console.warn(
      `[KlasVault Firebase] Ignoring Google Analytics Measurement ID "${rawDatabaseId}" in NEXT_PUBLIC_FIREBASE_DATABASE_ID.`
    );
  }
  const sanitizedDatabaseId =
    rawDatabaseId && !isMeasurementId && rawDatabaseId !== '(default)'
      ? rawDatabaseId
      : '';
  const resolvedDatabaseId =
    sanitizedDatabaseId || (effectiveCfg.projectId === 'klasvault' ? 'default' : undefined);

  return {
    options: {
      apiKey: effectiveCfg.apiKey,
      authDomain: effectiveCfg.authDomain,
      projectId: effectiveCfg.projectId,
      storageBucket:
        effectiveCfg.storageBucket ||
        (effectiveCfg.projectId ? `${effectiveCfg.projectId}.firebasestorage.app` : undefined),
      messagingSenderId: effectiveCfg.messagingSenderId || undefined,
      appId: effectiveCfg.appId,
    },
    databaseId: resolvedDatabaseId,
    source: hasEnvPrimary ? 'env' : 'applet-config',
    isValid: missingKeys.length === 0,
    missingKeys,
  };
}

const resolvedSetup = resolveFirebaseSetup();

function createFirestoreInstance(app: FirebaseApp, databaseId?: string): Firestore {
  try {
    const firestoreSettings = {
      experimentalAutoDetectLongPolling: true,
      localCache: persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
      }),
    };
    return databaseId
      ? initializeFirestore(app, firestoreSettings, databaseId)
      : initializeFirestore(app, firestoreSettings);
  } catch {
    return databaseId ? getFirestore(app, databaseId) : getFirestore(app);
  }
}

let initializedApp: FirebaseApp | null = null;
let initializedDb: Firestore | null = null;
let initializedAuth: Auth | null = null;
let initializedStorage: FirebaseStorage | null = null;
let initError: string | null = null;

if (resolvedSetup.isValid) {
  try {
    initializedApp =
      getApps().length > 0 ? getApp() : initializeApp(resolvedSetup.options);
    initializedDb = createFirestoreInstance(initializedApp, resolvedSetup.databaseId);
    initializedAuth = getAuth(initializedApp);
    initializedStorage = getStorage(initializedApp);
    console.info(
      '[KlasVault Firebase] Active projectId:',
      initializedApp.options.projectId,
      '| databaseId:',
      resolvedSetup.databaseId || '(default)'
    );
  } catch (err) {
    initError = err instanceof Error ? err.message : String(err || 'Firebase initialization failed');
    console.error('[KlasVault Firebase] Safe fallback triggered:', initError);
  }
}

export const firebaseConfigStatus = {
  source: resolvedSetup.source,
  isValid: resolvedSetup.isValid && Boolean(initializedApp && initializedAuth && initializedDb),
  missingKeys: resolvedSetup.missingKeys,
  initError,
  projectId: resolvedSetup.options.projectId || '',
  authDomain: resolvedSetup.options.authDomain || '',
  databaseId: resolvedSetup.databaseId || '(default)',
};

export const firebaseApp = initializedApp;
export const db = initializedDb;
export const auth = initializedAuth;
export const storage = initializedStorage;
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export function requireFirestoreDb(): Firestore {
  if (!db) {
    throw new Error('Cloud Firestore is not configured on this deployment.');
  }
  return db;
}

export function requireFirebaseStorage(): FirebaseStorage {
  if (!storage) {
    throw new Error('Firebase Storage is not configured on this deployment.');
  }
  return storage;
}

export function extractFirebaseErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as { code?: unknown }).code || '');
  }
  return '';
}

export function formatFirebaseAuthError(error: unknown): string | null {
  const code = extractFirebaseErrorCode(error);
  switch (code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return null;
    case 'auth/unauthorized-domain':
      return `This domain (${typeof window !== 'undefined' ? window.location.hostname : 'preview'}) is not yet whitelisted in Firebase Console → Authentication → Settings → Authorized domains. You can still use Demo / Guest Mode right away.`;
    case 'auth/popup-blocked':
      return 'Your browser blocked the Google sign-in pop-up. Allow pop-ups for this site or sign in with email and password below.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Incorrect email or password. If this is your first time on this KlasVault project, switch to "Create Account" above, or click "Forgot password?".';
    case 'auth/account-exists-with-different-credential':
      return 'An account already exists for this email with a different sign-in method. Try Continue with Google or reset your password.';
    case 'auth/email-already-in-use':
      return 'An account with that email already exists. Try signing in instead.';
    case 'auth/weak-password':
      return 'Please choose a stronger password (at least 6 characters).';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is not enabled yet in Firebase Console → Authentication → Sign-in method. Use Google Sign-In or Demo / Guest Mode for now.';
    case 'auth/too-many-requests':
      return 'Too many sign-in attempts. Wait a minute before trying again, or use Demo / Guest Mode.';
    case 'auth/network-request-failed':
      return 'Network error while reaching Firebase Authentication. Check your internet connection and retry.';
    case 'auth/user-disabled':
      return 'This account has been disabled in Firebase Authentication.';
    case 'auth/requires-recent-login':
      return 'Please sign out and sign back in to complete this security action.';
    default: {
      const msg = error instanceof Error ? error.message : String(error || 'Unknown error');
      if (msg.toLowerCase().includes('unauthorized-domain')) {
        return 'This preview domain is not whitelisted in Firebase Authorized Domains yet. Use Demo / Guest Mode or add this domain in Firebase Console.';
      }
      return code ? `${code}: ${msg}` : msg;
    }
  }
}

export function formatExactError(error: unknown): string {
  const code = extractFirebaseErrorCode(error);
  const rawMessage = error instanceof Error ? error.message : String(error || 'Unknown error');
  let cleanMessage = rawMessage;
  if (rawMessage.startsWith('{')) {
    try {
      const parsed = JSON.parse(rawMessage) as { error?: unknown };
      if (typeof parsed.error === 'string' && parsed.error) {
        cleanMessage = parsed.error;
      }
    } catch {
      // Keep rawMessage
    }
  }
  const lower = cleanMessage.toLowerCase();
  if (code === 'permission-denied' || lower.includes('missing or insufficient permissions')) {
    return 'Cloud permission denied. Please check your Firebase Firestore rules or sign in again.';
  }
  if (code === 'unavailable' || lower.includes('the client is offline')) {
    return 'Cloud sync is currently offline. Your changes are still saved on this device.';
  }
  return code && !lower.startsWith(code.toLowerCase()) ? `${code}: ${cleanMessage}` : cleanMessage;
}

function requireFirebaseAuth(): Auth {
  if (!auth) {
    const missing =
      firebaseConfigStatus.missingKeys.length > 0
        ? `Missing keys: ${firebaseConfigStatus.missingKeys.join(', ')}. `
        : '';
    throw new Error(
      `Cloud authentication is not configured on this deployment. ${missing}Use Demo / Guest Mode or add Firebase environment variables.`
    );
  }
  return auth;
}

export async function signInWithGoogle(): Promise<User | null> {
  const activeAuth = requireFirebaseAuth();
  try {
    const result = await signInWithPopup(activeAuth, googleProvider);
    return result.user;
  } catch (err) {
    const code = extractFirebaseErrorCode(err);
    if (
      code === 'auth/popup-blocked' ||
      code === 'auth/operation-not-supported-in-this-environment'
    ) {
      await signInWithRedirect(activeAuth, googleProvider);
      return null;
    }
    throw err;
  }
}

export async function completeGoogleRedirectSignIn(): Promise<User | null> {
  if (!auth) return null;
  try {
    const result = await getRedirectResult(auth);
    return result?.user ?? null;
  } catch {
    return null;
  }
}

export async function getCurrentIdToken(forceRefresh = false): Promise<string | null> {
  const user = auth?.currentUser;
  if (!user) return null;
  try {
    return await user.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

export async function signInWithEmail(email: string, password: string): Promise<User> {
  const result = await signInWithEmailAndPassword(requireFirebaseAuth(), email.trim(), password);
  return result.user;
}

export async function signUpWithEmail(
  email: string,
  password: string,
  displayName?: string
): Promise<User> {
  const result = await createUserWithEmailAndPassword(
    requireFirebaseAuth(),
    email.trim(),
    password
  );
  const cleanName = displayName?.trim();
  if (cleanName) {
    try {
      await updateProfile(result.user, { displayName: cleanName.slice(0, 120) });
    } catch {
      // Non-fatal profile display name update
    }
  }
  return result.user;
}

export async function sendPasswordReset(email: string): Promise<void> {
  await sendPasswordResetEmail(requireFirebaseAuth(), email.trim());
}

export async function signOutCurrentUser(): Promise<void> {
  if (!auth) return;
  await signOut(auth);
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth?.currentUser?.uid,
      email: auth?.currentUser?.email,
      emailVerified: auth?.currentUser?.emailVerified,
      isAnonymous: auth?.currentUser?.isAnonymous,
      tenantId: auth?.currentUser?.tenantId,
      providerInfo:
        auth?.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  const wrapped = new Error(JSON.stringify(errInfo)) as Error & { code?: string };
  const code = extractFirebaseErrorCode(error);
  if (code) wrapped.code = code;
  throw wrapped;
}

let currentFirestoreSetupNotice: string | null = null;
const firestoreNoticeListeners = new Set<(notice: string | null) => void>();

function setFirestoreSetupNotice(notice: string | null) {
  currentFirestoreSetupNotice = notice;
  for (const listener of firestoreNoticeListeners) {
    listener(notice);
  }
}

export function subscribeFirestoreSetupNotice(
  listener: (notice: string | null) => void
): () => void {
  firestoreNoticeListeners.add(listener);
  listener(currentFirestoreSetupNotice);
  return () => {
    firestoreNoticeListeners.delete(listener);
  };
}

export function isFirestoreUnavailableError(error: unknown): boolean {
  const code = extractFirebaseErrorCode(error).toLowerCase();
  const msg = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
  if (code === 'unavailable' || code === 'failed-precondition') return true;
  if (
    msg.includes('the client is offline') ||
    msg.includes('permission denied on the service') ||
    msg.includes('cloud firestore api has not been used') ||
    msg.includes('database') && msg.includes('does not exist')
  ) {
    return true;
  }
  return false;
}

async function diagnoseFirestoreOfflineReason(): Promise<'service_disabled' | 'db_missing' | 'reachable' | 'unknown'> {
  const projectId = resolvedSetup.options.projectId;
  const apiKey = resolvedSetup.options.apiKey;
  if (!projectId || !apiKey) return 'unknown';

  const dbPath = resolvedSetup.databaseId || '(default)';
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/${encodeURIComponent(dbPath)}/documents/test/connection?key=${encodeURIComponent(
    apiKey
  )}`;

  try {
    const res = await fetch(url);
    const body = await res.text();
    if (
      res.status === 403 &&
      (body.includes('Permission denied on the service') || body.includes('ACCESS_DENIED') || body.includes('SERVICE_DISABLED'))
    ) {
      return 'service_disabled';
    }
    if (res.status === 404 || body.includes('does not exist')) {
      return 'db_missing';
    }
    if (res.status === 403 && body.includes('Missing or insufficient permissions')) {
      return 'reachable';
    }
    return res.ok ? 'reachable' : 'unknown';
  } catch {
    return 'unknown';
  }
}

let connectionDiagnosticPromise: Promise<void> | null = null;

export async function diagnoseFirestoreSetupOnce(): Promise<void> {
  if (!db) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return;
  }
  if (connectionDiagnosticPromise) return connectionDiagnosticPromise;
  connectionDiagnosticPromise = (async () => {
    try {
      await getDocFromServer(doc(db, 'test', 'connection'));
      setFirestoreSetupNotice(null);
    } catch (error) {
      if (isFirestoreUnavailableError(error)) {
        const diagnosis = await diagnoseFirestoreOfflineReason();
        const projectId = resolvedSetup.options.projectId || 'your Firebase project';
        if (diagnosis === 'service_disabled' || diagnosis === 'db_missing') {
          const notice = `Cloud Firestore is not enabled yet on Firebase project "${projectId}". Open Firebase Console → Build → Firestore Database → Create database (Native mode) and publish firestore.rules to activate cloud sync.`;
          setFirestoreSetupNotice(notice);
          console.warn(notice);
          return;
        }
        if (diagnosis === 'reachable') {
          setFirestoreSetupNotice(null);
          return;
        }
        if (typeof navigator === 'undefined' || navigator.onLine !== false) {
          console.error('Please check your Firebase configuration.');
        }
      }
    }
  })();
  return connectionDiagnosticPromise;
}
