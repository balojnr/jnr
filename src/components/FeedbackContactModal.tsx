import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Inbox,
  Loader2,
  Mail,
  MessageCircle,
  MessageSquarePlus,
  RefreshCw,
  Send,
  Share2,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { formatExactError } from '../lib/firebase';
import { getCanonicalAppShareUrl, handleShareLink } from '../lib/shareUrl';
import {
  deleteAdminFeedback,
  listAdminFeedback,
  listAdminUsers,
  submitCloudFeedback,
  submitFeedbackViaApi,
  type AdminUserSummary,
  type FeedbackCategory,
  type FeedbackInboxItem,
} from '../lib/vaultService';

interface FeedbackContactModalProps {
  open: boolean;
  initialTab?: 'feedback' | 'contact';
  isCloudConnected: boolean;
  userUid?: string | null;
  userEmail?: string | null;
  activeWorkspaceTab: string;
  onClose: () => void;
  onOpenAuth: () => void;
  onSuccessToast: (message: string) => void;
}

const FEEDBACK_CATEGORIES: FeedbackCategory[] = [
  'Bug Report',
  'Feature Request',
  'Study Content',
  'General',
];

const WHATSAPP_URL =
  'https://wa.me/2349012852504?text=Hi%20Bisola%2C%20I%20am%20reaching%20out%20from%20KlasVault%20regarding...';
const DIRECT_EMAIL_ADDRESS = 'bisola.balogun20@gmail.com';
const DIRECT_MAILTO_URL =
  'mailto:bisola.balogun20@gmail.com?subject=KlasVault%20Feedback%20%2F%20Support';
const TIKTOK_URL = 'https://www.tiktok.com/@cravingshot';
const CREATOR_PHONE = '09012852504';
const MAX_MESSAGE_CHARS = 1000;

