export const PUBLIC_APP_URL = 'https://klasvault.vercel.app';

const PRIVATE_OR_LOCAL_HOST_RE =
  /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|ais-(?:dev|pre|mob)-.*)$/i;
const PRIVATE_PREVIEW_SUFFIX_RE = /(\.ai\.studio|\.a\.run\.app)$/i;

const STRIPPED_AUTH_PARAMS = [
  'token',
  'idToken',
  'access_token',
  'refresh_token',
  'apiKey',
  'oobCode',
  'authuser',
];

export function isPrivateOrLocalHostname(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase();
  if (!clean) return true;
  if (PRIVATE_OR_LOCAL_HOST_RE.test(clean)) return true;
  if (PRIVATE_PREVIEW_SUFFIX_RE.test(clean)) return true;
  return false;
}

export function getCanonicalPublicOrigin(): string {
  if (typeof window === 'undefined') {
    return PUBLIC_APP_URL;
  }
  const hostname = window.location.hostname || '';
  if (isPrivateOrLocalHostname(hostname)) {
    return PUBLIC_APP_URL;
  }
  return window.location.origin;
}

export function getCanonicalAppShareUrl(): string {
  return `${getCanonicalPublicOrigin()}/`;
}

export function sanitizeShareUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl, getCanonicalPublicOrigin());
    const base = isPrivateOrLocalHostname(parsed.hostname)
      ? new URL(PUBLIC_APP_URL)
      : new URL(parsed.origin);

    base.pathname = parsed.pathname || '/';
    parsed.searchParams.forEach((value, key) => {
      if (!STRIPPED_AUTH_PARAMS.includes(key)) {
        base.searchParams.append(key, value);
      }
    });
    base.hash = '';
    return base.toString();
  } catch {
    return getCanonicalAppShareUrl();
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback for restricted webviews
    }
  }

  if (typeof document === 'undefined') {
    return false;
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '0';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export interface ShareLinkOptions {
  title?: string;
  text?: string;
  url?: string;
}

export interface ShareLinkResult {
  status: 'shared' | 'copied' | 'cancelled' | 'failed';
  url: string;
}

export async function handleShareLink(
  options: ShareLinkOptions = {}
): Promise<ShareLinkResult> {
  const url = sanitizeShareUrl(options.url || getCanonicalAppShareUrl());
  const title = options.title || 'KlasVault';
  const text =
    options.text ||
    'Check out KlasVault — AI Study Vault for University Course Notes & Flashcards';

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text, url });
      return { status: 'shared', url };
    } catch (err) {
      const errName =
        err && typeof err === 'object' && 'name' in err
          ? String((err as { name?: unknown }).name || '')
          : '';
      if (errName === 'AbortError') {
        return { status: 'cancelled', url };
      }
      // For non-abort Web Share errors (e.g. desktop iframe/permission denial), fall back to clipboard
    }
  }

  const copied = await copyTextToClipboard(url);
  return { status: copied ? 'copied' : 'failed', url };
}
