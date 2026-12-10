import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDropzone, type FileRejection } from 'react-dropzone';
import {
  Award,
  BookOpen,
  CheckCircle2,
  Cloud,
  FileUp,
  Layers,
  Loader2,
  MessageSquareText,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { formatExactError } from '../lib/firebase';
import { isLegacyPptFile, LEGACY_PPT_ERROR } from '../lib/fileProcessor';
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

export type LibraryFilter = 'all' | 'recent' | string;

export interface DropProcessingProgress {
  stage: 1 | 2 | 3;
  fileName: string;
}

interface LibraryViewProps {
  isCloudConnected: boolean;
  isOnline?: boolean;
  isDemoSession?: boolean;
  offlineNoteIds?: Set<string>;
  cachedQuizNoteIds?: Set<string>;
  onConnectCloud: () => void;
  onStartDemoSession?: () => void;
  courses: CourseFolder[];
  notes: LectureNote[];
  filter: LibraryFilter;
  onFilterChange: (filter: LibraryFilter) => void;
  processingProgress: DropProcessingProgress | null;
  dropError: string | null;
  onClearDropError: () => void;
  onDropHandout: (file: File, courseCode: string) => Promise<void> | void;
  openPickerSignal?: number;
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
  { stage: 1, label: '1. Reading handout...' },
  { stage: 2, label: '2. Extracting key exam points...' },
  { stage: 3, label: '3. Generating flashcards & 5-question quiz...' },
];

export function LibraryView({
  isCloudConnected,
  isOnline = true,
  isDemoSession = false,
  offlineNoteIds,
  cachedQuizNoteIds,
  onConnectCloud,
  onStartDemoSession,
  courses,
  notes,
  filter,
  onFilterChange,
  processingProgress,
  dropError,
  onClearDropError,
  onDropHandout,
  openPickerSignal = 0,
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
  const lastPickerSignalRef = useRef(openPickerSignal);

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

  const handleAcceptedFiles = useCallback(
    (accepted: File[]) => {
      if (processingProgress || accepted.length === 0) return;
      const file = accepted[0];
      setLocalDropError(null);
      onClearDropError();
      if (isLegacyPptFile(file)) {
        setLocalDropError(LEGACY_PPT_ERROR);
        return;
      }
      void onDropHandout(file, courseCodeInput.trim() || 'GENERAL');
    },
    [processingProgress, courseCodeInput, onClearDropError, onDropHandout]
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
    multiple: false,
    disabled: Boolean(processingProgress),
    noClick: true,
    noKeyboard: true,
  });

  useEffect(() => {
    if (openPickerSignal !== lastPickerSignalRef.current) {
      lastPickerSignalRef.current = openPickerSignal;
      if (!processingProgress) {
        open();
      }
    }
  }, [openPickerSignal, open, processingProgress]);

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

  return (
    <div className="max-w-4xl mx-auto w-full px-4 sm:px-6 py-5 sm:py-8 space-y-6">
      {/* Hero Drop-to-Quiz Action Card */}
      <section
        aria-label="Upload lecture handout"
        {...getRootProps()}
        className={`rounded-xl border-2 border-dashed p-5 sm:p-8 transition-colors bg-white dark:bg-[#111827] ${
          isDragActive
            ? 'border-[#2563EB] bg-blue-50/70 dark:bg-blue-950/30'
            : 'border-slate-300 dark:border-slate-700 hover:border-blue-500/70'
        }`}
      >
        <input {...getInputProps()} aria-label="Choose lecture handout file" />

        {processingProgress ? (
          <div className="max-w-lg mx-auto py-3 space-y-5">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl bg-[#2563EB]/15 flex items-center justify-center shrink-0">
                <Loader2 className="w-5 h-5 animate-spin text-[#2563EB]" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-mono text-blue-600 dark:text-blue-400 truncate">
                  {processingProgress.fileName}
                </p>
                <h1 className="text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100">
                  Building your exam study pack...
                </h1>
              </div>
            </div>

            <div className="space-y-2.5">
              {PROCESSING_STAGES.map(({ stage, label }) => {
                const isDone = activeStage > stage;
                const isActive = activeStage === stage;
                return (
                  <div
                    key={stage}
                    className={`flex items-center gap-3 px-3.5 py-2.5 rounded-lg border text-xs sm:text-sm transition-colors ${
                      isActive
                        ? 'border-[#2563EB]/60 bg-blue-50/70 dark:bg-blue-950/40 text-slate-900 dark:text-slate-100 font-semibold'
                        : isDone
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-medium'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-[#0B1120] text-slate-400'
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
          <div className="max-w-xl mx-auto text-center space-y-4">
            <div className="mx-auto w-12 h-12 rounded-xl bg-[#2563EB]/15 flex items-center justify-center">
              <FileUp className="w-6 h-6 text-[#2563EB] dark:text-blue-400" />
            </div>

            <div className="space-y-1.5">
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100 text-balance">
                Drop PDF, DOCX, or PPTX Handout
              </h1>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                Get an exam-ready breakdown, flashcards, and 5-question quiz in seconds — saved automatically for offline study.
              </p>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-2.5 pt-1">
              <input
                type="text"
                value={courseCodeInput}
                maxLength={VAULT_LIMITS.COURSE_CODE_MAX}
                onChange={(e) => setCourseCodeInput(e.target.value)}
                aria-label="Course code (optional)"
                placeholder="Course code (e.g. CSC 201 — optional)"
                className="min-h-[44px] sm:w-64 px-3.5 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100 placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-[#2563EB]"
              />

              <button
                type="button"
                onClick={open}
                className="min-h-[44px] inline-flex items-center justify-center gap-2 px-5 rounded-lg text-sm font-semibold bg-[#2563EB] text-white hover:bg-blue-700 transition-colors cursor-pointer whitespace-nowrap"
              >
                <FileUp className="w-4 h-4 shrink-0" />
                <span>Choose Handout</span>
              </button>
            </div>

            <p className="text-[11px] font-mono text-slate-400">
              PDF, DOCX, PPTX, TXT, MD, or whiteboard photo · Max 20 MB · Processed in browser
            </p>

            {!isCloudConnected && notes.length === 0 && (
              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={onConnectCloud}
                  className="min-h-[44px] inline-flex items-center gap-1.5 px-3 text-xs font-medium text-[#2563EB] dark:text-blue-400 hover:underline cursor-pointer"
                >
                  <Cloud className="w-3.5 h-3.5 shrink-0" />
                  <span>Sign in to sync across devices</span>
                </button>
                {!isDemoSession && onStartDemoSession && (
                  <button
                    type="button"
                    onClick={onStartDemoSession}
                    className="min-h-[44px] inline-flex items-center gap-1.5 px-3 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                    <span>Try Demo Mode</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {(combinedDropError || actionError) && (
        <div
          role="alert"
          className="px-4 py-3 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-3"
        >
          <span>{combinedDropError || actionError}</span>
          <button
            type="button"
            onClick={() => {
              setLocalDropError(null);
              setActionError(null);
              onClearDropError();
            }}
            className="min-h-[44px] px-3 underline shrink-0 cursor-pointer"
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
                className="w-full min-h-[44px] pl-10 pr-11 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-[#2563EB]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 absolute right-0 top-1/2 -translate-y-1/2 cursor-pointer"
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
                className="min-h-[44px] px-3 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] text-slate-800 dark:text-slate-200"
              >
                <option value="all">All Courses ({notes.length})</option>
                {courses.map((c) => (
                  <option key={c.id} value={c.code}>
                    {c.code}
                  </option>
                ))}
              </select>
            )}
          </div>

          {filteredNotes.length === 0 ? (
            <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center space-y-3">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                No handouts match your filter.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  onFilterChange('all');
                }}
                className="min-h-[44px] px-4 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Show All Handouts
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredNotes.map((note) => {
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
                    onClick={() => {
                      if (!isConfirming) onOpenReader(note, 'breakdown');
                    }}
                    className="group bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 rounded-xl p-4 sm:p-5 flex flex-col justify-between transition-colors cursor-pointer"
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
                            className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-500/10 disabled:opacity-45 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {isConfirming && (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="mb-3 p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 flex flex-wrap items-center justify-between gap-2"
                        >
                          <span className="text-xs font-medium text-red-700 dark:text-red-300">
                            Remove this handout?
                          </span>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={deletingNoteId === note.id}
                              onClick={() => setConfirmDeleteId(null)}
                              className="min-h-[44px] px-3 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-700 dark:text-slate-300 cursor-pointer"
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
                              className="min-h-[44px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 cursor-pointer"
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
                        {excerpt || 'Tap to view exam breakdown, flashcards, and quiz.'}
                      </p>
                    </div>

                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="pt-3 border-t border-slate-100 dark:border-slate-800/80 grid grid-cols-2 sm:flex sm:items-center gap-2"
                    >
                      <button
                        type="button"
                        onClick={() => onOpenReader(note, 'breakdown')}
                        className="min-h-[44px] sm:flex-1 inline-flex items-center justify-center gap-1.5 px-3 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <BookOpen className="w-3.5 h-3.5 text-[#2563EB] dark:text-blue-400 shrink-0" />
                        <span>Breakdown</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onOpenReader(note, 'flashcards')}
                        className="min-h-[44px] sm:flex-1 inline-flex items-center justify-center gap-1.5 px-3 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <Layers className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                        <span>Flashcards</span>
                      </button>

                      {onAskAi && (
                        <button
                          type="button"
                          onClick={() => onAskAi(note)}
                          className="min-h-[44px] sm:flex-1 inline-flex items-center justify-center gap-1.5 px-3 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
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
                        className="min-h-[44px] sm:flex-1 inline-flex items-center justify-center gap-1.5 px-3 rounded-lg text-xs font-semibold bg-[#2563EB] text-white hover:bg-blue-700 disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap cursor-pointer"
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
