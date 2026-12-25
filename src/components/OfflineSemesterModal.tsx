import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Award,
  BookOpen,
  CheckCircle2,
  Cloud,
  CloudOff,
  Download,
  HardDrive,
  Layers,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  computeAcademicIntelligence,
  type RevisionRecommendation,
} from '../lib/academicIntelligence';
import {
  getDeviceStorageEstimate,
  type DataSaverSettings,
  type DeviceStorageEstimate,
  type NetworkConnectionSnapshot,
} from '../lib/connectivity';
import { formatExactError } from '../lib/firebase';
import {
  clearOfflineFileCache,
  formatOfflineSizeMb,
  getCachedQuiz,
  getCachedStudyPack,
  getOfflineCacheStats,
  removeNotesOfflineCache,
  saveCachedQuiz,
  saveCachedStudyPack,
  type OfflineCacheStats,
} from '../lib/offlineFiles';
import {
  generateQuizViaApi,
  generateStudyPackViaApi,
  resolveNoteBlob,
} from '../lib/vaultService';
import {
  composeNoteContentWithBreakdown,
  splitNoteBreakdownAndText,
  type CourseFolder,
  type Flashcard,
  type LectureNote,
  type QuizResultRecord,
  type StudyTodoItem,
} from '../types/vault';
import type { StudyViewerTab } from './DocumentReaderModal';

export type OfflineModalTab = 'semester' | 'insights' | 'datasaver';

interface OfflineSemesterModalProps {
  open: boolean;
  initialTab?: OfflineModalTab;
  storageUserId: string;
  isCloudConnected: boolean;
  network: NetworkConnectionSnapshot;
  dataSaver: DataSaverSettings;
  onUpdateDataSaver: (next: DataSaverSettings) => void;
  courses: CourseFolder[];
  notes: LectureNote[];
  quizResults: QuizResultRecord[];
  flashcards: Flashcard[];
  todos: StudyTodoItem[];
  offlineNoteIds: Set<string>;
  cachedQuizNoteIds: Set<string>;
  pendingSyncCount: number;
  syncingNow: boolean;
  onSyncNow: () => Promise<void>;
  onRefreshCacheState: () => Promise<void>;
  onNoteContentHydrated: (note: LectureNote, nextContentText: string) => void;
  onOpenNote: (note: LectureNote, tab?: StudyViewerTab) => void;
  onOpenFlashcards: (courseCode?: string) => void;
  onOpenPlanner: () => void;
  onNotify: (message: string, variant?: 'success' | 'info' | 'error') => void;
  onClose: () => void;
}

interface CourseDownloadSummary {
  courseCode: string;
  courseName: string;
  color: string;
  notes: LectureNote[];
  cachedFileCount: number;
  cachedQuizCount: number;
  cachedPackCount: number;
  estimatedMissingBytes: number;
  estimatedTotalBytes: number;
}

