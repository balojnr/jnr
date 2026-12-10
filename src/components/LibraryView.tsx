import { useEffect, useMemo, useState } from 'react';
import {
  Award,
  BookOpen,
  Calculator,
  Check,
  CheckCircle2,
  Clock,
  Cloud,
  Download,
  FileText,
  Files,
  GraduationCap,
  HardDriveDownload,
  Image as ImageIcon,
  Layers,
  Loader2,
  Lock,
  MessageSquareText,
  Plus,
  Search,
  Share2,
  Sparkles,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import { formatExactError } from '../lib/firebase';
import { resolveNoteBlob } from '../lib/vaultService';
import { buildCourseShareUrl } from '../lib/shareCourse';
import { getCanonicalAppShareUrl, handleShareLink } from '../lib/shareUrl';
import {
  extractSlideCountFromNote,
  formatBytes,
  formatDateMs,
  getNoteFileTypeBadge,
  type CourseAssessment,
  type CourseFolder,
  type Flashcard,
  type LectureNote,
} from '../types/vault';
import type { PracticeMode } from './PracticeModal';

export type LibraryFilter = 'all' | 'recent' | string;

interface LibraryViewProps {
  storageUserId: string;
  isCloudConnected: boolean;
  isOnline?: boolean;
  isDemoSession?: boolean;
  offlineNoteIds?: Set<string>;
  cachedQuizNoteIds?: Set<string>;
  cachedQuantNoteIds?: Set<string>;
  onConnectCloud: () => void;
  onStartDemoSession?: () => void;
  courses: CourseFolder[];
  notes: LectureNote[];
  flashcards: Flashcard[];
  assessments: CourseAssessment[];
  filter: LibraryFilter;
  onFilterChange: (filter: LibraryFilter) => void;
  onOpenUpload: (defaultCourseCode?: string) => void;
  onOpenReader: (note: LectureNote) => void;
  onAskAIWithNote: (note: LectureNote) => void;
  onOpenPractice: (note: LectureNote, mode: PracticeMode) => void;
  onExamCramCourse: (courseCode: string) => void;
  onDeleteNote: (note: LectureNote) => Promise<void> | void;
  onOpenFlashcards: (courseCode?: string) => void;
  onOpenGradebook: (courseCode?: string) => void;
  onNotify?: (message: string, variant?: 'success' | 'info' | 'error') => void;
}

function buildReadableExcerpt(markdown: string): string {
  return markdown
    .replace(/^#+\s+/gm, '')
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function LibraryView({
  storageUserId,
  isCloudConnected,
  isOnline = true,
  isDemoSession = false,
  offlineNoteIds,
  cachedQuizNoteIds,
  cachedQuantNoteIds,
  onConnectCloud,
  onStartDemoSession,
  courses,
  notes,
  flashcards,
  assessments,
  filter,
  onFilterChange,
  onOpenUpload,
  onOpenReader,
  onAskAIWithNote,
  onOpenPractice,
  onExamCramCourse,
  onDeleteNote,
  onOpenFlashcards,
  onOpenGradebook,
  onNotify,
}: LibraryViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingNoteId, setDeletingNoteId] = useState<string | null>(null);
  const [downloadingNoteId, setDownloadingNoteId] = useState<string | null>(null);
  const [sharingCourseCode, setSharingCourseCode] = useState<string | null>(null);
  const [copiedCourseCode, setCopiedCourseCode] = useState<string | null>(null);
  const [sharingApp, setSharingApp] = useState(false);
  const [copiedAppLink, setCopiedAppLink] = useState(false);
  const [cachingNoteId, setCachingNoteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [clockTick, setClockTick] = useState<number>(() => Date.now());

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

  useEffect(() => {
    const interval = window.setInterval(() => {
      setClockTick(Date.now());
    }, 60_000);
    return () => window.clearInterval(interval);
  }, []);

  const courseMap = useMemo(
    () => new Map(courses.map((c) => [c.code.toUpperCase(), c])),
    [courses]
  );

  const nowMs = clockTick;

  const totalDueFlashcards = useMemo(
    () => flashcards.filter((c) => c.nextReviewAtMs <= nowMs).length,
    [flashcards, nowMs]
  );

  const courseStats = useMemo(() => {
    const map = new Map<
      string,
      {
        total: number;
        mastered: number;
        pct: number;
        notes: LectureNote[];
        dueCards: number;
        totalCards: number;
        currentAvg: number | null;
      }
    >();
    for (const c of courses) {
      const codeKey = c.code.toUpperCase();
      const matching = notes.filter((n) => n.courseCode.toUpperCase() === codeKey);
      const mastered = matching.filter((n) => Boolean(n.mastered)).length;
      const pct = matching.length > 0 ? Math.round((mastered / matching.length) * 100) : 0;

      const courseCards = flashcards.filter((f) => f.courseCode.toUpperCase() === codeKey);
      const dueCards = courseCards.filter((f) => f.nextReviewAtMs <= nowMs).length;

      const graded = assessments.filter(
        (a) =>
          a.courseCode.toUpperCase() === codeKey &&
          a.completed &&
          typeof a.scorePercent === 'number'
      );
      const gradedWeight = graded.reduce((sum, a) => sum + a.weightPercent, 0);
      const weightedSum = graded.reduce(
        (sum, a) => sum + ((a.scorePercent ?? 0) * a.weightPercent) / 100,
        0
      );
      const currentAvg = gradedWeight > 0 ? (weightedSum / gradedWeight) * 100 : null;

      map.set(codeKey, {
        total: matching.length,
        mastered,
        pct,
        notes: matching,
        dueCards,
        totalCards: courseCards.length,
        currentAvg,
      });
    }
    return map;
  }, [courses, notes, flashcards, assessments, nowMs]);

  const recentThresholdMs = useMemo(() => nowMs - 7 * 24 * 60 * 60 * 1000, [nowMs]);

  const filteredNotes = useMemo(() => {
    let base = [...notes].sort((a, b) => b.createdAtMs - a.createdAtMs);

    if (filter === 'recent') {
      const recentOnes = base.filter((n) => n.createdAtMs >= recentThresholdMs);
      base = recentOnes.length > 0 ? recentOnes : base.slice(0, 6);
    } else if (filter !== 'all') {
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
  }, [notes, filter, debouncedSearchQuery, courseMap, recentThresholdMs]);

  const handleSaveOffline = async (note: LectureNote) => {
    if (cachingNoteId === note.id) return;
    setActionError(null);
    setCachingNoteId(note.id);
    try {
      const resolvedBlob = await resolveNoteBlob(storageUserId, isCloudConnected, note);
      if (!resolvedBlob) {
        setActionError(
          isOnline
            ? 'Original binary file is not stored in cloud storage yet; readable text is already available offline.'
            : 'Connect to the internet once to save this file for offline use.'
        );
      }
    } catch (err) {
      setActionError(formatExactError(err) || 'Unable to save this file offline right now.');
    } finally {
      setCachingNoteId((prev) => (prev === note.id ? null : prev));
    }
  };

  const handleDirectDownload = async (note: LectureNote) => {
    if (downloadingNoteId === note.id) return;
    setActionError(null);
    setDownloadingNoteId(note.id);
    try {
      const resolvedBlob = await resolveNoteBlob(storageUserId, isCloudConnected, note);
      const baseName = (note.fileName || note.title || 'note').replace(/\.[^/.]+$/, '');
      const blob =
        resolvedBlob ||
        new Blob([note.contentText || note.title], { type: 'text/markdown;charset=utf-8' });
      const downloadName = resolvedBlob ? note.fileName || `${baseName}.txt` : `${baseName}.md`;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = downloadName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onNotify?.(`Downloaded ${downloadName}`, 'success');
    } catch (err) {
      const message = formatExactError(err) || 'Unable to download this file right now.';
      setActionError(message);
      onNotify?.(message, 'error');
    } finally {
      setDownloadingNoteId((prev) => (prev === note.id ? null : prev));
    }
  };

  const handleShareCourseLink = async (course: CourseFolder) => {
    const codeKey = course.code.toUpperCase();
    if (sharingCourseCode === codeKey) return;
    setActionError(null);
    setSharingCourseCode(codeKey);
    try {
      const stats = courseStats.get(codeKey);
      const shareUrl = await buildCourseShareUrl(course, stats?.notes || []);
      const result = await handleShareLink({
        title: `${course.code} — KlasVault`,
        text: `Check out ${course.code} study notes on KlasVault — AI Study Vault for University Course Notes & Flashcards`,
        url: shareUrl,
      });

      if (result.status === 'cancelled') {
        return;
      }

      if (result.status === 'failed') {
        const message = 'Unable to copy link automatically. Please try again.';
        setActionError(message);
        onNotify?.(message, 'error');
        return;
      }

      setCopiedCourseCode(codeKey);
      window.setTimeout(() => {
        setCopiedCourseCode((prev) => (prev === codeKey ? null : prev));
      }, 2600);

      if (result.status === 'copied') {
        onNotify?.('Link copied to clipboard!', 'success');
      } else {
        onNotify?.(`Shared ${course.code} course link!`, 'success');
      }
    } catch (err) {
      const message =
        formatExactError(err) || 'Unable to generate a share link for this course.';
      setActionError(message);
      onNotify?.(message, 'error');
    } finally {
      setSharingCourseCode((prev) => (prev === codeKey ? null : prev));
    }
  };

  const handleShareAppLink = async () => {
    if (sharingApp) return;
    setActionError(null);
    setSharingApp(true);
    try {
      const result = await handleShareLink({
        title: 'KlasVault',
        text: 'Check out KlasVault — AI Study Vault for University Course Notes & Flashcards',
        url: getCanonicalAppShareUrl(),
      });
      if (result.status === 'cancelled') return;
      if (result.status === 'failed') {
        const message = 'Unable to copy link automatically. Please try again.';
        setActionError(message);
        onNotify?.(message, 'error');
        return;
      }
      setCopiedAppLink(true);
      window.setTimeout(() => setCopiedAppLink(false), 2600);
      onNotify?.(
        result.status === 'copied'
          ? 'Link copied to clipboard!'
          : 'Shared KlasVault link!',
        'success'
      );
    } finally {
      setSharingApp(false);
    }
  };

  const activeCourse =
    filter !== 'all' && filter !== 'recent'
      ? courseMap.get(filter.toUpperCase())
      : undefined;
  const activeCourseStats = activeCourse
    ? courseStats.get(activeCourse.code.toUpperCase())
    : undefined;
  const activeCourseDefault =
    filter !== 'all' && filter !== 'recent' ? filter : undefined;
  const showWorkspaceChrome =
    isCloudConnected ||
    isDemoSession ||
    notes.length > 0 ||
    courses.length > 0 ||
    Boolean(searchQuery.trim()) ||
    filter !== 'all';

  return (
    <div
      className={`${
        showWorkspaceChrome ? 'max-w-7xl' : 'max-w-5xl'
      } mx-auto w-full px-4 sm:px-6 py-6 sm:py-8`}
    >
      <div
        className={
          showWorkspaceChrome
            ? 'grid grid-cols-1 lg:grid-cols-12 gap-6 items-start'
            : 'space-y-6'
        }
      >
        {/* Left Sidebar — Modular Private Vault Section */}
        {showWorkspaceChrome && (
        <aside className="lg:col-span-3 bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-5 lg:sticky lg:top-24">
          <div className="space-y-2">
            <div className="flex items-center justify-between px-2 text-xs font-semibold text-slate-500 dark:text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5" />
                <span>Private Vault</span>
              </span>
            </div>

            <div className="space-y-1">
              <button
                type="button"
                onClick={() => onFilterChange('all')}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                  filter === 'all'
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Files className="w-4 h-4 shrink-0" />
                  <span>All Notes</span>
                </span>
                <span className="text-xs font-mono tabular-nums opacity-75">{notes.length}</span>
              </button>

              <button
                type="button"
                onClick={() => onFilterChange('recent')}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                  filter === 'recent'
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Clock className="w-4 h-4 shrink-0" />
                  <span>Recent</span>
                </span>
                <span className="text-xs font-mono tabular-nums opacity-75">
                  {notes.filter((n) => n.createdAtMs >= recentThresholdMs).length || Math.min(notes.length, 6)}
                </span>
              </button>
            </div>
          </div>

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
            <span className="block px-2 text-xs font-semibold text-slate-500 dark:text-slate-400">
              Semester Tools
            </span>
            <button
              type="button"
              onClick={() => onOpenFlashcards(activeCourseDefault)}
              className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-2.5">
                <Layers className="w-4 h-4 text-amber-500 shrink-0" />
                <span>Flashcards</span>
              </span>
              <span
                className={`text-xs font-mono tabular-nums ${
                  totalDueFlashcards > 0
                    ? 'text-amber-600 dark:text-amber-400 font-semibold'
                    : 'text-slate-400'
                }`}
              >
                {totalDueFlashcards > 0 ? `${totalDueFlashcards} due` : flashcards.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => onOpenGradebook(activeCourseDefault)}
              className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-2.5">
                <GraduationCap className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                <span>Course Gradebook</span>
              </span>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                {assessments.length}
              </span>
            </button>
          </div>

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between px-2 mb-2.5">
              <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                Course Folders
              </span>
              <button
                type="button"
                onClick={() => onOpenUpload()}
                className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
              >
                + Add Note
              </button>
            </div>

            {courses.length === 0 ? (
              <p className="px-2 py-2 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                No course folders yet. Upload a lecture note to create your first private course.
              </p>
            ) : (
              <div className="space-y-1.5">
                {courses.map((course) => {
                  const stats = courseStats.get(course.code.toUpperCase()) || {
                    total: 0,
                    mastered: 0,
                    pct: 0,
                    notes: [],
                    dueCards: 0,
                    totalCards: 0,
                    currentAvg: null,
                  };
                  const isSelected = filter.toUpperCase() === course.code.toUpperCase();
                  const isCopied = copiedCourseCode === course.code.toUpperCase();
                  const isSharing = sharingCourseCode === course.code.toUpperCase();

                  return (
                    <div
                      key={course.id}
                      className={`rounded-lg transition-colors ${
                        isSelected
                          ? 'bg-blue-50 dark:bg-blue-950/50'
                          : 'hover:bg-slate-100 dark:hover:bg-slate-800/60'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1 px-2.5 py-2">
                        <button
                          type="button"
                          onClick={() => onFilterChange(course.code)}
                          className={`flex-1 min-w-0 flex items-center gap-2.5 text-left cursor-pointer ${
                            isSelected
                              ? 'text-blue-700 dark:text-blue-300 font-medium'
                              : 'text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          <span
                            className="w-2.5 h-2.5 rounded-xs shrink-0"
                            style={{ backgroundColor: course.color }}
                          />
                          <span className="truncate flex-1">
                            <span className="font-mono text-xs font-semibold block">
                              {course.code}
                            </span>
                            {course.name && course.name !== course.code && (
                              <span className="text-[11px] text-slate-500 dark:text-slate-400 block truncate">
                                {course.name}
                              </span>
                            )}
                          </span>
                        </button>

                        <div className="flex items-center gap-1 shrink-0">
                          <span className="text-[11px] font-mono tabular-nums text-slate-400">
                            {stats.mastered}/{stats.total}
                          </span>
                          <button
                            type="button"
                            disabled={isSharing}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleShareCourseLink(course);
                            }}
                            title={isCopied ? 'Course link copied!' : `Share ${course.code} course link`}
                            aria-label={`Share ${course.code} course link`}
                            className="p-1 rounded text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-white/70 dark:hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                          >
                            {isSharing ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-500" />
                            ) : isCopied ? (
                              <Check className="w-3.5 h-3.5 text-emerald-500" />
                            ) : (
                              <Share2 className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </div>

                      <div className="px-2.5 pb-2">
                        <div className="h-1 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                          <div
                            className="h-full bg-emerald-500 transition-all duration-300"
                            style={{ width: `${stats.pct}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </aside>
        )}

        {/* Main Library Column */}
        <section className={showWorkspaceChrome ? 'lg:col-span-9 space-y-5' : 'space-y-5'}>
          {/* Search + Filter + Quick Upload Toolbar */}
          {showWorkspaceChrome && (
          <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search your private notes by title, course code, or topic..."
                className="w-full pl-10 pr-9 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-[#2563EB]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <div className="inline-flex p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => onFilterChange('all')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    filter === 'all'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  All Notes
                </button>
                <button
                  type="button"
                  onClick={() => onFilterChange('recent')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    filter === 'recent'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  Recent
                </button>
              </div>

              <button
                type="button"
                onClick={() => onOpenUpload(activeCourseDefault)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs sm:text-sm font-medium bg-blue-600 text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Upload Note</span>
              </button>
            </div>
          </div>
          )}

          {actionError && (
            <div
              role="alert"
              className="px-4 py-2.5 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-3"
            >
              <span>{actionError}</span>
              <button
                type="button"
                onClick={() => setActionError(null)}
                className="underline shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Course Readiness & Course Rep 1-Link Share Header */}
          {activeCourse && activeCourseStats ? (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2.5 text-xs text-slate-500 dark:text-slate-400 mb-1">
                    <span
                      className="w-2.5 h-2.5 rounded-xs shrink-0"
                      style={{ backgroundColor: activeCourse.color }}
                    />
                    <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                      {activeCourse.code}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {activeCourseStats.total} {activeCourseStats.total === 1 ? 'note' : 'notes'}
                    </span>
                  </div>
                  <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 truncate">
                    {activeCourse.name && activeCourse.name !== activeCourse.code
                      ? activeCourse.name
                      : `${activeCourse.code} Course Folder`}
                  </h2>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onOpenFlashcards(activeCourse.code)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Layers className="w-3.5 h-3.5 text-amber-500" />
                    <span>
                      Flashcards{activeCourseStats.dueCards > 0 ? ` (${activeCourseStats.dueCards} due)` : ''}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onOpenGradebook(activeCourse.code)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <GraduationCap className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                    <span>
                      Gradebook{activeCourseStats.currentAvg !== null ? ` (${activeCourseStats.currentAvg.toFixed(1)}%)` : ''}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={sharingCourseCode === activeCourse.code.toUpperCase()}
                    onClick={() => void handleShareCourseLink(activeCourse)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {sharingCourseCode === activeCourse.code.toUpperCase() ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-500" />
                        <span>Sharing...</span>
                      </>
                    ) : copiedCourseCode === activeCourse.code.toUpperCase() ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-500" />
                        <span className="text-emerald-600 dark:text-emerald-400">Course Link Copied</span>
                      </>
                    ) : (
                      <>
                        <Share2 className="w-3.5 h-3.5" />
                        <span>Share Course Link</span>
                      </>
                    )}
                  </button>

                  {activeCourseStats.total > 0 && (
                    <button
                      type="button"
                      disabled={!isOnline}
                      onClick={() => onExamCramCourse(activeCourse.code)}
                      title={!isOnline ? 'Connect to internet to use Exam Cram AI' : undefined}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <Layers className="w-3.5 h-3.5" />
                      <span>Exam Cram All Notes</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    Course Readiness Progress
                  </span>
                  <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    {activeCourseStats.mastered} / {activeCourseStats.total} notes mastered ({activeCourseStats.pct}%)
                  </span>
                </div>
                <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-emerald-500 transition-all duration-300"
                    style={{ width: `${activeCourseStats.pct}%` }}
                  />
                </div>
              </div>
            </div>
          ) : (
            courses.length > 0 &&
            !searchQuery && (
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
                {courses.map((course) => {
                  const stats = courseStats.get(course.code.toUpperCase()) || {
                    total: 0,
                    mastered: 0,
                    pct: 0,
                    notes: [],
                    dueCards: 0,
                    totalCards: 0,
                    currentAvg: null,
                  };
                  const isCopied = copiedCourseCode === course.code.toUpperCase();
                  const isSharing = sharingCourseCode === course.code.toUpperCase();

                  return (
                    <div
                      key={course.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => onFilterChange(course.code)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onFilterChange(course.code);
                        }
                      }}
                      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 rounded-xl p-4 space-y-3 cursor-pointer transition-colors"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 text-xs">
                            <span
                              className="w-2 h-2 rounded-xs shrink-0"
                              style={{ backgroundColor: course.color }}
                            />
                            <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                              {course.code}
                            </span>
                            <span className="text-slate-400 font-mono tabular-nums">
                              · {stats.total} {stats.total === 1 ? 'note' : 'notes'}
                            </span>
                          </div>
                          <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                            {course.name && course.name !== course.code
                              ? course.name
                              : 'Course Folder'}
                          </p>
                        </div>

                        <button
                          type="button"
                          disabled={isSharing}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleShareCourseLink(course);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          {isSharing ? (
                            <>
                              <Loader2 className="w-3 h-3 animate-spin text-blue-500" />
                              <span>Sharing...</span>
                            </>
                          ) : isCopied ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-500" />
                              <span className="text-emerald-600 dark:text-emerald-400">Copied</span>
                            </>
                          ) : (
                            <>
                              <Share2 className="w-3 h-3" />
                              <span>Share Course Link</span>
                            </>
                          )}
                        </button>
                      </div>

                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                          <span>
                            {stats.currentAvg !== null
                              ? `Grade: ${stats.currentAvg.toFixed(1)}%`
                              : 'Readiness'}
                          </span>
                          <span className="font-mono tabular-nums">
                            {stats.mastered}/{stats.total} mastered · {stats.pct}%
                            {stats.dueCards > 0 ? ` · ${stats.dueCards} due` : ''}
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                          <div
                            className="h-full bg-emerald-500 transition-all duration-300"
                            style={{ width: `${stats.pct}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          )}

          {/* Notes Grid or Clean Crawl-Ready Landing / Empty State */}
          {filteredNotes.length === 0 ? (
            notes.length === 0 && !searchQuery && filter === 'all' ? (
              <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl p-8 sm:p-10 space-y-8">
                <div className="text-center max-w-2xl mx-auto space-y-3">
                  <div className="mx-auto w-11 h-11 rounded-lg bg-[#2563EB]/15 border border-[#2563EB]/30 flex items-center justify-center">
                    <BookOpen className="w-5 h-5 text-[#2563EB] dark:text-blue-400" />
                  </div>
                  <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-slate-100 text-balance">
                    KlasVault
                  </h1>
                  <p className="text-sm sm:text-base font-medium text-[#2563EB] dark:text-blue-400 text-balance">
                    AI-Powered Study Vault for University Course Handouts, Flashcards &amp; Practice Quizzes
                  </p>
                  <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                    Organize university course handouts (PDF, DOCX, PPTX), generate AI flashcards, 5-question practice quizzes, and study plans on KlasVault—built for fast exam revision both online and offline.
                  </p>

                  <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                    {!isCloudConnected && (
                      <button
                        type="button"
                        onClick={onConnectCloud}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg bg-[#2563EB] text-white hover:bg-blue-700 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <Cloud className="w-4 h-4 shrink-0" />
                        <span>Sign In / Get Started</span>
                      </button>
                    )}
                    {!isCloudConnected && !isDemoSession && onStartDemoSession && (
                      <button
                        type="button"
                        onClick={onStartDemoSession}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <Sparkles className="w-4 h-4 text-[#2563EB] dark:text-blue-400 shrink-0" />
                        <span>Demo / Guest Mode</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onOpenUpload(activeCourseDefault)}
                      className={`inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                        isCloudConnected || isDemoSession
                          ? 'bg-[#2563EB] text-white hover:bg-blue-700'
                          : 'border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      <Plus className="w-4 h-4 shrink-0" />
                      <span>Upload Lecture Note</span>
                    </button>
                    <button
                      type="button"
                      disabled={sharingApp}
                      onClick={() => void handleShareAppLink()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
                    >
                      {sharingApp ? (
                        <Loader2 className="w-4 h-4 animate-spin text-blue-500 shrink-0" />
                      ) : copiedAppLink ? (
                        <Check className="w-4 h-4 text-emerald-500 shrink-0" />
                      ) : (
                        <Share2 className="w-4 h-4 shrink-0" />
                      )}
                      <span>{copiedAppLink ? 'Link Copied' : 'Share Link'}</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-6 border-t border-slate-200 dark:border-slate-800 text-left">
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] p-4 space-y-1.5">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      PDF/DOCX/PPTX Handout Vault
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                      Save PDFs, Word documents (.docx), PowerPoint lecture decks (.pptx), and whiteboard photos sorted neatly by course code.
                    </p>
                  </div>

                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] p-4 space-y-1.5">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      5-Q AI Quiz Generator
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                      Turn lecture notes into exam-style 5-question practice quizzes and step-by-step Quant Lab calculations with instant feedback.
                    </p>
                  </div>

                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] p-4 space-y-1.5">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Smart Flashcards
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                      Review spaced-repetition flashcards, ask AI questions grounded in your attached handouts, and run Exam Cram across course folders.
                    </p>
                  </div>

                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] p-4 space-y-1.5">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Offline-Ready Study Planner
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                      Cache saved lecture files, flashcards, and quizzes on your phone for studying without mobile data, plus track deadlines and GPA.
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-12 text-center">
                <div className="mx-auto w-11 h-11 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center mb-4">
                  <BookOpen className="w-5 h-5 text-slate-500 dark:text-slate-400" />
                </div>
                <h1 className="text-base font-semibold text-slate-900 dark:text-slate-100 mb-1">
                  No matching lecture notes found
                </h1>
                <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto mb-5">
                  Try clearing your search query or upload a new lecture note to this course folder.
                </p>
                <div className="flex flex-wrap items-center justify-center gap-3">
                  {(searchQuery || filter !== 'all') && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        onFilterChange('all');
                      }}
                      className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      Show All Notes
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenUpload(activeCourseDefault)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Upload Lecture Note</span>
                  </button>
                </div>
              </div>
            )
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
                const hasCachedQuant = Boolean(cachedQuantNoteIds?.has(note.id));
                const canOpenQuiz = isOnline || hasCachedQuiz;
                const canOpenQuant = isOnline || hasCachedQuant;

                return (
                  <article
                    key={note.id}
                    onClick={() => {
                      if (!isConfirming) onOpenReader(note);
                    }}
                    className="group bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 rounded-xl p-5 flex flex-col justify-between transition-colors cursor-pointer"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-3 mb-3">
                        <div className="flex items-center gap-2 min-w-0 flex-wrap">
                          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-xs font-mono font-semibold bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 shrink-0">
                            <span
                              className="w-1.5 h-1.5 rounded-xs"
                              style={{ backgroundColor: course?.color || '#2563EB' }}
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

                          {isOfflineReady && (
                            <span
                              title="Original file saved locally on this device for offline access"
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              <span>Offline Ready</span>
                            </span>
                          )}

                          <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 truncate">
                            {formatDateMs(note.createdAtMs)} · {formatBytes(note.fileSize)}
                            {slideCount !== null
                              ? ` · ${slideCount} ${slideCount === 1 ? 'slide' : 'slides'}`
                              : ''}
                          </span>

                          {isCloudConnected && (note.fileChunkCount || note.storagePath) && (
                            <span
                              title="Original file synced across devices"
                              className="inline-flex items-center text-emerald-500 shrink-0"
                            >
                              <Cloud className="w-3.5 h-3.5" />
                            </span>
                          )}
                        </div>

                        <div
                          className="flex items-center gap-1 shrink-0"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {!isOfflineReady && isCloudConnected && (note.storagePath || note.fileChunkCount) && (
                            <button
                              type="button"
                              disabled={!isOnline || cachingNoteId === note.id}
                              onClick={() => void handleSaveOffline(note)}
                              aria-label={`Save ${note.fileName} for offline reading`}
                              title={isOnline ? 'Save file for offline use' : 'Connect to internet to cache this file'}
                              className="p-1.5 rounded-md text-slate-400 hover:text-emerald-500 hover:bg-emerald-500/10 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                            >
                              {cachingNoteId === note.id ? (
                                <Loader2 className="w-4 h-4 animate-spin text-emerald-500" />
                              ) : (
                                <HardDriveDownload className="w-4 h-4" />
                              )}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={downloadingNoteId === note.id}
                            onClick={() => void handleDirectDownload(note)}
                            aria-label={`Download ${note.fileName}`}
                            title={isOfflineReady ? 'Download from offline device storage' : 'Download original'}
                            className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                          >
                            {downloadingNoteId === note.id ? (
                              <Loader2 className="w-4 h-4 animate-spin text-blue-500" />
                            ) : (
                              <Download className="w-4 h-4" />
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={deletingNoteId === note.id}
                            onClick={() =>
                              setConfirmDeleteId((prev) => (prev === note.id ? null : note.id))
                            }
                            aria-label={`Delete ${note.title}`}
                            title="Delete note"
                            className="p-1.5 rounded-md text-slate-400 hover:text-red-500 hover:bg-red-500/10 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {isConfirming && (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="mb-3 p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 flex items-center justify-between gap-2"
                        >
                          <span className="text-xs font-medium text-red-700 dark:text-red-300">
                            Remove this note from your private vault?
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={deletingNoteId === note.id}
                              onClick={() => setConfirmDeleteId(null)}
                              className="px-2.5 py-1 text-xs rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 disabled:opacity-50 cursor-pointer"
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
                                    onNotify?.(`Removed "${note.title}" from your vault.`, 'info');
                                  })
                                  .catch((err) => {
                                    const message =
                                      formatExactError(err) || 'Unable to delete this note right now.';
                                    setActionError(message);
                                    onNotify?.(message, 'error');
                                  })
                                  .finally(() => {
                                    setDeletingNoteId((prev) => (prev === note.id ? null : prev));
                                  });
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                            >
                              {deletingNoteId === note.id && (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              )}
                              <span>{deletingNoteId === note.id ? 'Removing...' : 'Remove'}</span>
                            </button>
                          </div>
                        </div>
                      )}

                      <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 leading-snug mb-1.5 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors">
                        {note.title}
                      </h3>

                      <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 mb-3">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {note.mimeType.startsWith('image/') ? (
                            <ImageIcon className="w-3.5 h-3.5 shrink-0" />
                          ) : (
                            <FileText className="w-3.5 h-3.5 shrink-0" />
                          )}
                          <span className="truncate">{note.fileName}</span>
                        </div>
                        {note.personalNotes?.trim() && (
                          <span
                            title="Includes your personal margin notes"
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-600 dark:text-amber-400 shrink-0"
                          >
                            <StickyNote className="w-3 h-3" />
                            <span>Margin notes</span>
                          </span>
                        )}
                      </div>

                      <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed line-clamp-3 mb-3">
                        {excerpt || 'Open note to read or ask AI questions.'}
                      </p>

                      {note.topics.length > 0 && (
                        <p className="text-xs text-slate-500 dark:text-slate-400 truncate mb-4">
                          {note.topics.slice(0, 4).join(' · ')}
                        </p>
                      )}
                    </div>

                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="pt-3 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={!canOpenQuant}
                          onClick={() => onOpenPractice(note, 'quant')}
                          title={
                            !canOpenQuant
                              ? 'Connect to internet to generate practice calculations'
                              : hasCachedQuant && !isOnline
                              ? 'Open cached practice calculation offline'
                              : undefined
                          }
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Calculator className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                          <span>Practice Calculations</span>
                        </button>
                        <button
                          type="button"
                          disabled={!canOpenQuiz}
                          onClick={() => onOpenPractice(note, 'quiz')}
                          title={
                            !canOpenQuiz
                              ? 'Connect to internet to generate a new 5-Q quiz'
                              : hasCachedQuiz && !isOnline
                              ? 'Open cached 5-Q quiz offline'
                              : undefined
                          }
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Award className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                          <span>5-Q Quiz{hasCachedQuiz && !isOnline ? ' (Cached)' : ''}</span>
                        </button>
                      </div>

                      <button
                        type="button"
                        disabled={!isOnline}
                        onClick={() => onAskAIWithNote(note)}
                        title={!isOnline ? 'Connect to internet to use Ask AI' : undefined}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/60 disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <MessageSquareText className="w-3.5 h-3.5" />
                        <span>Ask AI</span>
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
