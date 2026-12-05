import { useEffect, useState } from 'react';
import {
  Award,
  Calculator,
  Check,
  CheckCircle2,
  Cloud,
  Download,
  Edit3,
  Layers,
  Loader2,
  MessageSquareText,
  Save,
  StickyNote,
  X,
} from 'lucide-react';
import { formatExactError } from '../lib/firebase';
import { resolveNoteBlob } from '../lib/vaultService';
import {
  extractSlideCountFromNote,
  formatBytes,
  formatDateMs,
  getNoteFileTypeBadge,
  normalizeCourseCode,
  VAULT_LIMITS,
  type LectureNote,
} from '../types/vault';
import type { PracticeMode } from './PracticeModal';
import { MarkdownRenderer } from './MarkdownRenderer';

interface DocumentReaderModalProps {
  storageUserId: string;
  isCloudConnected: boolean;
  isOnline?: boolean;
  isOfflineReady?: boolean;
  hasCachedQuiz?: boolean;
  hasCachedQuant?: boolean;
  note: LectureNote | null;
  courseColor?: string;
  onClose: () => void;
  onAskAI: (note: LectureNote) => void;
  onOpenPractice: (note: LectureNote, mode: PracticeMode) => void;
  onUpdateNote?: (
    note: LectureNote,
    patch: {
      courseCode: string;
      title: string;
      contentText: string;
      personalNotes: string;
      topics: string[];
    }
  ) => Promise<void> | void;
  onOpenFlashcardsForNote?: (note: LectureNote) => void;
}