export function OfflineSemesterModal({
  open,
  initialTab = 'semester',
  storageUserId,
  isCloudConnected,
  network,
  dataSaver,
  onUpdateDataSaver,
  courses,
  notes,
  quizResults,
  flashcards,
  todos,
  offlineNoteIds,
  cachedQuizNoteIds,
  pendingSyncCount,
  syncingNow,
  onSyncNow,
  onRefreshCacheState,
  onNoteContentHydrated,
  onOpenNote,
  onOpenFlashcards,
  onOpenPlanner,
  onNotify,
  onClose,
}: OfflineSemesterModalProps) {
  const [tab, setTab] = useState<OfflineModalTab>(initialTab);
  const [selectedCourses, setSelectedCourses] = useState<Set<string>>(() => new Set());
  const [includeMissingQuizzes, setIncludeMissingQuizzes] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const [paused, setPaused] = useState(false);
  const [progressDone, setProgressDone] = useState(0);
  const [progressTotal, setProgressTotal] = useState(0);
  const [currentItemLabel, setCurrentItemLabel] = useState('');
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [allowCellularOverride, setAllowCellularOverride] = useState(false);
  const [storageEstimate, setStorageEstimate] = useState<DeviceStorageEstimate>({
    supported: false,
    usageBytes: 0,
    quotaBytes: 0,
    availableBytes: 0,
  });
  const [cacheStats, setCacheStats] = useState<OfflineCacheStats>({
    fileCount: 0,
    totalBytes: 0,
    noteIds: [],
  });
  const [clearingCourse, setClearingCourse] = useState<string | null>(null);

  const pausedRef = useRef(false);
  const cancelledRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setDownloadError(null);
    setAllowCellularOverride(false);
    void getDeviceStorageEstimate().then(setStorageEstimate);
    void getOfflineCacheStats(storageUserId).then(setCacheStats);
  }, [open, initialTab, storageUserId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !downloading) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, downloading, onClose]);

  const courseSummaries = useMemo<CourseDownloadSummary[]>(() => {
    const byCode = new Map<string, CourseFolder>();
    for (const c of courses) byCode.set(c.code.toUpperCase(), c);

    const grouped = new Map<string, LectureNote[]>();
    for (const note of notes) {
      const code = (note.courseCode || 'GENERAL').toUpperCase();
      const arr = grouped.get(code) || [];
      arr.push(note);
      grouped.set(code, arr);
    }

    return Array.from(grouped.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([code, courseNotes]) => {
        const folder = byCode.get(code);
        let cachedFileCount = 0;
        let cachedQuizCount = 0;
        let cachedPackCount = 0;
        let estimatedMissingBytes = 0;
        let estimatedTotalBytes = 0;

        for (const n of courseNotes) {
          const isFileCached = offlineNoteIds.has(n.id);
          const hasQuiz =
            cachedQuizNoteIds.has(n.id) || Boolean(getCachedQuiz(storageUserId, n.id));
          const hasPack = Boolean(getCachedStudyPack(storageUserId, n.id)?.examBreakdown);
          const approxNoteBytes = Math.max(24_000, n.fileSize || 48_000);
          estimatedTotalBytes += approxNoteBytes + 32_000;

          if (isFileCached) cachedFileCount++;
          else estimatedMissingBytes += approxNoteBytes;

          if (hasQuiz) cachedQuizCount++;
          else estimatedMissingBytes += 16_000;

          if (hasPack) cachedPackCount++;
          else estimatedMissingBytes += 16_000;
        }

        return {
          courseCode: code,
          courseName: folder?.name || code,
          color: folder?.color || '#2563EB',
          notes: courseNotes,
          cachedFileCount,
          cachedQuizCount,
          cachedPackCount,
          estimatedMissingBytes,
          estimatedTotalBytes,
        };
      });
  }, [courses, notes, offlineNoteIds, cachedQuizNoteIds, storageUserId]);

  // Select courses with un-cached content by default when modal opens
  useEffect(() => {
    if (!open || courseSummaries.length === 0) return;
    setSelectedCourses((prev) => {
      if (prev.size > 0) return prev;
      return new Set(courseSummaries.map((c) => c.courseCode));
    });
  }, [open, courseSummaries]);

  const intelligence = useMemo(
    () =>
      computeAcademicIntelligence({
        courses,
        notes,
        quizResults,
        flashcards,
        todos,
      }),
    [courses, notes, quizResults, flashcards, todos]
  );

  if (!open) return null;

  const selectedSummaries = courseSummaries.filter((c) => selectedCourses.has(c.courseCode));
  const selectedNotes = selectedSummaries.flatMap((c) => c.notes);
  const estimatedBytesSelected = selectedSummaries.reduce(
    (acc, c) => acc + c.estimatedMissingBytes,
    0
  );
  const blockedByWifiRule =
    dataSaver.wifiOnlyDownloads && network.isCellularLikely && !allowCellularOverride;
  const lowStorageRisk =
    storageEstimate.supported &&
    storageEstimate.availableBytes > 0 &&
    estimatedBytesSelected > storageEstimate.availableBytes * 0.85;

  const waitWhilePaused = async (): Promise<boolean> => {
    while (pausedRef.current && !cancelledRef.current) {
      await new Promise((r) => setTimeout(r, 250));
    }
    return !cancelledRef.current;
  };

  const handleStartSemesterDownload = async () => {
    if (downloading || selectedNotes.length === 0) return;
    if (!network.isOnline) {
      setDownloadError('Connect to the internet first to download missing materials for offline use.');
      return;
    }
    if (blockedByWifiRule) {
      setDownloadError(
        'Wi-Fi-only download protection is enabled. Connect to Wi-Fi or tap "Download on Cellular Anyway" below.'
      );
      return;
    }
    if (lowStorageRisk) {
      setDownloadError(
        'Selected download exceeds available browser storage. Deselect a course or clear old offline files first.'
      );
      return;
    }

    setDownloading(true);
    setPaused(false);
    pausedRef.current = false;
    cancelledRef.current = false;
    setDownloadError(null);
    setProgressDone(0);
    setProgressTotal(selectedNotes.length);

    let completedCount = 0;
    let errorCount = 0;

    try {
      for (const note of selectedNotes) {
        if (cancelledRef.current) break;
        const canContinue = await waitWhilePaused();
        if (!canContinue) break;

        setCurrentItemLabel(`${note.courseCode} · ${note.title}`);

        try {
          // 1. Cache original handout file locally if stored in cloud
          if (!offlineNoteIds.has(note.id) && (note.storagePath || note.fileChunkCount)) {
            await resolveNoteBlob(storageUserId, isCloudConnected, note);
          }

          const { examBreakdown, handoutText } = splitNoteBreakdownAndText(note.contentText || '');
          const cleanSourceText = (handoutText || note.contentText || '').trim();
          const existingPack = getCachedStudyPack(storageUserId, note.id);
          const existingQuiz = getCachedQuiz(storageUserId, note.id);

          // 2. Cache study pack / quiz if requested and not yet cached
          if (
            includeMissingQuizzes &&
            cleanSourceText.length >= 25 &&
            (!existingPack?.examBreakdown || !existingQuiz)
          ) {
            if (!existingPack?.examBreakdown) {
              const pack = await generateStudyPackViaApi({
                noteId: note.id,
                courseCode: note.courseCode,
                fileName: note.fileName,
                mimeType: note.mimeType,
                title: note.title,
                contentText: cleanSourceText.slice(0, 50_000),
              });
              saveCachedStudyPack(storageUserId, note.id, {
                title: pack.title || note.title,
                courseCode: note.courseCode,
                examBreakdown: pack.examBreakdown || examBreakdown,
                topics: pack.topics?.length ? pack.topics : note.topics,
                flashcards: pack.flashcards || [],
                quiz: pack.quiz || existingQuiz || { questions: [] },
              });
              if (pack.examBreakdown && !examBreakdown) {
                const updatedText = composeNoteContentWithBreakdown(
                  pack.examBreakdown,
                  cleanSourceText
                );
                onNoteContentHydrated(note, updatedText);
              }
            } else if (!existingQuiz) {
              const quiz = await generateQuizViaApi({
                noteId: note.id,
                courseCode: note.courseCode,
                fileName: note.fileName,
                mimeType: note.mimeType,
                title: note.title,
                contentText: cleanSourceText.slice(0, 50_000),
              });
              saveCachedQuiz(storageUserId, note.id, quiz);
            }
          }
        } catch (err) {
          errorCount++;
          if (!navigator.onLine) {
            setDownloadError('Internet connection dropped during download. Progress so far was saved.');
            break;
          }
          console.warn('Download My Semester item error:', err);
        }

        completedCount++;
        setProgressDone(completedCount);
      }

      await onRefreshCacheState();
      const updatedStats = await getOfflineCacheStats(storageUserId);
      setCacheStats(updatedStats);
      void getDeviceStorageEstimate().then(setStorageEstimate);

      if (cancelledRef.current) {
        onNotify(`Download paused/cancelled (${completedCount}/${selectedNotes.length} checked).`, 'info');
      } else if (errorCount === 0) {
        onNotify(
          `Semester pack ready offline (${completedCount} ${
            completedCount === 1 ? 'handout' : 'handouts'
          }).`,
          'success'
        );
      } else {
        onNotify(
          `Saved ${completedCount - errorCount} items offline; ${errorCount} skipped due to connection/AI limit.`,
          'info'
        );
      }
    } catch (err) {
      setDownloadError(formatExactError(err) || 'Download could not complete.');
    } finally {
      setDownloading(false);
      setPaused(false);
      pausedRef.current = false;
      setCurrentItemLabel('');
    }
  };

  const handleRemoveCourseCache = async (summary: CourseDownloadSummary) => {
    setClearingCourse(summary.courseCode);
    try {
      await removeNotesOfflineCache(
        storageUserId,
        summary.notes.map((n) => n.id)
      );
      await onRefreshCacheState();
      setCacheStats(await getOfflineCacheStats(storageUserId));
      void getDeviceStorageEstimate().then(setStorageEstimate);
      onNotify(`Removed offline files for ${summary.courseCode}. Cloud notes remain safe.`, 'info');
    } finally {
      setClearingCourse(null);
    }
  };

  const handleRecommendationClick = (rec: RevisionRecommendation) => {
    if (rec.kind === 'retake_quiz' || rec.kind === 'first_quiz') {
      if (rec.note) {
        onClose();
        onOpenNote(rec.note, 'quiz');
      }
      return;
    }
    if (rec.kind === 'review_flashcards') {
      onClose();
      onOpenFlashcards(rec.courseCode);
      return;
    }
    onClose();
    onOpenPlanner();
  };

  const toggleCourseSelection = (code: string) => {
    setSelectedCourses((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="offline-semester-title"
      onClick={() => {
        if (!downloading) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-3xl h-[92dvh] sm:h-auto sm:max-h-[90vh] bg-white dark:bg-[#111827] border-0 sm:border border-slate-200 dark:border-slate-800 rounded-t-2xl sm:rounded-xl shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 mb-0.5">
              {network.tier === 'offline' ? (
                <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 font-medium">
                  <WifiOff className="w-3.5 h-3.5 shrink-0" />
                  <span>Offline Mode</span>
                </span>
              ) : network.tier === 'limited' ? (
                <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 font-medium">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>Limited Connection</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                  <Wifi className="w-3.5 h-3.5 shrink-0" />
                  <span>Connected</span>
                </span>
              )}
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {formatOfflineSizeMb(cacheStats.totalBytes)} cached
              </span>
            </div>
            <h2
              id="offline-semester-title"
              className="text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100 truncate"
            >
              Offline Vault &amp; Academic Insights
            </h2>
          </div>

          <button
            type="button"
            disabled={downloading}
            onClick={onClose}
            aria-label="Close Offline Vault modal"
            className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Bar */}
        <div className="px-4 sm:px-6 pt-3 pb-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] shrink-0">
          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-200/70 dark:bg-[#111827] border border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setTab('semester')}
              className={`min-h-[44px] px-2 sm:px-3 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                tab === 'semester'
                  ? 'bg-[#2563EB] text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              Download Semester
            </button>
            <button
              type="button"
              onClick={() => setTab('insights')}
              className={`min-h-[44px] px-2 sm:px-3 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                tab === 'insights'
                  ? 'bg-[#2563EB] text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              Academic Insights
            </button>
            <button
              type="button"
              onClick={() => setTab('datasaver')}
              className={`min-h-[44px] px-2 sm:px-3 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                tab === 'datasaver'
                  ? 'bg-[#2563EB] text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              Data Saver &amp; Sync{pendingSyncCount > 0 ? ` (${pendingSyncCount})` : ''}
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 space-y-5">
          {tab === 'semester' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Download My Semester
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Prepare selected courses so handouts, exam breakdowns, flashcards, and 5-Q quizzes open with zero internet.
                  </p>
                </div>

                {courseSummaries.length > 0 && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={downloading}
                      onClick={() =>
                        setSelectedCourses(new Set(courseSummaries.map((c) => c.courseCode)))
                      }
                      className="min-h-[40px] px-3 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      Select All
                    </button>
                    <button
                      type="button"
                      disabled={downloading}
                      onClick={() => setSelectedCourses(new Set())}
                      className="min-h-[40px] px-3 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                )}
              </div>

              {courseSummaries.length === 0 ? (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] p-6 text-center space-y-2">
                  <BookOpen className="w-6 h-6 text-slate-400 mx-auto" />
                  <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                    No course handouts saved yet
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Drop a PDF, DOCX, or PPTX lecture handout first, then manage semester downloads here.
                  </p>
                </div>
              ) : (
                <>
                  <div className="space-y-2.5">
                    {courseSummaries.map((c) => {
                      const isSelected = selectedCourses.has(c.courseCode);
                      const allCached =
                        c.cachedQuizCount === c.notes.length &&
                        c.cachedPackCount === c.notes.length;

                      return (
                        <div
                          key={c.courseCode}
                          className={`rounded-xl border p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors ${
                            isSelected
                              ? 'border-[#2563EB]/60 bg-blue-50/40 dark:bg-blue-950/20'
                              : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120]'
                          }`}
                        >
                          <label className="flex items-start gap-3 cursor-pointer flex-1 min-w-0">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              disabled={downloading}
                              onChange={() => toggleCourseSelection(c.courseCode)}
                              className="mt-1 w-4 h-4 accent-[#2563EB] cursor-pointer shrink-0"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className="w-2 h-2 rounded-xs shrink-0"
                                  style={{ backgroundColor: c.color }}
                                />
                                <span className="text-sm font-semibold font-mono text-slate-900 dark:text-slate-100">
                                  {c.courseCode}
                                </span>
                                <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                                  {c.notes.length} {c.notes.length === 1 ? 'handout' : 'handouts'}
                                </span>
                                {allCached && (
                                  <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                    <span>Offline Ready</span>
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-mono tabular-nums">
                                Breakdowns: {c.cachedPackCount}/{c.notes.length} · Quizzes:{' '}
                                {c.cachedQuizCount}/{c.notes.length} · Est. remaining:{' '}
                                {c.estimatedMissingBytes > 0
                                  ? formatOfflineSizeMb(c.estimatedMissingBytes)
                                  : '0 KB'}
                              </p>
                            </div>
                          </label>

                          <button
                            type="button"
                            disabled={downloading || clearingCourse === c.courseCode}
                            onClick={() => void handleRemoveCourseCache(c)}
                            className="min-h-[40px] px-3 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 hover:border-red-400/50 cursor-pointer inline-flex items-center gap-1.5 self-end sm:self-center shrink-0"
                          >
                            {clearingCourse === c.courseCode ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="w-3.5 h-3.5" />
                            )}
                            <span>Remove Offline</span>
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  {/* Controls & Estimates */}
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] p-4 space-y-3">
                    <label className="flex items-center justify-between gap-3 cursor-pointer">
                      <span className="text-xs sm:text-sm text-slate-700 dark:text-slate-200">
                        Generate &amp; cache missing 5-question quizzes and exam breakdowns
                      </span>
                      <input
                        type="checkbox"
                        checked={includeMissingQuizzes}
                        disabled={downloading}
                        onChange={(e) => setIncludeMissingQuizzes(e.target.checked)}
                        className="w-4 h-4 accent-[#2563EB] cursor-pointer shrink-0"
                      />
                    </label>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-200 dark:border-slate-800 font-mono tabular-nums">
                      <span>
                        Selected: {selectedSummaries.length} courses ({selectedNotes.length}{' '}
                        handouts)
                      </span>
                      <span>
                        Estimated download:{' '}
                        {estimatedBytesSelected > 0
                          ? formatOfflineSizeMb(estimatedBytesSelected)
                          : 'Already cached'}
                      </span>
                    </div>

                    {blockedByWifiRule && (
                      <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
                        <span>
                          Wi-Fi-only bulk downloads enabled. You appear to be on cellular data.
                        </span>
                        <button
                          type="button"
                          onClick={() => setAllowCellularOverride(true)}
                          className="min-h-[36px] px-3 rounded-lg bg-amber-600 text-white font-semibold cursor-pointer"
                        >
                          Allow This Download
                        </button>
                      </div>
                    )}

                    {downloading && (
                      <div className="space-y-2 pt-1">
                        <div className="flex items-center justify-between gap-2 text-xs font-mono tabular-nums text-slate-700 dark:text-slate-200">
                          <span className="truncate">{currentItemLabel || 'Preparing...'}</span>
                          <span>
                            {progressDone} / {progressTotal}
                          </span>
                        </div>
                        <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                          <div
                            className="h-full bg-[#2563EB] transition-all duration-200"
                            style={{
                              width: `${
                                progressTotal > 0 ? (progressDone / progressTotal) * 100 : 0
                              }%`,
                            }}
                          />
                        </div>
                      </div>
                    )}

                    {downloadError && (
                      <p
                        role="alert"
                        className="text-xs text-red-600 dark:text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2"
                      >
                        {downloadError}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                      {downloading ? (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              const next = !paused;
                              pausedRef.current = next;
                              setPaused(next);
                            }}
                            className="min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 cursor-pointer"
                          >
                            {paused ? (
                              <>
                                <Play className="w-3.5 h-3.5" />
                                <span>Resume</span>
                              </>
                            ) : (
                              <>
                                <Pause className="w-3.5 h-3.5" />
                                <span>Pause</span>
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              cancelledRef.current = true;
                              pausedRef.current = false;
                            }}
                            className="min-h-[44px] px-4 rounded-lg text-xs font-semibold bg-red-600 text-white hover:bg-red-700 cursor-pointer"
                          >
                            Stop
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={selectedNotes.length === 0 || !network.isOnline}
                          onClick={() => void handleStartSemesterDownload()}
                          className="min-h-[44px] inline-flex items-center gap-2 px-5 rounded-lg text-xs sm:text-sm font-semibold bg-[#2563EB] text-white hover:bg-blue-700 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <Download className="w-4 h-4 shrink-0" />
                          <span>Download Selected Courses</span>
                        </button>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'insights' && (
            <div className="space-y-5">
              {/* Real Activity Summary */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] p-3.5">
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">Quiz Accuracy</p>
                  <p className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                    {intelligence.overallAccuracyPercent !== null
                      ? `${intelligence.overallAccuracyPercent}%`
                      : '—'}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] p-3.5">
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">Mastered Notes</p>
                  <p className="text-xl font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400 mt-0.5">
                    {intelligence.masteredNotes} / {intelligence.totalNotes}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] p-3.5">
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">Quizzes Taken</p>
                  <p className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                    {intelligence.totalQuizAttempts}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] p-3.5">
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">Due Flashcards</p>
                  <p className="text-xl font-bold font-mono tabular-nums text-[#2563EB] dark:text-blue-400 mt-0.5">
                    {intelligence.totalDueFlashcards}
                  </p>
                </div>
              </div>

              {/* Recommended Actions Based Strictly on Student Evidence */}
              <div className="space-y-2.5">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Recommended Revision Actions
                </h3>
                {intelligence.recommendations.length === 0 ? (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] p-5 text-xs text-slate-500 dark:text-slate-400">
                    No weak spots flagged yet. Complete a 5-question quiz or review flashcards to build your real learning record.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {intelligence.recommendations.map((rec) => (
                      <div
                        key={rec.id}
                        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 mb-0.5">
                            <span className="font-mono font-semibold text-[#2563EB] dark:text-blue-400">
                              {rec.courseCode}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{rec.evidence}</span>
                          </div>
                          <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                            {rec.title}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRecommendationClick(rec)}
                          className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 rounded-lg text-xs font-semibold bg-[#2563EB] text-white hover:bg-blue-700 whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-center"
                        >
                          {rec.kind === 'review_flashcards' ? (
                            <>
                              <Layers className="w-3.5 h-3.5" />
                              <span>Review Cards</span>
                            </>
                          ) : rec.kind === 'schedule_revision' ? (
                            <>
                              <span>Plan Block</span>
                              <ArrowRight className="w-3.5 h-3.5" />
                            </>
                          ) : (
                            <>
                              <Award className="w-3.5 h-3.5" />
                              <span>Start Quiz</span>
                            </>
                          )}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Per-Course Mastery Breakdown */}
              {intelligence.courseInsights.length > 0 && (
                <div className="space-y-2.5">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Course Readiness
                  </h3>
                  <div className="space-y-2">
                    {intelligence.courseInsights.map((ci) => (
                      <div
                        key={ci.courseCode}
                        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] p-3.5 flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-xs shrink-0"
                            style={{ backgroundColor: ci.color }}
                          />
                          <span className="text-sm font-semibold font-mono text-slate-900 dark:text-slate-100">
                            {ci.courseCode}
                          </span>
                          <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                            {ci.masteredNotes}/{ci.totalNotes} mastered
                          </span>
                        </div>
                        <div className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                          Avg Quiz:{' '}
                          {ci.averageQuizPercent !== null ? `${ci.averageQuizPercent}%` : '—'} · Due
                          Cards: {ci.dueFlashcards}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'datasaver' && (
            <div className="space-y-5">
              {/* Connectivity Availability Matrix */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] p-4 space-y-2">
                  <p className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                    <span>Available Offline</span>
                  </p>
                  <ul className="text-xs text-slate-600 dark:text-slate-300 space-y-1">
                    <li>Downloaded handouts, PDFs, DOCX &amp; PPTX text</li>
                    <li>Cached Exam Breakdowns &amp; personal notes</li>
                    <li>Saved 5-Q Practice Quizzes &amp; SM-2 Flashcards</li>
                    <li>Saved Ask AI conversations &amp; Course Gradebook</li>
                  </ul>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] p-4 space-y-2">
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                    <Cloud className="w-4 h-4 text-[#2563EB] dark:text-blue-400 shrink-0" />
                    <span>Requires Internet Connection</span>
                  </p>
                  <ul className="text-xs text-slate-600 dark:text-slate-300 space-y-1">
                    <li>New Ask AI tutor answers &amp; Exam Cram prompts</li>
                    <li>Generating brand-new quizzes or AI study plans</li>
                    <li>AI Math Solver photo/equation derivations</li>
                    <li>Cloud sync across devices</li>
                  </ul>
                </div>
              </div>

              {/* Data Saver Toggles */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] divide-y divide-slate-200 dark:divide-slate-800">
                <label className="p-4 flex items-center justify-between gap-4 cursor-pointer">
                  <div>
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      Low-Data Mode
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Avoids background downloads on weak networks and prioritizes cached local files.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={dataSaver.lowDataMode}
                    onChange={(e) =>
                      onUpdateDataSaver({ ...dataSaver, lowDataMode: e.target.checked })
                    }
                    className="w-4 h-4 accent-[#2563EB] cursor-pointer shrink-0"
                  />
                </label>

                <label className="p-4 flex items-center justify-between gap-4 cursor-pointer">
                  <div>
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      Wi-Fi-Only Bulk Downloads
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Guards Download My Semester against consuming mobile data without confirmation.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={dataSaver.wifiOnlyDownloads}
                    onChange={(e) =>
                      onUpdateDataSaver({ ...dataSaver, wifiOnlyDownloads: e.target.checked })
                    }
                    className="w-4 h-4 accent-[#2563EB] cursor-pointer shrink-0"
                  />
                </label>

                <label className="p-4 flex items-center justify-between gap-4 cursor-pointer">
                  <div>
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      Auto-Sync When Back Online
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Automatically flushes offline quiz attempts when connectivity returns.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={dataSaver.autoSyncOnReconnect}
                    onChange={(e) =>
                      onUpdateDataSaver({
                        ...dataSaver,
                        autoSyncOnReconnect: e.target.checked,
                      })
                    }
                    className="w-4 h-4 accent-[#2563EB] cursor-pointer shrink-0"
                  />
                </label>
              </div>

              {/* Pending Sync Queue & Storage Quota */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] p-4 flex flex-col justify-between gap-3">
                  <div>
                    <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      Synchronization Queue
                    </p>
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-1 font-mono tabular-nums">
                      {pendingSyncCount === 0
                        ? 'All attempts synced'
                        : `${pendingSyncCount} offline ${
                            pendingSyncCount === 1 ? 'attempt' : 'attempts'
                          } queued`}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={syncingNow || !network.isOnline}
                    onClick={() => void onSyncNow()}
                    className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-4 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-45 cursor-pointer"
                  >
                    {syncingNow ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : !network.isOnline ? (
                      <CloudOff className="w-3.5 h-3.5" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}
                    <span>{syncingNow ? 'Syncing...' : 'Sync Now'}</span>
                  </button>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] p-4 flex flex-col justify-between gap-3">
                  <div>
                    <p className="text-xs font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                      <HardDrive className="w-3.5 h-3.5" />
                      <span>Device Storage</span>
                    </p>
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-1 font-mono tabular-nums">
                      {formatOfflineSizeMb(cacheStats.totalBytes)} across {cacheStats.fileCount}{' '}
                      files
                    </p>
                    {storageEstimate.supported && storageEstimate.quotaBytes > 0 && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 font-mono tabular-nums">
                        {formatOfflineSizeMb(storageEstimate.availableBytes)} free in browser quota
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={cacheStats.fileCount === 0}
                    onClick={() => {
                      void clearOfflineFileCache(storageUserId).then(async (removed) => {
                        await onRefreshCacheState();
                        setCacheStats(await getOfflineCacheStats(storageUserId));
                        void getDeviceStorageEstimate().then(setStorageEstimate);
                        onNotify(`Cleared ${removed} cached files from this device.`, 'info');
                      });
                    }}
                    className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-4 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-red-600 dark:text-red-400 hover:bg-red-500/10 disabled:opacity-45 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Clear Offline Files</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