export function FeedbackContactModal({
  open,
  initialTab = 'feedback',
  isCloudConnected,
  userUid,
  userEmail,
  activeWorkspaceTab,
  onClose,
  onOpenAuth,
  onSuccessToast,
}: FeedbackContactModalProps) {
  const isAdminUser =
    isCloudConnected && userEmail?.trim().toLowerCase() === DIRECT_EMAIL_ADDRESS;

  const [tab, setTab] = useState<'feedback' | 'contact' | 'inbox' | 'users'>(initialTab);
  const [category, setCategory] = useState<FeedbackCategory>('Bug Report');
  const [courseDepartment, setCourseDepartment] = useState('');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedPhone, setCopiedPhone] = useState(false);
  const [sharingApp, setSharingApp] = useState(false);
  const [copiedAppLink, setCopiedAppLink] = useState(false);
  const [inboxItems, setInboxItems] = useState<FeedbackInboxItem[]>([]);
  const [loadingInbox, setLoadingInbox] = useState(false);
  const [deletingFeedbackId, setDeletingFeedbackId] = useState<string | null>(null);
  const [adminUsers, setAdminUsers] = useState<AdminUserSummary[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setError(null);
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!open || tab !== 'inbox' || !isAdminUser) return;
    let active = true;
    setLoadingInbox(true);
    setError(null);
    void listAdminFeedback()
      .then((items) => {
        if (active) setInboxItems(items);
      })
      .catch((err) => {
        if (active) {
          setError(formatExactError(err) || 'Unable to load feedback inbox.');
        }
      })
      .finally(() => {
        if (active) setLoadingInbox(false);
      });
    return () => {
      active = false;
    };
  }, [open, tab, isAdminUser]);

  useEffect(() => {
    if (!open || tab !== 'users' || !isAdminUser) return;
    let active = true;
    setLoadingUsers(true);
    setError(null);
    void listAdminUsers()
      .then((items) => {
        if (active) setAdminUsers(items);
      })
      .catch((err) => {
        if (active) {
          setError(formatExactError(err) || 'Unable to load user metrics.');
        }
      })
      .finally(() => {
        if (active) setLoadingUsers(false);
      });
    return () => {
      active = false;
    };
  }, [open, tab, isAdminUser]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const trimmedMessage = message.trim();
  const canSubmit =
    isCloudConnected && Boolean(userUid) && trimmedMessage.length > 0 && !submitting;

  const handleSubmitFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isCloudConnected || !userUid) {
      setError(
        'Please sign in to submit feedback to KlasVault, or use Contact Creator to message directly.'
      );
      return;
    }
    if (!trimmedMessage) {
      setError('Please describe your bug report, request, or feedback.');
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const currentRoute =
        typeof window !== 'undefined'
          ? `${window.location.pathname}${window.location.search}#${activeWorkspaceTab}`
          : `/${activeWorkspaceTab}`;
      const userAgent =
        typeof navigator !== 'undefined' && navigator.userAgent ? navigator.userAgent : 'unknown';

      try {
        await submitFeedbackViaApi({
          category,
          message: trimmedMessage,
          courseDepartment: courseDepartment.trim() || undefined,
          email: userEmail,
          userAgent,
          currentRoute,
          clientTimestampMs: Date.now(),
        });
      } catch {
        await submitCloudFeedback({
          uid: userUid,
          email: userEmail,
          category,
          message: trimmedMessage,
          courseDepartment,
          userAgent,
          currentRoute,
        });
      }

      setMessage('');
      setCourseDepartment('');
      setCategory('Bug Report');
      onClose();
      onSuccessToast('Thanks! Your feedback was sent to the KlasVault team.');
    } catch (err) {
      setError(formatExactError(err) || 'Unable to send feedback right now. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyPhone = async () => {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(CREATOR_PHONE);
      } else {
        const el = document.createElement('textarea');
        el.value = CREATOR_PHONE;
        el.setAttribute('readonly', '');
        el.style.position = 'fixed';
        el.style.opacity = '0';
        document.body.appendChild(el);
        el.select();
        document.execCommand('copy');
        document.body.removeChild(el);
      }
      setCopiedPhone(true);
      window.setTimeout(() => setCopiedPhone(false), 2000);
    } catch {
      onSuccessToast(`WhatsApp number: ${CREATOR_PHONE}`);
    }
  };

  const handleShareApp = async () => {
    if (sharingApp) return;
    setSharingApp(true);
    try {
      const res = await handleShareLink({
        title: 'KlasVault',
        text: 'Check out KlasVault — AI Study Vault for University Course Notes & Flashcards',
        url: getCanonicalAppShareUrl(),
      });
      if (res.status === 'cancelled' || res.status === 'failed') return;
      setCopiedAppLink(true);
      window.setTimeout(() => setCopiedAppLink(false), 2500);
      onSuccessToast(
        res.status === 'copied'
          ? 'Link copied to clipboard!'
          : 'Shared KlasVault link!'
      );
    } finally {
      setSharingApp(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="feedback-contact-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl border border-slate-200 dark:border-[#1E293B] bg-white dark:bg-[#111827] shadow-2xl overflow-hidden flex flex-col max-h-[90dvh]"
      >
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-[#1E293B] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#2563EB]/15 border border-[#2563EB]/30 flex items-center justify-center shrink-0">
              <MessageSquarePlus className="w-4 h-4 text-[#2563EB] dark:text-blue-400" />
            </div>
            <div className="min-w-0">
              <h2
                id="feedback-contact-title"
                className="text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-100 font-[family-name:var(--font-display)] truncate"
              >
                Feedback &amp; Contact
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                Report a bug, suggest features, or message directly
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close feedback modal"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0 disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tab Switcher */}
        <div className="px-4 sm:px-5 pt-3 shrink-0">
          <div
            role="tablist"
            aria-label="Feedback and contact options"
            className={`grid gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#0B1120] border border-slate-200 dark:border-[#1E293B] ${
              isAdminUser ? 'grid-cols-4' : 'grid-cols-2'
            }`}
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'feedback'}
              onClick={() => {
                setTab('feedback');
                setError(null);
              }}
              className={`py-2 px-2 sm:px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                tab === 'feedback'
                  ? 'bg-[#2563EB] text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Feedback
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'contact'}
              onClick={() => {
                setTab('contact');
                setError(null);
              }}
              className={`py-2 px-2 sm:px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                tab === 'contact'
                  ? 'bg-[#2563EB] text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Creator
            </button>
            {isAdminUser && (
              <>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'inbox'}
                  onClick={() => {
                    setTab('inbox');
                    setError(null);
                  }}
                  className={`py-2 px-2 sm:px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap inline-flex items-center justify-center gap-1 ${
                    tab === 'inbox'
                      ? 'bg-[#2563EB] text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  <Inbox className="w-3.5 h-3.5 shrink-0" />
                  <span>Inbox</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'users'}
                  onClick={() => {
                    setTab('users');
                    setError(null);
                  }}
                  className={`py-2 px-2 sm:px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap inline-flex items-center justify-center gap-1 ${
                    tab === 'users'
                      ? 'bg-[#2563EB] text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  <Users className="w-3.5 h-3.5 shrink-0" />
                  <span>Users</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 overflow-y-auto min-w-0">
          {tab === 'feedback' ? (
            <form onSubmit={(e) => void handleSubmitFeedback(e)} className="space-y-4">
              {/* Category Selection */}
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Category
                </span>
                <div className="grid grid-cols-2 gap-2">
                  {FEEDBACK_CATEGORIES.map((item) => {
                    const active = category === item;
                    return (
                      <button
                        key={item}
                        type="button"
                        disabled={submitting}
                        onClick={() => setCategory(item)}
                        className={`px-3 py-2 rounded-lg text-xs font-medium border text-left transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#2563EB]/15 border-[#2563EB] text-[#2563EB] dark:text-blue-300'
                            : 'bg-slate-50 dark:bg-[#0B1120] border-slate-200 dark:border-[#1E293B] text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
                        }`}
                      >
                        {item}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Optional Course / Department */}
              <div className="space-y-1.5">
                <label
                  htmlFor="feedback-course-dept"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Course / Department <span className="text-slate-400 font-normal">(optional)</span>
                </label>
                <input
                  id="feedback-course-dept"
                  type="text"
                  maxLength={120}
                  disabled={submitting}
                  value={courseDepartment}
                  onChange={(e) => setCourseDepartment(e.target.value)}
                  placeholder="e.g., FIN 301, CSC 201, Accounting"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#1E293B] bg-white dark:bg-[#0B1120] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#2563EB]/30 focus:border-[#2563EB]"
                />
              </div>

              {/* Message Textarea */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="feedback-message-input"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Message
                  </label>
                  <span className="text-[11px] font-mono tabular-nums text-slate-400">
                    {message.length}/{MAX_MESSAGE_CHARS}
                  </span>
                </div>
                <textarea
                  id="feedback-message-input"
                  rows={4}
                  required
                  maxLength={MAX_MESSAGE_CHARS}
                  disabled={submitting}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="Tell us what happened, which screen you were on, or what feature would help your study flow..."
                  className="w-full px-3 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-[#1E293B] bg-white dark:bg-[#0B1120] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#2563EB]/30 focus:border-[#2563EB] resize-none"
                />
              </div>

              {!isCloudConnected && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <span>
                    Sign in to submit feedback to KlasVault, or message directly in the Contact Creator tab.
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenAuth();
                    }}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#2563EB] text-white hover:bg-blue-700 cursor-pointer whitespace-nowrap shrink-0 self-start sm:self-auto"
                  >
                    Sign In
                  </button>
                </div>
              )}

              {error && (
                <p
                  role="alert"
                  className="text-xs text-red-600 dark:text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2"
                >
                  {error}
                </p>
              )}

              <div className="flex items-center justify-between gap-3 pt-1">
                <span className="text-[11px] text-slate-400 truncate">
                  Includes browser &amp; tab context
                </span>
                <button
                  type="submit"
                  disabled={!canSubmit}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-[#2563EB] text-white hover:bg-blue-700 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer transition-colors shrink-0"
                >
                  {submitting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <Send className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>{submitting ? 'Sending...' : 'Send Feedback'}</span>
                </button>
              </div>
            </form>
          ) : tab === 'contact' ? (
            <div className="space-y-4">
              {/* Developer Card */}
              <div className="rounded-xl border border-slate-200 dark:border-[#1E293B] bg-slate-50 dark:bg-[#0B1120] p-4 space-y-4">
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-xl bg-[#2563EB] text-white font-bold text-sm flex items-center justify-center shrink-0 font-[family-name:var(--font-display)]">
                    BB
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                      Bisola Balogun
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Creator of KlasVault
                    </p>
                  </div>
                </div>

                {/* Direct WhatsApp Chat */}
                <a
                  href={WHATSAPP_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full inline-flex items-center justify-between gap-3 px-4 py-2.5 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white text-xs font-semibold transition-colors"
                >
                  <span className="inline-flex items-center gap-2">
                    <MessageCircle className="w-4 h-4 shrink-0" />
                    <span>Chat Directly on WhatsApp</span>
                  </span>
                  <ExternalLink className="w-3.5 h-3.5 opacity-85 shrink-0" />
                </a>

                {/* Direct Email */}
                <a
                  href={DIRECT_MAILTO_URL}
                  className="w-full inline-flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-[#1E293B] bg-white dark:bg-[#111827] hover:border-[#2563EB]/50 text-xs font-semibold text-slate-900 dark:text-slate-100 transition-colors"
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <Mail className="w-4 h-4 text-[#2563EB] dark:text-blue-400 shrink-0" />
                    <span className="truncate">Email {DIRECT_EMAIL_ADDRESS}</span>
                  </span>
                  <ExternalLink className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                </a>

                {/* Copy Phone / WhatsApp Number */}
                <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-[#1E293B] bg-white dark:bg-[#111827]">
                  <div className="min-w-0">
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Phone / WhatsApp Number
                    </p>
                    <p className="text-sm font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                      {CREATOR_PHONE}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyPhone()}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer shrink-0 ${
                      copiedPhone
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : 'border-slate-200 dark:border-[#1E293B] bg-slate-50 dark:bg-[#0B1120] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {copiedPhone ? (
                      <>
                        <Check className="w-3.5 h-3.5 shrink-0" />
                        <span>Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5 shrink-0" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                </div>

                {/* TikTok Link */}
                <a
                  href={TIKTOK_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-[#1E293B] bg-white dark:bg-[#111827] hover:border-[#2563EB]/50 transition-colors"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      TikTok · @cravingshot
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      Product updates &amp; campus tips
                    </p>
                  </div>
                  <ExternalLink className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                </a>

                {/* Share KlasVault Link */}
                <button
                  type="button"
                  disabled={sharingApp}
                  onClick={() => void handleShareApp()}
                  className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-[#1E293B] bg-white dark:bg-[#111827] hover:border-[#2563EB]/50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer text-left"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {copiedAppLink ? 'Link copied to clipboard!' : 'Share KlasVault with Classmates'}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      Copy public KlasVault link or open mobile share sheet
                    </p>
                  </div>
                  {sharingApp ? (
                    <Loader2 className="w-4 h-4 animate-spin text-[#2563EB] shrink-0" />
                  ) : copiedAppLink ? (
                    <Check className="w-4 h-4 text-emerald-500 shrink-0" />
                  ) : (
                    <Share2 className="w-4 h-4 text-[#2563EB] dark:text-blue-400 shrink-0" />
                  )}
                </button>
              </div>
            </div>
          ) : tab === 'inbox' ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Recent student feedback ({inboxItems.length})
                </span>
                <button
                  type="button"
                  disabled={loadingInbox}
                  onClick={() => {
                    setLoadingInbox(true);
                    setError(null);
                    void listAdminFeedback()
                      .then((items) => setInboxItems(items))
                      .catch((err) =>
                        setError(formatExactError(err) || 'Unable to refresh inbox.')
                      )
                      .finally(() => setLoadingInbox(false));
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border border-slate-200 dark:border-[#1E293B] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-45"
                >
                  <RefreshCw className={`w-3 h-3 ${loadingInbox ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>

              {error && (
                <p
                  role="alert"
                  className="text-xs text-red-600 dark:text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2"
                >
                  {error}
                </p>
              )}

              {loadingInbox ? (
                <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" />
                  <span>Loading feedback...</span>
                </div>
              ) : inboxItems.length === 0 ? (
                <div className="rounded-xl border border-slate-200 dark:border-[#1E293B] bg-slate-50 dark:bg-[#0B1120] p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  No feedback messages saved yet.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {inboxItems.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-xl border border-slate-200 dark:border-[#1E293B] bg-slate-50 dark:bg-[#0B1120] p-3.5 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span className="px-2 py-0.5 rounded text-[10px] font-semibold uppercase bg-[#2563EB]/15 text-[#2563EB] dark:text-blue-300">
                            {item.category}
                          </span>
                          {item.courseDepartment && (
                            <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                              {item.courseDepartment}
                            </span>
                          )}
                          {item.clientTimestampMs && (
                            <span className="text-[11px] text-slate-400">
                              {new Date(item.clientTimestampMs).toLocaleDateString()}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={deletingFeedbackId === item.id}
                          onClick={() => {
                            setDeletingFeedbackId(item.id);
                            void deleteAdminFeedback(item.id)
                              .then(() => {
                                setInboxItems((prev) => prev.filter((x) => x.id !== item.id));
                                onSuccessToast('Feedback item removed.');
                              })
                              .catch((err) =>
                                setError(formatExactError(err) || 'Unable to delete item.')
                              )
                              .finally(() => setDeletingFeedbackId(null));
                          }}
                          aria-label="Delete feedback item"
                          className="p-1 rounded text-slate-400 hover:text-red-500 hover:bg-red-500/10 cursor-pointer shrink-0 disabled:opacity-45"
                        >
                          {deletingFeedbackId === item.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                      <p className="text-xs text-slate-800 dark:text-slate-100 whitespace-pre-wrap leading-relaxed">
                        {item.message}
                      </p>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap gap-x-3 gap-y-1">
                        <span>From: {item.email || item.uid || 'Unknown'}</span>
                        {item.currentRoute && <span>Route: {item.currentRoute}</span>}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            (() => {
              const now = Date.now();
              const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
              const twentyFourHoursMs = 24 * 60 * 60 * 1000;
              const active7d = adminUsers.filter(
                (u) => (u.lastActiveAtMs ?? u.createdAtMs ?? 0) >= now - sevenDaysMs
              ).length;
              const active24h = adminUsers.filter(
                (u) => (u.lastActiveAtMs ?? u.createdAtMs ?? 0) >= now - twentyFourHoursMs
              ).length;
              const totalUploads = adminUsers.reduce((acc, u) => acc + u.totalUploads, 0);
              const totalQuizzes = adminUsers.reduce((acc, u) => acc + u.quizzesCompleted, 0);

              const formatActivity = (ms?: number) => {
                if (!ms) return 'No timestamp';
                const diffHours = Math.floor((now - ms) / (60 * 60 * 1000));
                if (diffHours < 1) return 'Just now';
                if (diffHours < 24) return `${diffHours}h ago`;
                const diffDays = Math.floor(diffHours / 24);
                if (diffDays === 1) return '1d ago';
                if (diffDays < 7) return `${diffDays}d ago`;
                return new Date(ms).toLocaleDateString();
              };

              return (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      Signed-up accounts &amp; pitch traction
                    </span>
                    <button
                      type="button"
                      disabled={loadingUsers}
                      onClick={() => {
                        setLoadingUsers(true);
                        setError(null);
                        void listAdminUsers()
                          .then((items) => setAdminUsers(items))
                          .catch((err) =>
                            setError(formatExactError(err) || 'Unable to refresh users.')
                          )
                          .finally(() => setLoadingUsers(false));
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border border-slate-200 dark:border-[#1E293B] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-45"
                    >
                      <RefreshCw className={`w-3 h-3 ${loadingUsers ? 'animate-spin' : ''}`} />
                      <span>Refresh</span>
                    </button>
                  </div>

                  {error && (
                    <p
                      role="alert"
                      className="text-xs text-red-600 dark:text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2"
                    >
                      {error}
                    </p>
                  )}

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    <div className="rounded-xl border border-slate-200 dark:border-[#1E293B] bg-slate-50 dark:bg-[#0B1120] p-2.5">
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">Total Users</p>
                      <p className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        {adminUsers.length}
                      </p>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-[#1E293B] bg-slate-50 dark:bg-[#0B1120] p-2.5">
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">Active (7d)</p>
                      <p className="text-lg font-bold font-mono tabular-nums text-[#2563EB] dark:text-blue-400">
                        {active7d}
                      </p>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-[#1E293B] bg-slate-50 dark:bg-[#0B1120] p-2.5">
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">Active (24h)</p>
                      <p className="text-lg font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                        {active24h}
                      </p>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-[#1E293B] bg-slate-50 dark:bg-[#0B1120] p-2.5">
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">Handouts Saved</p>
                      <p className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        {totalUploads}
                      </p>
                    </div>
                    <div className="rounded-xl border border-slate-200 dark:border-[#1E293B] bg-slate-50 dark:bg-[#0B1120] p-2.5 col-span-1 sm:col-span-2">
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Quizzes Completed
                      </p>
                      <p className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        {totalQuizzes}
                      </p>
                    </div>
                  </div>

                  {loadingUsers ? (
                    <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" />
                      <span>Loading accounts...</span>
                    </div>
                  ) : adminUsers.length === 0 ? (
                    <div className="rounded-xl border border-slate-200 dark:border-[#1E293B] bg-slate-50 dark:bg-[#0B1120] p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                      No signed-up user documents recorded yet.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {adminUsers.map((u) => {
                        const activityMs = u.lastActiveAtMs ?? u.createdAtMs;
                        const isRecent7d = Boolean(activityMs && activityMs >= now - sevenDaysMs);
                        return (
                          <div
                            key={u.uid}
                            className="rounded-xl border border-slate-200 dark:border-[#1E293B] bg-slate-50 dark:bg-[#0B1120] p-3 flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                                  {u.displayName}
                                </p>
                                {isRecent7d && (
                                  <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0">
                                    Active 7d
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                {u.email || u.uid}
                              </p>
                            </div>
                            <div className="text-right shrink-0 space-y-0.5">
                              <p className="text-[11px] font-medium text-slate-700 dark:text-slate-200">
                                {formatActivity(activityMs)}
                              </p>
                              <p className="text-[10px] font-mono tabular-nums text-slate-400">
                                {u.totalUploads} docs · {u.quizzesCompleted} quizzes
                              </p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()
          )}
        </div>
      </div>
    </div>
  );
}