export function DocumentReaderModal({
  storageUserId,
  isCloudConnected,
  isOnline = true,
  isOfflineReady = false,
  hasCachedQuiz = false,
  hasCachedQuant = false,
  note,
  courseColor = '#2563EB',
  onClose,
  onAskAI,
  onOpenPractice,
  onUpdateNote,
  onOpenFlashcardsForNote,
}: DocumentReaderModalProps) {
  const [originalBlobUrl, setOriginalBlobUrl] = useState<string | null>(null);
  const [fallbackTextUrl, setFallbackTextUrl] = useState<string | null>(null);
  const [loadingBlob, setLoadingBlob] = useState(false);
  const [viewMode, setViewMode] = useState<'readable' | 'original' | 'margin'>('readable');
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editCourse, setEditCourse] = useState('');
  const [editContent, setEditContent] = useState('');
  const [marginDraft, setMarginDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedFlag, setSavedFlag] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (!note) return;
    let revoked = false;
    let origUrl: string | null = null;
    let textUrl: string | null = null;

    const isBinaryPreview =
      note.mimeType === 'application/pdf' ||
      note.fileName.toLowerCase().endsWith('.pdf') ||
      note.mimeType.startsWith('image/');

    setViewMode(isBinaryPreview ? 'original' : 'readable');
    setEditing(false);
    setSaveError(null);
    setEditTitle(note.title);
    setEditCourse(note.courseCode);
    setEditContent(note.contentText || '');
    setMarginDraft(note.personalNotes || '');
    setSavedFlag(false);
    setLoadingBlob(true);
    setOriginalBlobUrl(null);
    setFallbackTextUrl(null);

    resolveNoteBlob(storageUserId, isCloudConnected, note)
      .then((blob) => {
        if (revoked) return;
        if (blob) {
          origUrl = URL.createObjectURL(blob);
          setOriginalBlobUrl(origUrl);
        } else {
          if (isBinaryPreview) {
            setViewMode('readable');
          }
          if (note.contentText) {
            const fallbackBlob = new Blob([note.contentText], {
              type: 'text/markdown;charset=utf-8',
            });
            textUrl = URL.createObjectURL(fallbackBlob);
            setFallbackTextUrl(textUrl);
          }
        }
      })
      .catch(() => {
        if (revoked) return;
        if (isBinaryPreview) {
          setViewMode('readable');
        }
        if (note.contentText) {
          const fallbackBlob = new Blob([note.contentText], {
            type: 'text/markdown;charset=utf-8',
          });
          textUrl = URL.createObjectURL(fallbackBlob);
          setFallbackTextUrl(textUrl);
        }
      })
      .finally(() => {
        if (!revoked) setLoadingBlob(false);
      });

    return () => {
      revoked = true;
      if (origUrl) URL.revokeObjectURL(origUrl);
      if (textUrl) URL.revokeObjectURL(textUrl);
    };
  }, [storageUserId, isCloudConnected, note?.id, note?.mimeType, note?.fileName, note?.storagePath, note?.fileChunkCount]);

  useEffect(() => {
    if (!note) return;
    setMarginDraft(note.personalNotes || '');
    if (!editing) {
      setEditTitle(note.title);
      setEditCourse(note.courseCode);
      setEditContent(note.contentText || '');
    }
  }, [note?.personalNotes, note?.title, note?.courseCode, note?.contentText, editing]);

  useEffect(() => {
    if (!note) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [note, onClose]);

  if (!note) return null;

  const isPdf =
    note.mimeType === 'application/pdf' || note.fileName.toLowerCase().endsWith('.pdf');
  const isImage = note.mimeType.startsWith('image/');
  const fileBadge = getNoteFileTypeBadge(note);
  const slideCount = extractSlideCountFromNote(note);
  const hasBinaryViewer = Boolean((isPdf || isImage) && originalBlobUrl);
  const downloadHref = originalBlobUrl || fallbackTextUrl;
  const baseName = (note.fileName || note.title || 'note').replace(/\.[^/.]+$/, '');
  const downloadName = originalBlobUrl ? note.fileName : `${baseName}.md`;
  const fileSyncedToCloud = isCloudConnected && Boolean(note.fileChunkCount || note.storagePath);

  const handleSaveEdits = async () => {
    if (!onUpdateNote || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await onUpdateNote(note, {
        courseCode: normalizeCourseCode(editCourse || note.courseCode),
        title: (editTitle.trim() || note.title).slice(0, VAULT_LIMITS.TITLE_MAX),
        contentText: editContent.slice(0, VAULT_LIMITS.CONTENT_TEXT_MAX),
        personalNotes: marginDraft.slice(0, VAULT_LIMITS.PERSONAL_NOTES_MAX),
        topics: note.topics,
      });
      setEditing(false);
      setSavedFlag(true);
      window.setTimeout(() => setSavedFlag(false), 2000);
    } catch (err) {
      setSaveError(formatExactError(err) || 'Unable to save changes right now.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-5 bg-slate-950/75 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="doc-reader-title"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-5xl h-[90vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-xs mb-1">
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md font-mono font-semibold bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 shrink-0">
                <span
                  className="w-2 h-2 rounded-xs"
                  style={{ backgroundColor: courseColor }}
                />
                <span>{note.courseCode}</span>
              </span>
              <span
                className={`inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-mono font-semibold shrink-0 ${
                  fileBadge === 'PPTX'
                    ? 'bg-blue-600/15 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                {fileBadge}
              </span>
              {note.mastered && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0">
                  <Award className="w-3 h-3" />
                  <span>Mastered</span>
                </span>
              )}
              {(isOfflineReady || Boolean(originalBlobUrl)) && (
                <span
                  title="Original file cached locally on this device for offline viewing & download"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0"
                >
                  <CheckCircle2 className="w-3 h-3" />
                  <span>Offline Ready</span>
                </span>
              )}
              {fileSyncedToCloud && (
                <span
                  title="Original file synced to your cloud account for any device"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-blue-500/10 text-blue-700 dark:text-blue-300 shrink-0"
                >
                  <Cloud className="w-3 h-3" />
                  <span>File Synced</span>
                </span>
              )}
              <span className="text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
                {note.fileName} · {formatBytes(note.fileSize)}
                {slideCount !== null
                  ? ` · ${slideCount} ${slideCount === 1 ? 'slide' : 'slides'}`
                  : ''}{' '}
                · {formatDateMs(note.createdAtMs)}
              </span>
            </div>
            <h2
              id="doc-reader-title"
              className="text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100 truncate"
            >
              {note.title}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {downloadHref && (
              <a
                href={downloadHref}
                download={downloadName}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download</span>
              </a>
            )}

            {onOpenFlashcardsForNote && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenFlashcardsForNote(note);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Layers className="w-3.5 h-3.5 text-amber-500" />
                <span>Flashcards</span>
              </button>
            )}

            <button
              type="button"
              disabled={!isOnline && !hasCachedQuant}
              onClick={() => {
                onClose();
                onOpenPractice(note, 'quant');
              }}
              title={
                !isOnline && !hasCachedQuant
                  ? 'Connect to internet to generate practice calculations'
                  : undefined
              }
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Calculator className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              <span>Practice Calculations</span>
            </button>

            <button
              type="button"
              disabled={!isOnline && !hasCachedQuiz}
              onClick={() => {
                onClose();
                onOpenPractice(note, 'quiz');
              }}
              title={
                !isOnline && !hasCachedQuiz
                  ? 'Connect to internet to generate a new quiz'
                  : undefined
              }
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Award className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>5-Q Quiz</span>
            </button>

            <button
              type="button"
              disabled={!isOnline}
              onClick={() => {
                onClose();
                onAskAI(note);
              }}
              title={!isOnline ? 'Connect to internet to use Ask AI' : undefined}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <MessageSquareText className="w-3.5 h-3.5" />
              <span>Chat with AI</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close document reader"
              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Sub-toolbar */}
        <div className="px-5 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="inline-flex p-0.5 rounded-lg bg-slate-200/70 dark:bg-slate-800">
            {(isPdf || isImage) && (hasBinaryViewer || loadingBlob) && (
              <button
                type="button"
                onClick={() => {
                  setViewMode('original');
                  setEditing(false);
                }}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  viewMode === 'original'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                Original File
              </button>
            )}
            <button
              type="button"
              onClick={() => setViewMode('readable')}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                viewMode === 'readable'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              Readable Text
            </button>
            <button
              type="button"
              onClick={() => {
                setViewMode('margin');
                setEditing(false);
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                viewMode === 'margin'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <StickyNote className="w-3 h-3" />
              <span>My Margin Notes{note.personalNotes?.trim() ? ' •' : ''}</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            {savedFlag && (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                <Check className="w-3.5 h-3.5" />
                <span>Saved</span>
              </span>
            )}
            {onUpdateNote && viewMode === 'readable' && !editing && (
              <button
                type="button"
                onClick={() => setEditing(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-900 cursor-pointer"
              >
                <Edit3 className="w-3 h-3" />
                <span>Edit Note</span>
              </button>
            )}
            {note.topics.length > 0 && viewMode !== 'readable' && (
              <span className="hidden sm:inline text-xs text-slate-500 dark:text-slate-400">
                {note.topics.join(' · ')}
              </span>
            )}
          </div>
        </div>

        {/* Document Content Body */}
        <div className="flex-1 min-h-0 overflow-y-auto bg-slate-50/50 dark:bg-slate-950/40 p-5 sm:p-8">
          {saveError && (
            <div
              role="alert"
              className="max-w-3xl mx-auto mb-4 px-3.5 py-2.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-2"
            >
              <span>{saveError}</span>
              <button
                type="button"
                onClick={() => setSaveError(null)}
                className="underline shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}
          {viewMode === 'margin' ? (
            <div className="max-w-3xl mx-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    My Margin Notes &amp; Exam Takeaways
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Write your own reminders or save AI Tutor explanations here — synced across every device.
                  </p>
                </div>
                {onUpdateNote && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSaveEdits()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{saving ? 'Saving...' : 'Save Margin Notes'}</span>
                  </button>
                )}
              </div>

              <textarea
                rows={10}
                maxLength={VAULT_LIMITS.PERSONAL_NOTES_MAX}
                value={marginDraft}
                onChange={(e) => setMarginDraft(e.target.value)}
                placeholder="Write key formulas, exam hints, professor remarks, or paste saved tutor summaries..."
                className="w-full p-3.5 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
              />

              {marginDraft.trim() && (
                <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
                  <p className="text-[11px] font-mono uppercase tracking-wider text-slate-400 mb-2">
                    Formatted Preview
                  </p>
                  <MarkdownRenderer content={marginDraft} />
                </div>
              )}
            </div>
          ) : loadingBlob && viewMode === 'original' ? (
            <div className="h-full flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Syncing original file from cloud...</span>
            </div>
          ) : viewMode === 'original' && hasBinaryViewer ? (
            isPdf ? (
              <iframe
                src={originalBlobUrl!}
                title={note.fileName}
                className="w-full h-full min-h-[500px] rounded-lg border border-slate-200 dark:border-slate-800 bg-white"
              />
            ) : (
              <div className="h-full flex items-center justify-center">
                <img
                  src={originalBlobUrl!}
                  alt={note.fileName}
                  referrerPolicy="no-referrer"
                  className="max-w-full max-h-full object-contain rounded-lg border border-slate-200 dark:border-slate-800"
                />
              </div>
            )
          ) : editing && onUpdateNote ? (
            <div className="max-w-3xl mx-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
              <div className="grid sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Course Code
                  </label>
                  <input
                    type="text"
                    maxLength={VAULT_LIMITS.COURSE_CODE_MAX}
                    value={editCourse}
                    onChange={(e) => setEditCourse(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Note Title
                  </label>
                  <input
                    type="text"
                    maxLength={VAULT_LIMITS.TITLE_MAX}
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Note Content
                </label>
                <textarea
                  rows={14}
                  maxLength={VAULT_LIMITS.CONTENT_TEXT_MAX}
                  value={editContent}
                  onChange={(e) => setEditContent(e.target.value)}
                  className="w-full p-3.5 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setEditing(false)}
                  className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveEdits()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{saving ? 'Saving...' : 'Save Changes'}</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="max-w-3xl mx-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 sm:p-8">
              <MarkdownRenderer
                content={note.contentText || 'No readable text available for this document.'}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
