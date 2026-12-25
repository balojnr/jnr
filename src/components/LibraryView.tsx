import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { useDropzone, type FileRejection } from 'react-dropzone';
import {
  Award,
  BookOpen,
  CheckCircle2,
  Cloud,
  Download,
  FileUp,
  FolderOpen,
  Layers,
  Loader2,
  MessageCircle,
  MessageSquareText,
  Search,
  Share2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { formatExactError } from '../lib/firebase';
import { isLegacyPptFile, LEGACY_PPT_ERROR } from '../lib/fileProcessor';
import { usePWAInstall } from '../hooks/usePWAInstall';
import {
  extractSlideCountFromNote,
  formatDateMs,
  getNoteFileTypeBadge,
  splitNoteBreakdownAndText,
  VAULT_LIMITS,
  type CourseFolder,
  type LectureNote,
} from '../types/vault';
import type { StudyViewerTab } from './DocumentReaderModal';
import { PWAInstallButton } from './PWAInstallButton';

export type LibraryFilter = 'all' | 'recent' | string;

export interface DropProcessingProgress {
  stage: 1 | 2 | 3;
  fileName: string;
}

interface LibraryViewProps {
  isCloudConnected: boolean;
  isOnline?: boolean;
  networkTier?: 'online' | 'limited' | 'offline';
  pendingSyncCount?: number;
  isDemoSession?: boolean;
  offlineNoteIds?: Set<string>;
  cachedQuizNoteIds?: Set<string>;
  onConnectCloud: () => void;
  onStartDemoSession?: () => void;
  onLoadSampleHandout?: () => Promise<void> | void;
  onOpenOfflineCenter?: (tab?: 'semester' | 'insights' | 'datasaver') => void;
  courses: CourseFolder[];
  notes: LectureNote[];
  filter: LibraryFilter;
  onFilterChange: (filter: LibraryFilter) => void;
  processingProgress: DropProcessingProgress | null;
  dropError: string | null;
  onClearDropError: () => void;
  onDropHandout: (file: File, courseCode: string) => Promise<void> | void;
  onImportMultipleFiles?: (files: File[], courseCode: string) => Promise<void> | void;
  onOpenReader: (note: LectureNote, initialTab?: StudyViewerTab) => void;
  onAskAi?: (note: LectureNote, initialPrompt?: string) => void;
  onDeleteNote: (note: LectureNote) => Promise<void> | void;
  onNotify?: (message: string, variant?: 'success' | 'info' | 'error') => void;
}

function buildReadableExcerpt(rawContent: string): string {
  const { examBreakdown, handoutText } = splitNoteBreakdownAndText(rawContent || '');
  const source = examBreakdown || handoutText || '';
  return source
    .replace(/^#+\s+/gm, '')
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const ACCEPTED_FILE_TYPES = {
  'application/pdf': ['.pdf'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['.pptx'],
  'text/plain': ['.txt', '.log'],
  'text/markdown': ['.md', '.markdown'],
  'text/csv': ['.csv'],
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
};

const PROCESSING_STAGES: Array<{ stage: 1 | 2 | 3; label: string }> = [
  { stage: 1, label: '1. Reading handout locally in browser...' },
  { stage: 2, label: '2. Extracting exam traps, formulas & concepts...' },
  { stage: 3, label: '3. Building flashcards & complex 5-question exam...' },
];

export function LibraryView({
  isCloudConnected,
  isOnline = true,
  networkTier,
  pendingSyncCount = 0,
  isDemoSession = false,
  offlineNoteIds,
  cachedQuizNoteIds,
  onConnectCloud,
  onStartDemoSession,
  onLoadSampleHandout,
  onOpenOfflineCenter,
  courses,
  notes,
  filter,
  onFilterChange,
  processingProgress,
  dropError,
  onClearDropError,
  onDropHandout,
  onImportMultipleFiles,
  onOpenReader,
  onAskAi,
  onDeleteNote,
  onNotify,
}: LibraryViewProps) {
  const [courseCodeInput, setCourseCodeInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingNoteId, setDeletingNoteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [localDropError, setLocalDropError] = useState<string | null>(null);
  const [transferHubOpen, setTransferHubOpen] = useState(false);
  const [loadingSample, setLoadingSample] = useState(false);
  const multiFileInputRef = useRef<HTMLInputElement | null>(null);
  const { isInstalled } = usePWAInstall();

  useEffect(() => {
    if (!searchQuery.trim()) {
      setDebouncedSearchQuery('');
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedSearchQuery(searchQuery);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  const processSelectedFiles = useCallback(
    (incoming: File[]) => {
      if (processingProgress || incoming.length === 0) return;
      setLocalDropError(null);
      onClearDropError();

      const validFiles: File[] = [];
      for (const file of incoming) {
        if (isLegacyPptFile(file)) {
          setLocalDropError(LEGACY_PPT_ERROR);
          return;
        }
        if (file.size > VAULT_LIMITS.MAX_FILE_BYTES) {
          setLocalDropError(
            `"${file.name}" exceeds the ${Math.round(
              VAULT_LIMITS.MAX_FILE_BYTES / (1024 * 1024)
            )} MB limit.`
          );
          return;
        }
        validFiles.push(file);
      }

      setTransferHubOpen(false);
      const rawCode = courseCodeInput.trim();
      if (validFiles.length > 1 && onImportMultipleFiles) {
        void onImportMultipleFiles(validFiles, rawCode);
        return;
      }
      if (onImportMultipleFiles) {
        void onImportMultipleFiles([validFiles[0]], rawCode);
        return;
      }
      void onDropHandout(validFiles[0], rawCode || 'GENERAL');
    },
    [processingProgress, courseCodeInput, onClearDropError, onDropHandout, onImportMultipleFiles]
  );

  const handleAcceptedFiles = useCallback(
    (accepted: File[]) => {
      processSelectedFiles(accepted);
    },
    [processSelectedFiles]
  );

  const handleMultiFileChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files ? Array.from(e.target.files) : [];
      e.target.value = '';
      if (files.length > 0) {
        processSelectedFiles(files);
      }
    },
    [processSelectedFiles]
  );

  const handleRejectedFiles = useCallback((rejections: FileRejection[]) => {
    if (rejections.length === 0) return;
    const first = rejections[0];
    if (isLegacyPptFile(first.file)) {
      setLocalDropError(LEGACY_PPT_ERROR);
      return;
    }
    const code = first.errors[0]?.code;
    if (code === 'file-too-large') {
      setLocalDropError(
        `"${first.file.name}" exceeds the ${Math.round(
          VAULT_LIMITS.MAX_FILE_BYTES / (1024 * 1024)
        )} MB limit.`
      );
      return;
    }
    setLocalDropError(
      first.errors[0]?.message ||
        `Unsupported file "${first.file.name}". Drop a PDF, DOCX, PPTX, TXT, MD, or photo handout.`
    );
  }, []);

  const { getRootProps, getInputProps, isDragActive, open } = useDropzone({
    onDropAccepted: handleAcceptedFiles,
    onDropRejected: handleRejectedFiles,
    accept: ACCEPTED_FILE_TYPES,
    maxSize: VAULT_LIMITS.MAX_FILE_BYTES,
    multiple: true,
    disabled: Boolean(processingProgress),
    noClick: true,
    noKeyboard: true,
  });

  const courseMap = useMemo(
    () => new Map(courses.map((c) => [c.code.toUpperCase(), c])),
    [courses]
  );

  const filteredNotes = useMemo(() => {
    let base = [...notes].sort((a, b) => b.createdAtMs - a.createdAtMs);
    if (filter !== 'all' && filter !== 'recent') {
      base = base.filter((n) => n.courseCode.toUpperCase() === filter.toUpperCase());
    }
    const q = debouncedSearchQuery.trim().toLowerCase();
    if (q) {
      base = base.filter((n) => {
        const course = courseMap.get(n.courseCode.toUpperCase());
        return (
          n.title.toLowerCase().includes(q) ||
          n.courseCode.toLowerCase().includes(q) ||
          (course?.name.toLowerCase().includes(q) ?? false) ||
          n.fileName.toLowerCase().includes(q) ||
          n.topics.some((t) => t.toLowerCase().includes(q)) ||
          n.contentText.toLowerCase().includes(q)
        );
      });
    }
    return base;
  }, [notes, filter, debouncedSearchQuery, courseMap]);

  const combinedDropError = localDropError || dropError;
  const activeStage = processingProgress?.stage ?? 0;

  const offlineCount = useMemo(
    () => notes.filter((n) => offlineNoteIds?.has(n.id)).length,
    [notes, offlineNoteIds]
  );

  return (
    <div className="max-w-5xl mx-auto w-full px-4 sm:px-6 py-6 sm:py-8 space-y-7 kv-fade-up">
      {/* Clean Study Vault Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Study Vault
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {notes.length} {notes.length === 1 ? 'handout' : 'handouts'} · {offlineCount} saved offline · 100L–500L+
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <PWAInstallButton compact label="Install App" />
          {!isCloudConnected && (
            <button
              type="button"
              onClick={onConnectCloud}
              className="kv-pressable min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-full text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-700 dark:text-slate-200 hover:border-[#2563EB]/50 cursor-pointer whitespace-nowrap"
            >
              <Cloud className="w-3.5 h-3.5 text-[#2563EB] dark:text-blue-400 shrink-0" />
              <span>Sync Devices</span>
            </button>
          )}
          {!isCloudConnected && !isDemoSession && onStartDemoSession && notes.length === 0 && (
            <button
              type="button"
              onClick={onStartDemoSession}
              className="kv-pressable min-h-[44px] inline-flex items-center gap-1.5 px-3 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>Demo Mode</span>
            </button>
          )}
        </div>
      </div>

      {/* Elevated Cubbes-Style Import Hub */}
      <section
        aria-label="Import lecture handout"
        {...getRootProps()}
        className={`rounded-3xl border bg-white dark:bg-[#111827] kv-surface p-4 sm:p-6 transition-all duration-200 ${
          isDragActive
            ? 'border-[#2563EB] ring-4 ring-[#2563EB]/10 scale-[1.005]'
            : 'border-slate-200/80 dark:border-slate-800'
        }`}
      >
        <input {...getInputProps()} aria-label="Choose lecture handout file" />
        <input
          ref={multiFileInputRef}
          type="file"
          multiple
          accept=".pdf,.docx,.pptx,.txt,.md,.markdown,.csv,.png,.jpg,.jpeg,.webp"
          onChange={handleMultiFileChange}
          aria-label="Browse downloaded files from WhatsApp, Drive, Telegram, or Phone Storage"
          className="hidden"
        />

        {processingProgress ? (
          <div className="max-w-lg mx-auto py-4 space-y-5 kv-fade-up">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-[#2563EB]/15 flex items-center justify-center shrink-0">
                <Loader2 className="w-5 h-5 animate-spin text-[#2563EB]" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-mono text-[#2563EB] dark:text-blue-400 truncate">
                  {processingProgress.fileName}
                </p>
                <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100">
                  Building your offline exam pack...
                </h2>
              </div>
            </div>

            <div className="space-y-2.5">
              {PROCESSING_STAGES.map(({ stage, label }) => {
                const isDone = activeStage > stage;
                const isActive = activeStage === stage;
                return (
                  <div
                    key={stage}
                    className={`flex items-center gap-3 px-4 py-3 rounded-2xl border text-xs sm:text-sm transition-all duration-200 ${
                      isActive
                        ? 'border-[#2563EB]/50 bg-blue-50/70 dark:bg-blue-950/40 text-slate-900 dark:text-slate-100 font-semibold'
                        : isDone
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-medium'
                        : 'border-slate-200 dark:border-slate-800 bg-[#F7F8FD] dark:bg-[#0B1120] text-slate-400'
                    }`}
                  >
                    {isDone ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                    ) : isActive ? (
                      <Loader2 className="w-4 h-4 animate-spin text-[#2563EB] shrink-0" />
                    ) : (
                      <span className="w-4 h-4 rounded-full border border-slate-300 dark:border-slate-700 shrink-0" />
                    )}
                    <span>{label}</span>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="rounded-2xl border border-dashed border-slate-200 dark:border-slate-700/80 bg-[#F7F8FD]/70 dark:bg-[#0B1120]/70 p-5 sm:p-7">
            <div className="max-w-2xl mx-auto text-center space-y-5">
              <div className="flex flex-col items-center space-y-2">
                <div className="w-12 h-12 rounded-2xl bg-[#2563EB]/12 flex items-center justify-center">
                  <FileUp className="w-6 h-6 text-[#2563EB] dark:text-blue-400" />
                </div>
                <h2 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                  Import a lecture handout
                </h2>
                <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 max-w-lg leading-relaxed">
                  Drop PDF, DOCX, PPTX, or whiteboard photos here, or transfer straight from WhatsApp, Google Drive, and Telegram — extracted locally with zero mobile data waste.
                </p>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-2.5">
                <input
                  type="text"
                  value={courseCodeInput}
                  maxLength={VAULT_LIMITS.COURSE_CODE_MAX}
                  onChange={(e) => setCourseCodeInput(e.target.value)}
                  aria-label="Course code (optional)"
                  placeholder="Course code (auto-detected if blank)"
                  className="min-h-[46px] sm:w-64 px-4 text-sm font-mono rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-900 dark:text-slate-100 placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/25 focus:border-[#2563EB]"
                />

                <button
                  type="button"
                  onClick={open}
                  className="kv-pressable min-h-[46px] inline-flex items-center justify-center gap-2 px-6 rounded-full text-sm font-semibold bg-[#2563EB] text-white hover:bg-blue-700 shadow-sm shadow-blue-600/20 cursor-pointer whitespace-nowrap"
                >
                  <FolderOpen className="w-4 h-4 shrink-0" />
                  <span>Choose Files / Drive</span>
                </button>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setTransferHubOpen(true)}
                  className="kv-pressable min-h-[44px] inline-flex items-center justify-center gap-2 px-5 rounded-full text-xs sm:text-sm font-semibold border border-emerald-500/35 bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100/80 dark:hover:bg-emerald-500/20 cursor-pointer whitespace-nowrap"
                >
                  <Share2 className="w-4 h-4 shrink-0" />
                  <span>Transfer from WhatsApp &amp; Apps</span>
                </button>

                {onLoadSampleHandout && (
                  <button
                    type="button"
                    disabled={loadingSample}
                    onClick={() => {
                      if (loadingSample) return;
                      setLoadingSample(true);
                      void Promise.resolve(onLoadSampleHandout()).finally(() =>
                        setLoadingSample(false)
                      );
                    }}
                    className="kv-pressable min-h-[44px] inline-flex items-center justify-center gap-2 px-5 rounded-full text-xs sm:text-sm font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    {loadingSample ? (
                      <Loader2 className="w-4 h-4 animate-spin text-[#2563EB] shrink-0" />
                    ) : (
                      <Sparkles className="w-4 h-4 text-[#2563EB] dark:text-blue-400 shrink-0" />
                    )}
                    <span>{loadingSample ? 'Loading Sample...' : 'Try Sample Handout'}</span>
                  </button>
                )}
              </div>

              <p className="text-[11px] font-mono text-slate-400">
                PDF, DOCX, PPTX, TXT, MD or Photo · Up to 20 MB · Cached Offline
              </p>
            </div>
          </div>
        )}
      </section>

      {transferHubOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Transfer handouts from WhatsApp, Drive, Telegram, and phone files"
          onClick={() => setTransferHubOpen(false)}
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="kv-sheet-up sm:kv-scale-in w-full sm:max-w-lg max-h-[88vh] overflow-y-auto rounded-t-3xl sm:rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-2xl p-5 sm:p-6 space-y-4 text-left"
          >
            <div className="sm:hidden w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto -mt-1 mb-1" />

            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                  Transfer from WhatsApp &amp; Other Apps
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Web browsers cannot open WhatsApp directly for privacy reasons—pick the fastest method below:
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTransferHubOpen(false)}
                aria-label="Close transfer options"
                className="kv-pressable min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Option 1: Direct Share Sheet from WhatsApp / Telegram / Drive */}
            <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/5 p-4 space-y-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-500/15 flex items-center justify-center shrink-0">
                  <MessageCircle className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Method 1: Share directly from WhatsApp / Telegram / Drive
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    1-tap import straight from any class group or drive folder
                  </p>
                </div>
              </div>

              <ol className="text-xs text-slate-700 dark:text-slate-300 space-y-1.5 leading-relaxed">
                <li>
                  <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">1.</span>{' '}
                  {isInstalled
                    ? 'KlasVault is installed on this device and ready in your Share sheet.'
                    : 'Tap Install App below once so KlasVault registers in your phone Share menu.'}
                </li>
                <li>
                  <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">2.</span>{' '}
                  Open <span className="font-semibold">WhatsApp, Telegram, or Google Drive</span> → tap your PDF/DOCX/PPTX handout → tap <span className="font-semibold">Share</span> → choose <span className="font-semibold">KlasVault</span>.
                </li>
              </ol>

              {!isInstalled && (
                <div className="pt-0.5">
                  <PWAInstallButton fullWidth label="Install App to Enable WhatsApp Share" />
                </div>
              )}
            </div>

            {/* Option 2: Already downloaded files (WhatsApp Documents / Google Drive / Downloads) */}
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B1120] p-4 space-y-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#2563EB]/15 flex items-center justify-center shrink-0">
                  <FolderOpen className="w-4 h-4 text-[#2563EB] dark:text-blue-400" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Method 2: Pick saved files (WhatsApp Docs, Drive, iPhone Files)
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Works on iPhone, Android, and Laptop—supports selecting multiple handouts at once
                  </p>
                </div>
              </div>

              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                Look inside <span className="font-medium">Downloads</span>, <span className="font-medium">WhatsApp Documents</span>, <span className="font-medium">Google Drive</span>, or <span className="font-medium">On My iPhone</span>. Course codes like <span className="font-mono">FIN 301</span> or <span className="font-mono">CSC 101</span> auto-fill from filenames.
              </p>

              <button
                type="button"
                onClick={() => multiFileInputRef.current?.click()}
                className="kv-pressable w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 rounded-xl text-sm font-semibold bg-[#2563EB] text-white hover:bg-blue-700 cursor-pointer"
              >
                <FileUp className="w-4 h-4 shrink-0" />
                <span>Browse Phone / Drive / WhatsApp Files</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {(combinedDropError || actionError) && (
        <div
          role="alert"
          className="kv-fade-up px-4 py-3 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-3"
        >
          <span>{combinedDropError || actionError}</span>
          <button
            type="button"
            onClick={() => {
              setLocalDropError(null);
              setActionError(null);
              onClearDropError();
            }}
            className="kv-pressable min-h-[44px] px-3 underline shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Handouts Library List */}
      {notes.length > 0 && (
        <section aria-label="Saved handouts" className="space-y-4">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search handouts by title, course code, or topic..."
                className="w-full min-h-[44px] pl-10 pr-11 text-sm rounded-full border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-[#111827] kv-surface text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-[#2563EB]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 absolute right-1 top-1/2 -translate-y-1/2 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {courses.length > 1 && (
              <select
                value={filter === 'recent' ? 'all' : filter}
                onChange={(e) => onFilterChange(e.target.value)}
                aria-label="Filter handouts by course"
                className="min-h-[44px] px-4 text-xs font-mono rounded-full border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-[#111827] kv-surface text-slate-800 dark:text-slate-200"
              >
                <option value="all">All Courses ({notes.length})</option>
                {courses.map((c) => (
                  <option key={c.id} value={c.code}>
                    {c.code}
                  </option>
                ))}
              </select>
            )}

            {onOpenOfflineCenter && (
              <button
                type="button"
                onClick={() => onOpenOfflineCenter(networkTier === 'limited' ? 'datasaver' : 'semester')}
                className="kv-pressable min-h-[44px] inline-flex items-center justify-center gap-1.5 px-4 rounded-full text-xs font-medium border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-[#111827] kv-surface text-slate-700 dark:text-slate-200 hover:border-[#2563EB]/50 hover:text-[#2563EB] dark:hover:text-blue-400 whitespace-nowrap cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                <span>Offline &amp; Insights</span>
                {pendingSyncCount > 0 && (
                  <span className="font-mono text-[11px] font-semibold text-amber-600 dark:text-amber-400 tabular-nums">
                    ({pendingSyncCount})
                  </span>
                )}
              </button>
            )}
          </div>

          {filteredNotes.length === 0 ? (
            <div className="bg-white dark:bg-[#111827] border border-slate-200/80 dark:border-slate-800 kv-surface rounded-3xl p-8 text-center space-y-3">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                No handouts match your filter.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  onFilterChange('all');
                }}
                className="kv-pressable min-h-[44px] px-5 rounded-full text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Show All Handouts
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredNotes.map((note, idx) => {
                const course = courseMap.get(note.courseCode.toUpperCase());
                const excerpt = buildReadableExcerpt(note.contentText);
                const isConfirming = confirmDeleteId === note.id;
                const fileBadge = getNoteFileTypeBadge(note);
                const slideCount = extractSlideCountFromNote(note);
                const isOfflineReady = Boolean(offlineNoteIds?.has(note.id));
                const hasCachedQuiz = Boolean(cachedQuizNoteIds?.has(note.id));
                const canOpenQuiz = isOnline || hasCachedQuiz;

                return (
                  <article
                    key={note.id}
                    style={{ animationDelay: `${Math.min(idx, 6) * 35}ms` }}
                    onClick={() => {
                      if (!isConfirming) onOpenReader(note, 'breakdown');
                    }}
                    className="kv-fade-up kv-card-interactive group bg-white dark:bg-[#111827] border border-slate-200/80 dark:border-slate-800 hover:border-[#2563EB]/40 dark:hover:border-blue-500/40 kv-surface rounded-3xl p-5 flex flex-col justify-between cursor-pointer"
                  >
                    <div>
                      {/* Clean Inline Metadata (Zero Bordered Pills) */}
                      <div className="flex items-start justify-between gap-2 mb-2">
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 min-w-0">
                          <span className="inline-flex items-center gap-1 font-mono font-semibold text-blue-600 dark:text-blue-400">
                            <span
                              className="w-1.5 h-1.5 rounded-xs shrink-0"
                              style={{ backgroundColor: course?.color || '#2563EB' }}
                            />
                            <span>{note.courseCode}</span>
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono font-medium">{fileBadge}</span>
                          {slideCount !== null && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">
                                {slideCount} {slideCount === 1 ? 'slide' : 'slides'}
                              </span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {formatDateMs(note.createdAtMs)}
                          </span>
                          {note.mastered && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                                <Award className="w-3 h-3 shrink-0" />
                                <span>Mastered</span>
                              </span>
                            </>
                          )}
                          {isOfflineReady && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                                <CheckCircle2 className="w-3 h-3 shrink-0" />
                                <span>Saved Offline</span>
                              </span>
                            </>
                          )}
                        </div>

                        <div
                          className="shrink-0 -mr-1.5 -mt-1.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            disabled={deletingNoteId === note.id}
                            onClick={() =>
                              setConfirmDeleteId((prev) =>
                                prev === note.id ? null : note.id
                              )
                            }
                            aria-label={`Delete ${note.title}`}
                            title="Delete handout"
                            className="kv-pressable min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl text-slate-400 hover:text-red-500 hover:bg-red-500/10 disabled:opacity-45 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {isConfirming && (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="mb-3 p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 flex flex-wrap items-center justify-between gap-2 kv-fade-up"
                        >
                          <span className="text-xs font-medium text-red-700 dark:text-red-300">
                            Remove this handout?
                          </span>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={deletingNoteId === note.id}
                              onClick={() => setConfirmDeleteId(null)}
                              className="kv-pressable min-h-[44px] px-3 text-xs font-medium rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-700 dark:text-slate-300 cursor-pointer"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={deletingNoteId === note.id}
                              onClick={() => {
                                if (deletingNoteId === note.id) return;
                                setDeletingNoteId(note.id);
                                setActionError(null);
                                void Promise.resolve(onDeleteNote(note))
                                  .then(() => {
                                    setConfirmDeleteId(null);
                                    onNotify?.(`Removed "${note.title}".`, 'info');
                                  })
                                  .catch((err) => {
                                    const message =
                                      formatExactError(err) ||
                                      'Unable to delete this handout right now.';
                                    setActionError(message);
                                    onNotify?.(message, 'error');
                                  })
                                  .finally(() => {
                                    setDeletingNoteId((prev) =>
                                      prev === note.id ? null : prev
                                    );
                                  });
                              }}
                              className="kv-pressable min-h-[44px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold rounded-xl bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 cursor-pointer"
                            >
                              {deletingNoteId === note.id && (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              )}
                              <span>
                                {deletingNoteId === note.id ? 'Removing...' : 'Remove'}
                              </span>
                            </button>
                          </div>
                        </div>
                      )}

                      <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 leading-snug mb-1.5 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors">
                        {note.title}
                      </h2>

                      <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed line-clamp-2 mb-4">
                        {excerpt || 'Tap to open Breakdown, Flashcards, Ask AI, and Study Plan.'}
                      </p>
                    </div>

                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="pt-3 border-t border-slate-100 dark:border-slate-800/80 grid grid-cols-2 sm:flex sm:items-center gap-2"
                    >
                      <button
                        type="button"
                        onClick={() => onOpenReader(note, 'breakdown')}
                        className="kv-pressable min-h-[44px] sm:flex-1 inline-flex items-center justify-center gap-1.5 px-3 rounded-xl text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
                      >
                        <BookOpen className="w-3.5 h-3.5 text-[#2563EB] dark:text-blue-400 shrink-0" />
                        <span>Breakdown</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onOpenReader(note, 'flashcards')}
                        className="kv-pressable min-h-[44px] sm:flex-1 inline-flex items-center justify-center gap-1.5 px-3 rounded-xl text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
                      >
                        <Layers className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                        <span>Flashcards</span>
                      </button>

                      {onAskAi && (
                        <button
                          type="button"
                          onClick={() => onAskAi(note)}
                          className="kv-pressable min-h-[44px] sm:flex-1 inline-flex items-center justify-center gap-1.5 px-3 rounded-xl text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
                        >
                          <MessageSquareText className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                          <span>Ask AI</span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={!canOpenQuiz}
                        onClick={() => onOpenReader(note, 'quiz')}
                        title={
                          !canOpenQuiz
                            ? 'Connect to internet to generate 5-Q quiz'
                            : undefined
                        }
                        className="kv-pressable min-h-[44px] sm:flex-1 inline-flex items-center justify-center gap-1.5 px-3 rounded-xl text-xs font-semibold bg-[#2563EB] text-white hover:bg-blue-700 disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap cursor-pointer"
                      >
                        <Award className="w-3.5 h-3.5 shrink-0" />
                        <span>5-Q Quiz</span>
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
