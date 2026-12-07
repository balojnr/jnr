import { useEffect, useState } from 'react';
import { Eye, EyeOff, Loader2, Lock, Mail, Sparkles, UserCheck, X } from 'lucide-react';
import {
  firebaseConfigStatus,
  formatFirebaseAuthError,
  sendPasswordReset,
  signInWithEmail,
  signInWithGoogle,
  signUpWithEmail,
} from '../lib/firebase';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onAuthSuccess: (message: string) => void;
  onAuthError?: (message: string) => void;
  onStartDemoSession: () => void;
  demoActive?: boolean;
}

export function AuthModal({
  open,
  onClose,
  onAuthSuccess,
  onStartDemoSession,
  demoActive = false,
}: AuthModalProps) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState<'google' | 'email' | 'reset' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setInfo(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const handleGoogleSignIn = async () => {
    if (submitting) return;
    setError(null);
    setInfo(null);
    setSubmitting('google');
    try {
      const signedInUser = await signInWithGoogle();
      if (!signedInUser) {
        setInfo('Redirecting to Google sign-in...');
        return;
      }
      onAuthSuccess('Signed in successfully');
      onClose();
    } catch (err) {
      const msg = formatFirebaseAuthError(err);
      if (msg) {
        setError(msg);
      }
    } finally {
      setSubmitting(null);
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const cleanEmail = email.trim();
    if (!cleanEmail || !password) {
      setError('Please enter both your email address and password.');
      return;
    }
    if (mode === 'signup' && password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }

    setError(null);
    setInfo(null);
    setSubmitting('email');
    try {
      if (mode === 'login') {
        await signInWithEmail(cleanEmail, password);
        onAuthSuccess('Signed in successfully');
        onClose();
      } else {
        await signUpWithEmail(cleanEmail, password, displayName);
        onAuthSuccess('Account created! Cloud sync is active.');
        onClose();
      }
    } catch (err) {
      const msg = formatFirebaseAuthError(err);
      if (msg) {
        setError(msg);
      }
    } finally {
      setSubmitting(null);
    }
  };

  const handlePasswordReset = async () => {
    if (submitting) return;
    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setError('Enter your email address above first so we can send a reset link.');
      return;
    }
    setError(null);
    setInfo(null);
    setSubmitting('reset');
    try {
      await sendPasswordReset(cleanEmail);
      setInfo(`Password reset link sent to ${cleanEmail}. Check your inbox.`);
    } catch (err) {
      const msg = formatFirebaseAuthError(err);
      if (msg) setError(msg);
    } finally {
      setSubmitting(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2
              id="auth-modal-title"
              className="text-base font-semibold text-slate-900 dark:text-slate-100"
            >
              Sign in to KlasVault
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Your notes, chats, flashcards, and grades stay private to your account.
            </p>
          </div>
          <button
            type="button"
            disabled={Boolean(submitting)}
            onClick={onClose}
            aria-label="Close sign-in modal"
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {!firebaseConfigStatus.isValid && (
            <div
              role="status"
              className="px-3.5 py-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-200 leading-relaxed"
            >
              Cloud sign-in is not configured yet
              {firebaseConfigStatus.missingKeys.length > 0
                ? ` (missing ${firebaseConfigStatus.missingKeys.join(', ')})`
                : ''}
              . You can launch Demo / Guest Mode below to use your local study vault right away.
            </div>
          )}

          {/* Google Sign-In */}
          <button
            type="button"
            disabled={Boolean(submitting) || !firebaseConfigStatus.isValid}
            onClick={() => void handleGoogleSignIn()}
            className="w-full flex items-center justify-center gap-2.5 px-4 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1120] text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800/80 transition-colors cursor-pointer disabled:opacity-50"
          >
            {submitting === 'google' ? (
              <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
            ) : (
              <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                />
              </svg>
            )}
            <span>{submitting === 'google' ? 'Connecting to Google...' : 'Continue with Google'}</span>
          </button>

          <div className="relative flex items-center justify-center">
            <div className="border-t border-slate-200 dark:border-slate-800 w-full" />
            <span className="px-3 text-[11px] font-medium text-slate-400 bg-white dark:bg-slate-900 shrink-0">
              or with email
            </span>
            <div className="border-t border-slate-200 dark:border-slate-800 w-full" />
          </div>

          {/* Login / Sign Up Mode Toggle */}
          <div className="inline-flex p-1 rounded-lg bg-slate-100 dark:bg-slate-800 w-full">
            <button
              type="button"
              disabled={Boolean(submitting)}
              onClick={() => {
                setMode('login');
                setError(null);
                setInfo(null);
              }}
              className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                mode === 'login'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              disabled={Boolean(submitting)}
              onClick={() => {
                setMode('signup');
                setError(null);
                setInfo(null);
              }}
              className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                mode === 'signup'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Create Account
            </button>
          </div>

          <form onSubmit={handleEmailSubmit} className="space-y-3.5">
            {mode === 'signup' && (
              <div>
                <label
                  htmlFor="auth-name-input"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Full Name (optional)
                </label>
                <input
                  id="auth-name-input"
                  type="text"
                  maxLength={120}
                  value={displayName}
                  disabled={Boolean(submitting)}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Your full name"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
                />
              </div>
            )}

            <div>
              <label
                htmlFor="auth-email-input"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Email Address
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="auth-email-input"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  disabled={Boolean(submitting)}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="student@university.edu"
                  className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label
                  htmlFor="auth-password-input"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Password
                </label>
                {mode === 'login' && (
                  <button
                    type="button"
                    disabled={Boolean(submitting)}
                    onClick={() => void handlePasswordReset()}
                    className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    Forgot password?
                  </button>
                )}
              </div>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="auth-password-input"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  required
                  minLength={6}
                  value={password}
                  disabled={Boolean(submitting)}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 6 characters"
                  className="w-full pl-9 pr-9 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((s) => !s)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="px-3.5 py-2.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 leading-relaxed"
              >
                {error}
              </div>
            )}

            {info && (
              <div
                role="status"
                className="px-3.5 py-2.5 rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-xs text-emerald-800 dark:text-emerald-200 leading-relaxed"
              >
                {info}
              </div>
            )}

            <button
              type="submit"
              disabled={Boolean(submitting) || !firebaseConfigStatus.isValid}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold bg-[#2563EB] text-white hover:bg-blue-700 disabled:opacity-50 transition-colors cursor-pointer"
            >
              {submitting === 'email' && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>
                {submitting === 'email'
                  ? mode === 'login'
                    ? 'Signing in...'
                    : 'Creating account...'
                  : mode === 'login'
                  ? 'Sign In with Email'
                  : 'Create Free Account'}
              </span>
            </button>
          </form>

          {/* Demo / Guest Mode (Local Session) */}
          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
            <button
              type="button"
              disabled={Boolean(submitting)}
              onClick={() => {
                onStartDemoSession();
                onClose();
              }}
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              {demoActive ? (
                <>
                  <UserCheck className="w-4 h-4 text-emerald-500" />
                  <span>Start Fresh Demo / Guest Mode (Local Session)</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  <span>Demo / Guest Mode (Local Session)</span>
                </>
              )}
            </button>
            <p className="text-[11px] text-center text-slate-500 dark:text-slate-400">
              Test every upload, quiz, and AI chat immediately in an isolated browser session—no domain whitelist required.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
