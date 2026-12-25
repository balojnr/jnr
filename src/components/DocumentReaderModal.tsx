import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Award,
  BookOpen,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  Download,
  Edit3,
  ExternalLink,
  FileText,
  Layers,
  Loader2,
  MessageSquareText,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
  Send,
  Sparkles,
  Square,
  StickyNote,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { formatExactError } from '../lib/firebase';
import {
  clearInProgressQuiz,
  getCachedQuiz,
  getCachedStudyPack,
  getInProgressQuiz,
  getNoteChatHistory,
  saveCachedQuiz,
  saveCachedStudyPack,
  saveInProgressQuiz,
  saveNoteChatHistory,
  updateCachedStudyPackPlan,
} from '../lib/offlineFiles';
import {
  generateQuizViaApi,
  generateStudyPackViaApi,
  generateStudyPlanViaApi,
  resolveNoteBlob,
  streamStudyChat,
  type ChatSessionCache,
} from '../lib/vaultService';
import { capCleanTextForAiPayload } from '../lib/textNormalization';
import {
  composeNoteContentWithBreakdown,
  computeNextSm2Schedule,
  extractSlideCountFromNote,
  formatBytes,
  formatDateMs,
  getNoteFileTypeBadge,
  getTodayDateKey,
  normalizeCourseCode,
  splitNoteBreakdownAndText,
  VAULT_LIMITS,
  type ChatAttachment,
  type ChatMessage,
  type Flashcard,
  type FlashcardRating,
  type LectureNote,
  type QuizQuestion,
  type StudyPackPlanTask,
  type StudyTodoItem,
  type TodoPriority,
  type TodoTimeSlot,
} from '../types/vault';
import type { QuizCompletionMeta, QuizSubmissionStatus } from './PracticeModal';
import { MarkdownRenderer } from './MarkdownRenderer';

export type StudyViewerTab =
  | 'breakdown'
  | 'practice'
  | 'ask_ai'
  | 'study_plan'
  | 'flashcards'
  | 'quiz'
  | 'original';

type CoreStudyTab = 'breakdown' | 'practice' | 'ask_ai' | 'study_plan';
type PracticeSubMode = 'flashcards' | 'quiz';

function normalizeInitialTab(tab: StudyViewerTab): {
  coreTab: CoreStudyTab;
  practiceMode: PracticeSubMode;
  expandOriginal: boolean;
} {
  if (tab === 'flashcards') {
    return { coreTab: 'practice', practiceMode: 'flashcards', expandOriginal: false };
  }
  if (tab === 'quiz') {
    return { coreTab: 'practice', practiceMode: 'quiz', expandOriginal: false };
  }
  if (tab === 'practice') {
    return { coreTab: 'practice', practiceMode: 'flashcards', expandOriginal: false };
  }
  if (tab === 'ask_ai') {
    return { coreTab: 'ask_ai', practiceMode: 'flashcards', expandOriginal: false };
  }
  if (tab === 'study_plan') {
    return { coreTab: 'study_plan', practiceMode: 'flashcards', expandOriginal: false };
  }
  if (tab === 'original') {
    return { coreTab: 'breakdown', practiceMode: 'flashcards', expandOriginal: true };
  }
  return { coreTab: 'breakdown', practiceMode: 'flashcards', expandOriginal: false };
}

interface DocumentReaderModalProps {
  storageUserId: string;
  isCloudConnected: boolean;
  isOnline?: boolean;
  isOfflineReady?: boolean;
  note: LectureNote | null;
  initialViewMode?: StudyViewerTab;
  courseColor?: string;
  flashcards?: Flashcard[];
  todos?: StudyTodoItem[];
  onClose: () => void;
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
  onCreateFlashcard?: (payload: {
    courseCode: string;
    noteId?: string;
    noteTitle?: string;
    front: string;
    back: string;
  }) => Promise<void> | void;
  onReviewFlashcard?: (card: Flashcard, rating: FlashcardRating) => Promise<void> | void;
  onDeleteFlashcard?: (card: Flashcard) => Promise<void> | void;
  onAddTodo?: (payload: {
    title: string;
    notes?: string;
    courseCode?: string;
    noteId?: string;
    noteTitle?: string;
    scheduledDate: string;
    timeSlot: TodoTimeSlot;
    startTime?: string;
    durationMinutes: number;
    priority: TodoPriority;
  }) => Promise<void> | void;
  onAddMultipleTodos?: (
    items: Array<{
      title: string;
      notes?: string;
      courseCode?: string;
      noteId?: string;
      noteTitle?: string;
      scheduledDate: string;
      timeSlot: TodoTimeSlot;
      durationMinutes: number;
      priority: TodoPriority;
    }>
  ) => Promise<void> | void;
  onToggleTodo?: (todo: StudyTodoItem) => Promise<void> | void;
  onDeleteTodo?: (todo: StudyTodoItem) => Promise<void> | void;
  onOpenPlanner?: () => void;
  onAskAi?: (note: LectureNote, initialPrompt?: string) => void;
  onMasterNote?: (
    note: LectureNote,
    score: number,
    total: number,
    meta?: QuizCompletionMeta
  ) => Promise<QuizSubmissionStatus | void> | void;
}

function readBlobAsBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Unable to read file bytes.'));
    reader.readAsDataURL(blob);
  });
}

function buildOfflineFallbackReply(
  question: string,
  noteTitle: string,
  breakdown: string,
  handoutText: string
): string {
  const keywords = question
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !['what', 'when', 'where', 'which', 'explain', 'this', 'from', 'with', 'about', 'does', 'have', 'that'].includes(w));

  const source = [breakdown, handoutText].filter(Boolean).join('\n\n');
  const lines = source
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('---'));

  const scored = lines
    .map((line) => {
      const lower = line.toLowerCase();
      let hits = 0;
      for (const kw of keywords) {
        if (lower.includes(kw)) hits += 1;
      }
      return { line, hits };
    })
    .filter((item) => item.hits > 0)
    .sort((a, b) => b.hits - a.hits)
    .slice(0, 5)
    .map((item) => item.line);

  if (scored.length > 0) {
    return [
      `**Offline Handout Match ("${noteTitle}"):**`,
      '',
      ...scored.map((line) => (line.startsWith('-') || line.startsWith('#') ? line : `- ${line}`)),
      '',
      '_You are currently offline — showing matching excerpts saved in your device cache. Reconnect anytime for full AI walkthroughs._',
    ].join('\n');
  }

  const previewLines = lines.slice(0, 4);
  return [
    `You are currently offline. Here are key points saved inside **"${noteTitle}"**:`,
    '',
    ...previewLines.map((line) => (line.startsWith('-') || line.startsWith('#') ? line : `- ${line}`)),
    '',
    '_Reconnect to internet for a live AI tutor answer grounded in this handout._',
  ].join('\n');
}

function buildOfflineCountdownTasks(
  note: LectureNote,
  examDate: string,
  todayDate: string
): StudyPackPlanTask[] {
  const start = new Date(`${todayDate}T00:00:00`);
  const end = new Date(`${examDate}T00:00:00`);
  const diffDays = Math.max(
    1,
    Math.round((end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000))
  );
  const offsetKey = (days: number) => {
    const capped = Math.min(diffDays, Math.max(0, days));
    const d = new Date(start.getTime());
    d.setDate(d.getDate() + capped);
    return getTodayDateKey(d);
  };

  const midDay = Math.max(1, Math.floor(diffDays / 2));

  return [
    {
      title: `Master ${note.courseCode} Exam Breakdown & Formulas`,
      notes: `Review Core Concepts, worked steps, and Exam Traps inside "${note.title}".`,
      scheduledDate: todayDate,
      timeSlot: 'morning',
      durationMinutes: 35,
      priority: 'high',
      completed: false,
    },
    {
      title: `Drill ${note.courseCode} Active-Recall Flashcards`,
      notes: `Flip through all flashcards for "${note.title}" without peeking at formulas.`,
      scheduledDate: offsetKey(midDay),
      timeSlot: 'afternoon',
      durationMinutes: 25,
      priority: 'high',
      completed: false,
    },
    {
      title: `Timed 5-Q Survival Quiz: ${note.title}`,
      notes: 'Switch on Timed Mode (10:00), score 4/5+, and review every distractor trap.',
      scheduledDate: examDate >= todayDate ? examDate : todayDate,
      timeSlot: 'evening',
      durationMinutes: 20,
      priority: 'medium',
      completed: false,
    },
  ];
}

export function DocumentReaderModal({
  storageUserId,
  isCloudConnected,
  isOnline = true,
  isOfflineReady = false,
  note,
  initialViewMode = 'breakdown',
  courseColor = '#2563EB',
  flashcards = [],
  todos = [],
  onClose,
  onUpdateNote,
  onCreateFlashcard,
  onReviewFlashcard,
  onDeleteFlashcard,
  onAddTodo,
  onAddMultipleTodos,
  onToggleTodo,
  onDeleteTodo,
  onOpenPlanner,
  onAskAi,
  onMasterNote,
}: DocumentReaderModalProps) {
  const initialNormalized = normalizeInitialTab(initialViewMode);
  const [activeTab, setActiveTab] = useState<CoreStudyTab>(initialNormalized.coreTab);
  const [practiceMode, setPracticeMode] = useState<PracticeSubMode>(
    initialNormalized.practiceMode
  );
  const [showOriginalPreview, setShowOriginalPreview] = useState(
    initialNormalized.expandOriginal
  );

  const [originalBlobUrl, setOriginalBlobUrl] = useState<string | null>(null);
  const [fallbackTextUrl, setFallbackTextUrl] = useState<string | null>(null);
  const [loadingBlob, setLoadingBlob] = useState(false);

  // Breakdown / Text editing state
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editCourse, setEditCourse] = useState('');
  const [editContent, setEditContent] = useState('');
  const [marginDraft, setMarginDraft] = useState('');
  const [showFullHandout, setShowFullHandout] = useState(false);
  const [showPersonalNotes, setShowPersonalNotes] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedFlag, setSavedFlag] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [generatingPack, setGeneratingPack] = useState(false);

  // Flashcards state
  const [flipped, setFlipped] = useState(false);
  const [cardIndex, setCardIndex] = useState(0);
  const [ratingSubmitting, setRatingSubmitting] = useState(false);
  const [showAddCard, setShowAddCard] = useState(false);
  const [newFront, setNewFront] = useState('');
  const [newBack, setNewBack] = useState('');
  const [creatingCard, setCreatingCard] = useState(false);
  const [deletingCardId, setDeletingCardId] = useState<string | null>(null);
  const [cardError, setCardError] = useState<string | null>(null);

  // Inline 5-Q Quiz state
  const [quizLoading, setQuizLoading] = useState(false);
  const [quizError, setQuizError] = useState<string | null>(null);
  const [questions, setQuestions] = useState<QuizQuestion[]>([]);
  const [quizToken, setQuizToken] = useState<string | undefined>(undefined);
  const [quizAttemptId, setQuizAttemptId] = useState<string>('');
  const [currentIdx, setCurrentIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [quizCompleted, setQuizCompleted] = useState(false);
  const [submissionStatus, setSubmissionStatus] = useState<
    'idle' | 'submitting' | 'synced' | 'pending'
  >('idle');
  const [verifiedScore, setVerifiedScore] = useState<{
    score: number;
    total: number;
    verified: boolean;
  } | null>(null);
  const [timedExamMode, setTimedExamMode] = useState(false);
  const [examElapsedSeconds, setExamElapsedSeconds] = useState(0);
  const [resumedSessionNotice, setResumedSessionNotice] = useState(false);

  // Inline Ask AI state (scoped strictly to current handout)
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatDraft, setChatDraft] = useState('');
  const [chatStreaming, setChatStreaming] = useState(false);
  const [chatStatus, setChatStatus] = useState<string | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const chatAbortRef = useRef<AbortController | null>(null);
  const chatSessionCacheRef = useRef<ChatSessionCache>({
    sessionId: `note_chat_${Date.now()}`,
    cachedSignatures: new Map(),
  });
  const chatBottomRef = useRef<HTMLDivElement | null>(null);

  // Inline Study Plan state (scoped to this handout/course)
  const defaultExamDate = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + 4);
    return getTodayDateKey(d);
  }, []);
  const [planExamDate, setPlanExamDate] = useState(defaultExamDate);
  const [buildingNotePlan, setBuildingNotePlan] = useState(false);
  const [planNotice, setPlanNotice] = useState<string | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskDate, setNewTaskDate] = useState(getTodayDateKey());
  const [newTaskDuration, setNewTaskDuration] = useState(30);
  const [addingTask, setAddingTask] = useState(false);
  const [localFallbackTasks, setLocalFallbackTasks] = useState<StudyPackPlanTask[]>([]);

  const quizRequestSeqRef = useRef(0);
  const submittingLockRef = useRef(false);

  const cachedStudyPack = useMemo(
    () => (note ? getCachedStudyPack(storageUserId, note.id) : null),
    [storageUserId, note?.id, generatingPack, questions.length, buildingNotePlan]
  );

  // Reset modal state on note change or initial tab change
  useEffect(() => {
    if (!note) return;
    let revoked = false;
    let origUrl: string | null = null;
    let textUrl: string | null = null;

    const normalized = normalizeInitialTab(initialViewMode);
    setActiveTab(normalized.coreTab);
    setPracticeMode(normalized.practiceMode);
    setShowOriginalPreview(normalized.expandOriginal);

    setEditing(false);
    setShowFullHandout(false);
    setShowPersonalNotes(Boolean(note.personalNotes?.trim()));
    setSaveError(null);
    setEditTitle(note.title);
    setEditCourse(note.courseCode);
    setEditContent(note.contentText || '');
    setMarginDraft(note.personalNotes || '');
    setSavedFlag(false);

    // Reset flashcard view
    setFlipped(false);
    setCardIndex(0);
    setShowAddCard(false);
    setNewFront('');
    setNewBack('');
    setCardError(null);

    // Reset inline Ask AI history from offline store
    chatAbortRef.current?.abort();
    chatAbortRef.current = null;
    setChatStreaming(false);
    setChatStatus(null);
    setChatError(null);
    setChatDraft('');
    chatSessionCacheRef.current = {
      sessionId: `note_chat_${storageUserId}_${note.id}`,
      cachedSignatures: new Map(),
    };
    setChatMessages(getNoteChatHistory(storageUserId, note.id));

    // Reset inline Study Plan UI notices & hydrate cached plan tasks
    const pack = getCachedStudyPack(storageUserId, note.id);
    setLocalFallbackTasks(Array.isArray(pack?.studyPlan) ? pack.studyPlan : []);
    setPlanNotice(null);
    setPlanError(null);
    setNewTaskTitle('');
    setNewTaskDate(getTodayDateKey());

    // Hydrate cached quiz immediately if available
    const cachedQ = getCachedQuiz(storageUserId, note.id) || pack?.quiz || null;
    if (cachedQ && Array.isArray(cachedQ.questions) && cachedQ.questions.length > 0) {
      setQuestions(cachedQ.questions);
      setQuizToken(cachedQ.quizToken);
    } else {
      setQuestions([]);
      setQuizToken(undefined);
    }
    setQuizAttemptId(`quiz_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
    const savedProgress = getInProgressQuiz(storageUserId, note.id);
    if (
      savedProgress &&
      Object.keys(savedProgress.answers || {}).length > 0 &&
      cachedQ?.questions?.length
    ) {
      setQuizAttemptId(savedProgress.attemptId || `quiz_${Date.now()}`);
      setCurrentIdx(
        Math.min(savedProgress.currentIdx, Math.max(0, cachedQ.questions.length - 1))
      );
      setAnswers(savedProgress.answers);
      setTimedExamMode(Boolean(savedProgress.timedMode));
      setExamElapsedSeconds(Math.max(0, savedProgress.elapsedSeconds || 0));
      setResumedSessionNotice(true);
    } else {
      setCurrentIdx(0);
      setAnswers({});
      setTimedExamMode(false);
      setExamElapsedSeconds(0);
      setResumedSessionNotice(false);
    }
    setQuizCompleted(false);
    setQuizError(null);
    setSubmissionStatus('idle');
    setVerifiedScore(null);
    submittingLockRef.current = false;

    setLoadingBlob(true);
    setOriginalBlobUrl(null);
    setFallbackTextUrl(null);

    resolveNoteBlob(storageUserId, isCloudConnected, note)
      .then((blob) => {
        if (revoked) return;
        if (blob) {
          origUrl = URL.createObjectURL(blob);
          setOriginalBlobUrl(origUrl);
        } else if (note.contentText) {
          const fallbackBlob = new Blob([note.contentText], {
            type: 'text/markdown;charset=utf-8',
          });
          textUrl = URL.createObjectURL(fallbackBlob);
          setFallbackTextUrl(textUrl);
        }
      })
      .catch(() => {
        if (revoked) return;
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
      chatAbortRef.current?.abort();
    };
  }, [
    storageUserId,
    isCloudConnected,
    note?.id,
    initialViewMode,
    note?.mimeType,
    note?.fileName,
    note?.storagePath,
    note?.fileChunkCount,
  ]);

  useEffect(() => {
    if (!note) return;
    setMarginDraft(note.personalNotes || '');
    if (!editing) {
      setEditTitle(note.title);
      setEditCourse(note.courseCode);
      setEditContent(note.contentText || '');
    }
  }, [note?.personalNotes, note?.title, note?.courseCode, note?.contentText, editing]);

  const resolveNotePayload = useCallback(
    async (targetNote: LectureNote) => {
      let base64Data: string | undefined;
      const { handoutText } = splitNoteBreakdownAndText(targetNote.contentText || '');
      const text = (handoutText || targetNote.contentText || '').trim();
      const isImage = targetNote.mimeType.startsWith('image/');
      const isPlaceholderText =
        text.length < 20 ||
        text.startsWith('Original file "') ||
        text.startsWith('PDF file "') ||
        text.startsWith('Word document "') ||
        text.startsWith('Word document saved in your private Vault');

      if (isImage && isPlaceholderText) {
        const blob = await resolveNoteBlob(storageUserId, isCloudConnected, targetNote);
        if (blob && blob.size <= 3 * 1024 * 1024) {
          base64Data = await readBlobAsBase64(blob);
        }
      }

      const cappedText = !isPlaceholderText ? capCleanTextForAiPayload(text, 50_000) : text;

      return {
        title: targetNote.title,
        courseCode: targetNote.courseCode,
        fileName: targetNote.fileName,
        mimeType: targetNote.mimeType,
        contentText: cappedText,
        base64Data,
      };
    },
    [storageUserId, isCloudConnected]
  );

  const loadQuiz = useCallback(
    async (targetNote: LectureNote, forceFresh = false) => {
      const reqId = ++quizRequestSeqRef.current;
      setQuizError(null);
      setQuizAttemptId(`quiz_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
      setCurrentIdx(0);
      setAnswers({});
      setQuizCompleted(false);
      setSubmissionStatus('idle');
      setVerifiedScore(null);
      submittingLockRef.current = false;

      if (!forceFresh) {
        const cached =
          getCachedQuiz(storageUserId, targetNote.id) ||
          getCachedStudyPack(storageUserId, targetNote.id)?.quiz ||
          null;
        if (cached && cached.questions.length > 0) {
          setQuestions(cached.questions);
          setQuizToken(cached.quizToken);
          setQuizLoading(false);
          return;
        }
      }

      if (!isOnline) {
        setQuizError(
          'You are offline and no quiz is cached for this handout yet. Connect to internet once to generate it.'
        );
        setQuizLoading(false);
        return;
      }

      setQuizLoading(true);
      try {
        const payload = await resolveNotePayload(targetNote);
        const result = await generateQuizViaApi({
          noteId: targetNote.id,
          ...payload,
        });
        if (quizRequestSeqRef.current !== reqId) return;
        if (!Array.isArray(result.questions) || result.questions.length === 0) {
          throw new Error('Quiz generator returned no questions. Please tap Retry.');
        }
        setQuestions(result.questions);
        setQuizToken(result.quizToken);
        saveCachedQuiz(storageUserId, targetNote.id, result);
      } catch (err) {
        if (quizRequestSeqRef.current !== reqId) return;
        const cached = getCachedQuiz(storageUserId, targetNote.id);
        if (cached && cached.questions.length > 0) {
          setQuestions(cached.questions);
          setQuizToken(cached.quizToken);
        } else {
          setQuizError(formatExactError(err) || 'Unable to generate quiz.');
        }
      } finally {
        if (quizRequestSeqRef.current === reqId) {
          setQuizLoading(false);
        }
      }
    },
    [isOnline, resolveNotePayload, storageUserId]
  );

  // Auto-load quiz if user opens Flashcards & Quiz -> 5-Q Quiz and none cached yet
  useEffect(() => {
    if (!note || activeTab !== 'practice' || practiceMode !== 'quiz') return;
    if (questions.length === 0 && !quizLoading && !quizError) {
      void loadQuiz(note, false);
    }
  }, [activeTab, practiceMode, note, questions.length, quizLoading, quizError, loadQuiz]);

  // Persist in-progress practice exam session across interruptions
  useEffect(() => {
    if (
      !note ||
      activeTab !== 'practice' ||
      practiceMode !== 'quiz' ||
      quizCompleted ||
      questions.length === 0
    ) {
      return;
    }
    if (Object.keys(answers).length === 0 && currentIdx === 0 && !timedExamMode) return;
    saveInProgressQuiz(storageUserId, {
      noteId: note.id,
      attemptId: quizAttemptId || `quiz_${Date.now()}`,
      currentIdx,
      answers,
      timedMode: timedExamMode,
      elapsedSeconds: examElapsedSeconds,
    });
  }, [
    note?.id,
    storageUserId,
    activeTab,
    practiceMode,
    quizCompleted,
    questions.length,
    quizAttemptId,
    currentIdx,
    answers,
    timedExamMode,
    examElapsedSeconds,
  ]);

  // Practice Exam stopwatch / countdown when Timed Mode is active
  useEffect(() => {
    if (
      !note ||
      activeTab !== 'practice' ||
      practiceMode !== 'quiz' ||
      !timedExamMode ||
      quizCompleted ||
      questions.length === 0
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      setExamElapsedSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [note?.id, activeTab, practiceMode, timedExamMode, quizCompleted, questions.length]);

  // Scroll inline Ask AI feed smoothly when messages change
  useEffect(() => {
    if (activeTab === 'ask_ai') {
      chatBottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [activeTab, chatMessages.length, chatStreaming]);

  // Flashcards scoped to this note (plus fallback cached study-pack cards if offline/guest)
  const noteFlashcards = useMemo(() => {
    if (!note) return [] as Array<{ card: Flashcard; isCachedOnly: boolean }>;
    const linked = flashcards
      .filter((c) => c.noteId === note.id)
      .map((card) => ({ card, isCachedOnly: false }));
    if (linked.length > 0) return linked;

    if (cachedStudyPack?.flashcards?.length) {
      return cachedStudyPack.flashcards.map((fc, idx) => ({
        isCachedOnly: true,
        card: {
          id: `cached_${note.id}_${idx}`,
          ownerId: storageUserId,
          courseCode: note.courseCode,
          noteId: note.id,
          noteTitle: note.title,
          front: fc.front,
          back: fc.back,
          intervalDays: 0,
          repetitions: 0,
          easeFactor: 2.5,
          nextReviewAtMs: note.createdAtMs,
          createdAtMs: note.createdAtMs,
          updatedAtMs: note.updatedAtMs,
        },
      }));
    }
    return [];
  }, [flashcards, note, cachedStudyPack, storageUserId]);

  // Study plan tasks scoped to this handout (or its course code)
  const scopedTodos = useMemo(() => {
    if (!note) return [] as StudyTodoItem[];
    const upperCourse = (note.courseCode || 'GENERAL').toUpperCase();
    return todos
      .filter(
        (t) =>
          t.noteId === note.id ||
          (!t.noteId && t.courseCode && t.courseCode.toUpperCase() === upperCourse)
      )
      .sort((a, b) => {
        if (a.completed !== b.completed) return a.completed ? 1 : -1;
        return a.scheduledDate.localeCompare(b.scheduledDate);
      });
  }, [todos, note]);

  const safeCardIdx =
    noteFlashcards.length > 0 ? Math.min(cardIndex, noteFlashcards.length - 1) : 0;
  const activeCardEntry = noteFlashcards[safeCardIdx];

  const handleRateCard = useCallback(
    async (rating: FlashcardRating) => {
      if (!activeCardEntry || ratingSubmitting) return;
      if (activeCardEntry.isCachedOnly || !onReviewFlashcard) {
        setFlipped(false);
        setCardIndex((prev) =>
          noteFlashcards.length > 1 ? (prev + 1) % noteFlashcards.length : 0
        );
        return;
      }
      setRatingSubmitting(true);
      setCardError(null);
      setFlipped(false);
      try {
        await onReviewFlashcard(activeCardEntry.card, rating);
        setCardIndex((prev) =>
          noteFlashcards.length > 1 ? (prev + 1) % noteFlashcards.length : 0
        );
      } catch (err) {
        setCardError(formatExactError(err) || 'Unable to save card review.');
      } finally {
        setRatingSubmitting(false);
      }
    },
    [activeCardEntry, ratingSubmitting, onReviewFlashcard, noteFlashcards.length]
  );

  useEffect(() => {
    if (!note) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (!saving) onClose();
        return;
      }
      if (activeTab !== 'practice' || practiceMode !== 'flashcards' || !activeCardEntry) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        setFlipped((f) => !f);
      } else if (flipped && e.key === '1') {
        void handleRateCard('again');
      } else if (flipped && e.key === '2') {
        void handleRateCard('good');
      } else if (flipped && e.key === '3') {
        void handleRateCard('easy');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    note,
    saving,
    onClose,
    activeTab,
    practiceMode,
    activeCardEntry,
    flipped,
    handleRateCard,
  ]);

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

  const { examBreakdown: inlineBreakdown, handoutText } = splitNoteBreakdownAndText(
    note.contentText || ''
  );
  const effectiveBreakdown = inlineBreakdown || cachedStudyPack?.examBreakdown || '';
  const hasOfflinePack = Boolean(
    isOfflineReady ||
      Boolean(originalBlobUrl) ||
      Boolean(cachedStudyPack) ||
      questions.length > 0 ||
      scopedTodos.length > 0
  );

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

  const handleGenerateStudyPackHere = async () => {
    if (!isOnline || generatingPack) return;
    setGeneratingPack(true);
    setSaveError(null);
    try {
      const payload = await resolveNotePayload(note);
      const pack = await generateStudyPackViaApi({
        noteId: note.id,
        courseCode: note.courseCode,
        fileName: note.fileName,
        mimeType: note.mimeType,
        title: note.title,
        contentText: payload.contentText,
        base64Data: payload.base64Data,
      });

      const mergedText = composeNoteContentWithBreakdown(
        pack.examBreakdown,
        pack.contentText || payload.contentText || ''
      );

      saveCachedStudyPack(storageUserId, note.id, {
        title: pack.title || note.title,
        courseCode: note.courseCode,
        examBreakdown: pack.examBreakdown,
        topics: pack.topics?.length ? pack.topics : note.topics,
        flashcards: pack.flashcards || [],
        quiz: pack.quiz || { questions: [] },
      });

      if (pack.quiz?.questions?.length) {
        setQuestions(pack.quiz.questions);
        setQuizToken(pack.quiz.quizToken);
      }

      if (
        onCreateFlashcard &&
        pack.flashcards?.length &&
        flashcards.filter((c) => c.noteId === note.id).length === 0
      ) {
        await Promise.all(
          pack.flashcards.map((fc) =>
            onCreateFlashcard({
              courseCode: note.courseCode,
              noteId: note.id,
              noteTitle: pack.title || note.title,
              front: fc.front,
              back: fc.back,
            })
          )
        );
      }

      if (onUpdateNote) {
        await onUpdateNote(note, {
          courseCode: note.courseCode,
          title: pack.title || note.title,
          contentText: mergedText,
          personalNotes: marginDraft,
          topics: pack.topics?.length ? pack.topics : note.topics,
        });
      }
    } catch (err) {
      setSaveError(formatExactError(err) || 'Unable to generate breakdown & quiz right now.');
    } finally {
      setGeneratingPack(false);
    }
  };

  const handleAddCardSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onCreateFlashcard || !newFront.trim() || !newBack.trim() || creatingCard) return;
    setCreatingCard(true);
    setCardError(null);
    try {
      await onCreateFlashcard({
        courseCode: note.courseCode,
        noteId: note.id,
        noteTitle: note.title,
        front: newFront.trim(),
        back: newBack.trim(),
      });
      setNewFront('');
      setNewBack('');
      setShowAddCard(false);
    } catch (err) {
      setCardError(formatExactError(err) || 'Unable to save flashcard.');
    } finally {
      setCreatingCard(false);
    }
  };

  const handleDeleteCard = async (card: Flashcard) => {
    if (!onDeleteFlashcard || deletingCardId === card.id) return;
    setDeletingCardId(card.id);
    setCardError(null);
    try {
      await onDeleteFlashcard(card);
      setCardIndex((i) => Math.max(0, i - 1));
      setFlipped(false);
    } catch (err) {
      setCardError(formatExactError(err) || 'Unable to remove flashcard.');
    } finally {
      setDeletingCardId((prev) => (prev === card.id ? null : prev));
    }
  };

  // Inline Ask AI submit handler (strictNoteMode = true)
  const handleSendNoteChat = async (promptOverride?: string) => {
    const cleanPrompt = (promptOverride ?? chatDraft).trim();
    if (!cleanPrompt || chatStreaming) return;

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: cleanPrompt,
      createdAtMs: Date.now(),
    };
    const nextWithUser = [...chatMessages, userMsg];
    setChatMessages(nextWithUser);
    saveNoteChatHistory(storageUserId, note.id, nextWithUser);
    if (!promptOverride) setChatDraft('');
    setChatError(null);

    if (!isOnline) {
      const replyText = buildOfflineFallbackReply(
        cleanPrompt,
        note.title,
        effectiveBreakdown,
        handoutText
      );
      const assistantMsg: ChatMessage = {
        id: `a_${Date.now()}`,
        role: 'assistant',
        text: replyText,
        createdAtMs: Date.now(),
      };
      const nextFinal = [...nextWithUser, assistantMsg];
      setChatMessages(nextFinal);
      saveNoteChatHistory(storageUserId, note.id, nextFinal);
      return;
    }

    const assistantId = `a_${Date.now()}`;
    const placeholderAssistant: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      text: '',
      createdAtMs: Date.now(),
    };
    setChatMessages([...nextWithUser, placeholderAssistant]);
    setChatStreaming(true);
    setChatStatus('Reading handout...');

    const controller = new AbortController();
    chatAbortRef.current = controller;

    let accumulated = '';
    try {
      const payload = await resolveNotePayload(note);
      const attachment: ChatAttachment = {
        id: note.id,
        title: note.title,
        courseCode: note.courseCode,
        fileName: note.fileName,
        mimeType: note.mimeType,
        fileSize: note.fileSize,
        contentText:
          payload.contentText || effectiveBreakdown || note.contentText || '',
        base64Data: payload.base64Data,
        source: 'library',
      };

      await streamStudyChat(
        nextWithUser,
        [attachment],
        (delta) => {
          accumulated += delta;
          setChatStatus(null);
          setChatMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, text: accumulated } : m))
          );
        },
        controller.signal,
        (status) => setChatStatus(status),
        false,
        chatSessionCacheRef.current,
        true
      );

      const finalAssistant: ChatMessage = {
        id: assistantId,
        role: 'assistant',
        text:
          accumulated.trim() ||
          'No response returned from AI tutor. Please ask again.',
        createdAtMs: Date.now(),
      };
      const persisted = [...nextWithUser, finalAssistant];
      setChatMessages(persisted);
      saveNoteChatHistory(storageUserId, note.id, persisted);
    } catch (err) {
      const aborted = err instanceof DOMException && err.name === 'AbortError';
      if (aborted && accumulated.trim()) {
        const persisted = [
          ...nextWithUser,
          { id: assistantId, role: 'assistant' as const, text: accumulated, createdAtMs: Date.now() },
        ];
        setChatMessages(persisted);
        saveNoteChatHistory(storageUserId, note.id, persisted);
      } else {
        setChatMessages(nextWithUser);
        saveNoteChatHistory(storageUserId, note.id, nextWithUser);
        if (!aborted) {
          setChatError(formatExactError(err) || 'Unable to reach AI tutor right now.');
        }
      }
    } finally {
      chatAbortRef.current = null;
      setChatStreaming(false);
      setChatStatus(null);
    }
  };

  // Inline Study Plan handlers
  const handleBuildCountdownPlan = async () => {
    if (buildingNotePlan) return;
    setBuildingNotePlan(true);
    setPlanError(null);
    setPlanNotice(null);
    const todayDate = getTodayDateKey();

    try {
      let generatedTasks: StudyPackPlanTask[] = [];
      let summaryNote = '';

      if (isOnline) {
        try {
          const result = await generateStudyPlanViaApi({
            examDate: planExamDate >= todayDate ? planExamDate : todayDate,
            todayDate,
            courseCode: note.courseCode,
            hoursPerDay: 2,
            notes: [
              {
                id: note.id,
                title: note.title,
                courseCode: note.courseCode,
                mastered: note.mastered,
                topics: note.topics,
              },
            ],
          });
          if (Array.isArray(result.tasks) && result.tasks.length > 0) {
            generatedTasks = result.tasks.slice(0, 5).map((t) => ({
              title: t.title,
              notes: t.notes,
              scheduledDate: t.scheduledDate,
              timeSlot: t.timeSlot,
              durationMinutes: t.durationMinutes,
              priority: t.priority,
              completed: false,
            }));
            summaryNote = result.planSummary;
          }
        } catch {
          // Fall back seamlessly to instant offline schedule if API is slow or unavailable
        }
      }

      if (generatedTasks.length === 0) {
        generatedTasks = buildOfflineCountdownTasks(
          note,
          planExamDate >= todayDate ? planExamDate : todayDate,
          todayDate
        );
        summaryNote = isOnline
          ? 'Built a 3-step countdown schedule saved offline for this handout.'
          : 'Built offline countdown schedule — ready in Airplane Mode.';
      }

      updateCachedStudyPackPlan(storageUserId, note.id, generatedTasks, {
        title: note.title,
        courseCode: note.courseCode,
      });
      setLocalFallbackTasks(generatedTasks);

      if (onAddMultipleTodos) {
        await onAddMultipleTodos(
          generatedTasks.map((t) => ({
            title: t.title,
            notes: t.notes,
            courseCode: note.courseCode,
            noteId: note.id,
            noteTitle: note.title,
            scheduledDate: t.scheduledDate,
            timeSlot: t.timeSlot,
            durationMinutes: t.durationMinutes,
            priority: t.priority,
          }))
        );
      }

      setPlanNotice(summaryNote || 'Revision plan saved offline for this handout.');
    } catch (err) {
      setPlanError(formatExactError(err) || 'Could not save study plan.');
    } finally {
      setBuildingNotePlan(false);
    }
  };

  const handleQuickAddNoteTask = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newTaskTitle.trim();
    if (!clean || addingTask) return;
    setAddingTask(true);
    setPlanError(null);
    try {
      const nextTask: StudyPackPlanTask = {
        title: clean.slice(0, VAULT_LIMITS.TITLE_MAX),
        scheduledDate: newTaskDate || getTodayDateKey(),
        timeSlot: 'anytime',
        durationMinutes: Math.max(10, Math.min(180, Number(newTaskDuration) || 30)),
        priority: 'high',
        completed: false,
      };

      const nextCached = [nextTask, ...localFallbackTasks];
      setLocalFallbackTasks(nextCached);
      updateCachedStudyPackPlan(storageUserId, note.id, nextCached, {
        title: note.title,
        courseCode: note.courseCode,
      });

      if (onAddTodo) {
        await onAddTodo({
          title: nextTask.title,
          courseCode: note.courseCode,
          noteId: note.id,
          noteTitle: note.title,
          scheduledDate: nextTask.scheduledDate,
          timeSlot: nextTask.timeSlot,
          durationMinutes: nextTask.durationMinutes,
          priority: nextTask.priority,
        });
      }

      setNewTaskTitle('');
    } catch (err) {
      setPlanError(formatExactError(err) || 'Unable to add study task.');
    } finally {
      setAddingTask(false);
    }
  };

  const handleToggleCachedPlanTask = (idx: number) => {
    const updated = localFallbackTasks.map((item, i) =>
      i === idx ? { ...item, completed: !item.completed } : item
    );
    setLocalFallbackTasks(updated);
    updateCachedStudyPackPlan(storageUserId, note.id, updated, {
      title: note.title,
      courseCode: note.courseCode,
    });
  };

  // Quiz computed values
  const activeQuestion = questions[currentIdx];
  const selectedOption = answers[currentIdx];
  const quizScore = questions.reduce(
    (acc, q, idx) => (answers[idx] === q.correctIndex ? acc + 1 : acc),
    0
  );

  const handleSelectOption = (optionIdx: number) => {
    if (selectedOption !== undefined || quizCompleted) return;
    setAnswers((prev) => ({ ...prev, [currentIdx]: optionIdx }));
  };

  const handleNextOrFinishQuiz = () => {
    if (currentIdx < questions.length - 1) {
      setCurrentIdx((i) => i + 1);
      return;
    }
    if (submittingLockRef.current || quizCompleted) return;
    submittingLockRef.current = true;

    const finalScore = questions.reduce(
      (acc, q, idx) => (answers[idx] === q.correctIndex ? acc + 1 : acc),
      0
    );
    const orderedAnswers = questions.map((_, idx) =>
      typeof answers[idx] === 'number' ? answers[idx] : null
    );
    const attemptId =
      quizAttemptId || `quiz_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    setQuizCompleted(true);
    clearInProgressQuiz(storageUserId, note.id);
    setResumedSessionNotice(false);
    setSubmissionStatus('submitting');

    if (!onMasterNote) {
      setSubmissionStatus('synced');
      return;
    }

    Promise.resolve(
      onMasterNote(note, finalScore, questions.length, {
        attemptId,
        quizToken,
        answers: orderedAnswers,
      })
    )
      .then((res) => {
        if (res && typeof res === 'object') {
          setSubmissionStatus(res.syncStatus);
          setVerifiedScore({
            score: res.score ?? finalScore,
            total: res.total ?? questions.length,
            verified: res.verified,
          });
        } else {
          setSubmissionStatus('synced');
        }
      })
      .catch(() => {
        setSubmissionStatus('pending');
      });
  };

  const handleRetakeOfflineQuiz = () => {
    clearInProgressQuiz(storageUserId, note.id);
    setQuizAttemptId(`quiz_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
    setCurrentIdx(0);
    setAnswers({});
    setExamElapsedSeconds(0);
    setResumedSessionNotice(false);
    setQuizCompleted(false);
    setSubmissionStatus('idle');
    setVerifiedScore(null);
    submittingLockRef.current = false;
  };

  const nowMs = Date.now();
  const previewAgain = activeCardEntry
    ? computeNextSm2Schedule(activeCardEntry.card, 'again', nowMs).intervalDays
    : 1;
  const previewGood = activeCardEntry
    ? computeNextSm2Schedule(activeCardEntry.card, 'good', nowMs).intervalDays
    : 1;
  const previewEasy = activeCardEntry
    ? computeNextSm2Schedule(activeCardEntry.card, 'easy', nowMs).intervalDays
    : 3;

  const displayScopedCount =
    scopedTodos.length > 0 ? scopedTodos.length : localFallbackTasks.length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-0 sm:p-5 bg-slate-950/80 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="doc-reader-title"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="kv-sheet-up sm:kv-scale-in w-full max-w-4xl h-[100dvh] sm:h-[90vh] bg-white dark:bg-[#111827] border-0 sm:border border-slate-200 dark:border-slate-800 rounded-none sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Modal Header */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 mb-0.5">
              <span className="inline-flex items-center gap-1.5 font-mono font-semibold text-slate-800 dark:text-slate-200">
                <span
                  className="w-2 h-2 rounded-xs shrink-0"
                  style={{ backgroundColor: courseColor }}
                />
                <span>{note.courseCode}</span>
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono font-medium">{fileBadge}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {formatBytes(note.fileSize)}
                {slideCount !== null
                  ? ` · ${slideCount} ${slideCount === 1 ? 'slide' : 'slides'}`
                  : ''}
              </span>
              {note.mastered && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                    <Award className="w-3.5 h-3.5 shrink-0" />
                    <span>Mastered</span>
                  </span>
                </>
              )}
              {hasOfflinePack && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>Saved Offline</span>
                  </span>
                </>
              )}
            </div>
            <h2
              id="doc-reader-title"
              className="text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100 truncate"
            >
              {note.title}
            </h2>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {downloadHref && (
              <a
                href={downloadHref}
                download={downloadName}
                className="min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                <Download className="w-4 h-4 shrink-0" />
                <span className="hidden sm:inline">Download</span>
              </a>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close study viewer"
              className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Clean 4-Tab Bar */}
        <div
          role="tablist"
          aria-label="Study workspace tabs"
          className="px-3 sm:px-5 py-2 border-b border-slate-200/80 dark:border-slate-800 bg-[#F7F8FD] dark:bg-[#0B1120] flex items-center justify-between gap-2 shrink-0 overflow-x-auto"
        >
          <div className="flex items-center gap-1 min-w-max">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'breakdown'}
              onClick={() => setActiveTab('breakdown')}
              className={`kv-pressable min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-full text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'breakdown'
                  ? 'bg-[#2563EB] text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
              }`}
            >
              <BookOpen className="w-4 h-4 shrink-0" />
              <span>Exam Breakdown</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'practice'}
              onClick={() => {
                setActiveTab('practice');
                setEditing(false);
              }}
              className={`kv-pressable min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-full text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'practice'
                  ? 'bg-[#2563EB] text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
              }`}
            >
              <Layers className="w-4 h-4 shrink-0" />
              <span>
                Flashcards &amp; Quiz
                {noteFlashcards.length > 0 ? ` (${noteFlashcards.length})` : ''}
              </span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'ask_ai'}
              onClick={() => {
                setActiveTab('ask_ai');
                setEditing(false);
              }}
              className={`kv-pressable min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-full text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'ask_ai'
                  ? 'bg-[#2563EB] text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
              }`}
            >
              <MessageSquareText
                className={`w-4 h-4 shrink-0 ${
                  activeTab === 'ask_ai' ? 'text-white' : 'text-emerald-500'
                }`}
              />
              <span>Ask AI</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'study_plan'}
              onClick={() => {
                setActiveTab('study_plan');
                setEditing(false);
              }}
              className={`kv-pressable min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-full text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'study_plan'
                  ? 'bg-[#2563EB] text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
              }`}
            >
              <Calendar className="w-4 h-4 shrink-0" />
              <span>
                Study Plan{displayScopedCount > 0 ? ` (${displayScopedCount})` : ''}
              </span>
            </button>
          </div>

          {savedFlag && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400 shrink-0">
              <Check className="w-3.5 h-3.5" />
              <span>Saved</span>
            </span>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto bg-[#F7F8FD] dark:bg-[#0B1120] p-4 sm:p-6">
          {saveError && (
            <div
              role="alert"
              className="max-w-3xl mx-auto mb-4 px-3.5 py-2.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-2"
            >
              <span>{saveError}</span>
              <button
                type="button"
                onClick={() => setSaveError(null)}
                className="min-h-[44px] px-3 underline shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* TAB 1: EXAM BREAKDOWN */}
          {activeTab === 'breakdown' && (
            <div key="tab-breakdown" className="kv-tab-enter max-w-3xl mx-auto space-y-4">
              {!editing && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {!effectiveBreakdown && isOnline && (
                      <button
                        type="button"
                        disabled={generatingPack}
                        onClick={() => void handleGenerateStudyPackHere()}
                        className="kv-pressable min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-xl text-xs font-semibold bg-[#2563EB] text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                      >
                        {generatingPack ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Sparkles className="w-4 h-4" />
                        )}
                        <span>
                          {generatingPack
                            ? 'Generating Breakdown & Quiz...'
                            : 'Generate Exam Breakdown + Quiz'}
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setPracticeMode('flashcards');
                        setActiveTab('practice');
                      }}
                      className="kv-pressable min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-xl text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Layers className="w-3.5 h-3.5 text-amber-500" />
                      <span>Practice Flashcards</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setPracticeMode('quiz');
                        setActiveTab('practice');
                      }}
                      className="kv-pressable min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-xl text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Award className="w-3.5 h-3.5 text-emerald-500" />
                      <span>Take 5-Q Quiz</span>
                    </button>
                  </div>

                  {onUpdateNote && (
                    <button
                      type="button"
                      onClick={() => setEditing(true)}
                      className="min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>Edit</span>
                    </button>
                  )}
                </div>
              )}

              {editing && onUpdateNote ? (
                <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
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
                        className="w-full min-h-[44px] px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                        Handout Title
                      </label>
                      <input
                        type="text"
                        maxLength={VAULT_LIMITS.TITLE_MAX}
                        value={editTitle}
                        onChange={(e) => setEditTitle(e.target.value)}
                        className="w-full min-h-[44px] px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                      Breakdown &amp; Handout Content
                    </label>
                    <textarea
                      rows={12}
                      maxLength={VAULT_LIMITS.CONTENT_TEXT_MAX}
                      value={editContent}
                      onChange={(e) => setEditContent(e.target.value)}
                      className="w-full p-3.5 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100"
                    />
                  </div>

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => setEditing(false)}
                      className="min-h-[44px] px-4 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSaveEdits()}
                      className="min-h-[44px] inline-flex items-center gap-1.5 px-4 text-xs font-semibold rounded-lg bg-[#2563EB] text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{saving ? 'Saving...' : 'Save Changes'}</span>
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {/* Primary Exam Breakdown or Handout Reader Card */}
                  <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-7">
                    <MarkdownRenderer
                      content={
                        effectiveBreakdown ||
                        handoutText ||
                        'No readable text available for this handout.'
                      }
                    />
                  </div>

                  {/* Collapsible Original File Preview for PDFs / Images */}
                  {(isPdf || isImage) && (hasBinaryViewer || loadingBlob) && (
                    <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setShowOriginalPreview((prev) => !prev)}
                        className="w-full min-h-[44px] px-5 py-3 flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer"
                      >
                        <span className="inline-flex items-center gap-2">
                          <FileText className="w-3.5 h-3.5 text-[#2563EB] dark:text-blue-400" />
                          <span>Original {fileBadge} File Preview</span>
                        </span>
                        <ChevronDown
                          className={`w-4 h-4 transition-transform ${
                            showOriginalPreview ? 'rotate-180' : ''
                          }`}
                        />
                      </button>
                      {showOriginalPreview && (
                        <div className="p-4 border-t border-slate-200 dark:border-slate-800">
                          {loadingBlob ? (
                            <div className="h-48 flex items-center justify-center gap-2 text-xs text-slate-500">
                              <Loader2 className="w-4 h-4 animate-spin" />
                              <span>Loading original handout...</span>
                            </div>
                          ) : hasBinaryViewer ? (
                            isPdf ? (
                              <iframe
                                src={originalBlobUrl!}
                                title={note.fileName}
                                className="w-full h-[460px] rounded-lg border border-slate-200 dark:border-slate-800 bg-white"
                              />
                            ) : (
                              <div className="flex items-center justify-center">
                                <img
                                  src={originalBlobUrl!}
                                  alt={note.fileName}
                                  referrerPolicy="no-referrer"
                                  className="max-w-full max-h-[460px] object-contain rounded-lg border border-slate-200 dark:border-slate-800"
                                />
                              </div>
                            )
                          ) : (
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              Original binary file is not cached offline on this device.
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Collapsible Full Handout Text when Exam Breakdown is separated */}
                  {effectiveBreakdown &&
                    handoutText &&
                    handoutText !== effectiveBreakdown && (
                      <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                        <button
                          type="button"
                          onClick={() => setShowFullHandout((prev) => !prev)}
                          className="w-full min-h-[44px] px-5 py-3 flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer"
                        >
                          <span>Full Extracted Handout Text</span>
                          <ChevronDown
                            className={`w-4 h-4 transition-transform ${
                              showFullHandout ? 'rotate-180' : ''
                            }`}
                          />
                        </button>
                        {showFullHandout && (
                          <div className="px-5 pb-5 pt-2 border-t border-slate-200 dark:border-slate-800">
                            <MarkdownRenderer content={handoutText} />
                          </div>
                        )}
                      </div>
                    )}

                  {/* Collapsible Personal Study Notes */}
                  {onUpdateNote && (
                    <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setShowPersonalNotes((prev) => !prev)}
                        className="w-full min-h-[44px] px-5 py-3 flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer"
                      >
                        <span className="inline-flex items-center gap-2">
                          <StickyNote className="w-3.5 h-3.5 text-amber-500" />
                          <span>
                            My Personal Exam Notes
                            {note.personalNotes?.trim() ? ' (Saved)' : ''}
                          </span>
                        </span>
                        <ChevronDown
                          className={`w-4 h-4 transition-transform ${
                            showPersonalNotes ? 'rotate-180' : ''
                          }`}
                        />
                      </button>
                      {showPersonalNotes && (
                        <div className="px-5 pb-5 pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
                          <textarea
                            rows={5}
                            maxLength={VAULT_LIMITS.PERSONAL_NOTES_MAX}
                            value={marginDraft}
                            onChange={(e) => setMarginDraft(e.target.value)}
                            placeholder="Write your own reminders, formulas, or lecturer hints..."
                            className="w-full p-3 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
                          />
                          <div className="flex justify-end">
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => void handleSaveEdits()}
                              className="min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-lg text-xs font-semibold bg-[#2563EB] text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                            >
                              <Save className="w-3.5 h-3.5" />
                              <span>{saving ? 'Saving...' : 'Save Notes'}</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  <p className="text-center text-[11px] font-mono text-slate-400">
                    Added {formatDateMs(note.createdAtMs)}
                  </p>
                </>
              )}
            </div>
          )}

          {/* TAB 2: FLASHCARDS & QUIZ */}
          {activeTab === 'practice' && (
            <div key="tab-practice" className="kv-tab-enter max-w-2xl mx-auto space-y-4">
              {/* Segmented Practice Mode Switch */}
              <div className="p-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] grid grid-cols-2 gap-1">
                <button
                  type="button"
                  onClick={() => setPracticeMode('flashcards')}
                  className={`kv-pressable min-h-[44px] inline-flex items-center justify-center gap-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
                    practiceMode === 'flashcards'
                      ? 'bg-[#2563EB] text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <Layers className="w-4 h-4 shrink-0" />
                  <span>
                    Flashcards{noteFlashcards.length > 0 ? ` (${noteFlashcards.length})` : ''}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setPracticeMode('quiz')}
                  className={`kv-pressable min-h-[44px] inline-flex items-center justify-center gap-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
                    practiceMode === 'quiz'
                      ? 'bg-[#2563EB] text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <Award className="w-4 h-4 shrink-0" />
                  <span>5-Q Quiz</span>
                </button>
              </div>

              {practiceMode === 'flashcards' ? (
                <div key="mode-flashcards" className="kv-tab-enter space-y-4">
                  {cardError && (
                    <div
                      role="alert"
                      className="px-3.5 py-2.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-2"
                    >
                      <span>{cardError}</span>
                      <button
                        type="button"
                        onClick={() => setCardError(null)}
                        className="min-h-[44px] px-3 underline shrink-0 cursor-pointer"
                      >
                        Dismiss
                      </button>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                      {noteFlashcards.length > 0
                        ? `Card ${safeCardIdx + 1} of ${noteFlashcards.length}`
                        : 'No flashcards yet'}
                    </span>
                    {onCreateFlashcard && (
                      <button
                        type="button"
                        onClick={() => setShowAddCard((s) => !s)}
                        className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{showAddCard ? 'Close Form' : 'Add Card'}</span>
                      </button>
                    )}
                  </div>

                  {showAddCard && onCreateFlashcard && (
                    <form
                      onSubmit={(e) => void handleAddCardSubmit(e)}
                      className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3"
                    >
                      <div>
                        <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                          Question / Term (Front)
                        </label>
                        <textarea
                          required
                          rows={2}
                          maxLength={VAULT_LIMITS.FLASHCARD_FRONT_MAX}
                          value={newFront}
                          onChange={(e) => setNewFront(e.target.value)}
                          placeholder="e.g., State the NPV acceptance rule..."
                          className="w-full p-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                          Answer / Explanation (Back)
                        </label>
                        <textarea
                          required
                          rows={3}
                          maxLength={VAULT_LIMITS.FLASHCARD_BACK_MAX}
                          value={newBack}
                          onChange={(e) => setNewBack(e.target.value)}
                          placeholder="e.g., Accept independent projects when NPV > 0..."
                          className="w-full p-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100"
                        />
                      </div>
                      <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={creatingCard || !newFront.trim() || !newBack.trim()}
                          className="min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-lg text-xs font-semibold bg-[#2563EB] text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                        >
                          {creatingCard ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Plus className="w-3.5 h-3.5" />
                          )}
                          <span>{creatingCard ? 'Saving...' : 'Save Flashcard'}</span>
                        </button>
                      </div>
                    </form>
                  )}

                  {!activeCardEntry ? (
                    <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center space-y-4">
                      <div className="mx-auto w-11 h-11 rounded-lg bg-amber-500/10 flex items-center justify-center">
                        <Layers className="w-5 h-5 text-amber-500" />
                      </div>
                      <div className="space-y-1">
                        <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                          No flashcards saved for this handout yet
                        </h3>
                        <p className="text-sm text-slate-500 dark:text-slate-400">
                          {isOnline
                            ? 'Generate an instant exam breakdown, 8–12 flashcards, and a 5-question quiz in one tap.'
                            : 'You are offline. Reconnect once to generate flashcards for this handout.'}
                        </p>
                      </div>
                      {isOnline && (
                        <button
                          type="button"
                          disabled={generatingPack}
                          onClick={() => void handleGenerateStudyPackHere()}
                          className="min-h-[44px] inline-flex items-center gap-1.5 px-5 rounded-lg text-xs font-semibold bg-[#2563EB] text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                        >
                          {generatingPack ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Sparkles className="w-4 h-4" />
                          )}
                          <span>
                            {generatingPack
                              ? 'Generating Flashcards...'
                              : 'Generate Breakdown + Flashcards + Quiz'}
                          </span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {/* Flip Surface */}
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={(e) => {
                          const target = e.target as HTMLElement | null;
                          if (target?.closest('a') || target?.closest('button')) return;
                          if (window.getSelection()?.toString()) return;
                          setFlipped((f) => !f);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setFlipped((f) => !f);
                          }
                        }}
                        aria-label={
                          flipped
                            ? 'Flashcard answer — tap to flip back'
                            : 'Flashcard prompt — tap to reveal answer'
                        }
                        className="kv-card-interactive w-full min-h-[240px] p-6 sm:p-8 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] hover:border-blue-500/60 transition-colors flex flex-col justify-between cursor-pointer select-text"
                      >
                        <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-slate-400 mb-3">
                          <span>{flipped ? 'Answer' : 'Prompt'}</span>
                          <div className="flex items-center gap-2">
                            <span>Tap to Flip</span>
                            {!activeCardEntry.isCachedOnly && onDeleteFlashcard && (
                              <button
                                type="button"
                                disabled={deletingCardId === activeCardEntry.card.id}
                                onClick={() => void handleDeleteCard(activeCardEntry.card)}
                                aria-label="Delete flashcard"
                                className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-md text-slate-400 hover:text-red-500 hover:bg-red-500/10 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>

                        <div key={`${activeCardEntry.card.id}_${flipped ? 'back' : 'front'}`} className="kv-tab-enter my-auto py-3 w-full">
                          {!flipped ? (
                            <div className="text-base sm:text-lg font-medium text-slate-900 dark:text-slate-100">
                              <MarkdownRenderer content={activeCardEntry.card.front} />
                            </div>
                          ) : (
                            <div className="space-y-3 w-full">
                              <div className="text-xs text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800 pb-2.5 opacity-80">
                                <MarkdownRenderer content={activeCardEntry.card.front} />
                              </div>
                              <div className="w-full">
                                <MarkdownRenderer content={activeCardEntry.card.back} />
                              </div>
                            </div>
                          )}
                        </div>

                        <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono">
                          <span>
                            {activeCardEntry.isCachedOnly
                              ? 'Offline Study Deck'
                              : `Interval: ${activeCardEntry.card.intervalDays}d · Reviews: ${activeCardEntry.card.repetitions}`}
                          </span>
                          <RotateCw className="w-3.5 h-3.5" />
                        </div>
                      </div>

                      {/* Controls */}
                      {!flipped ? (
                        <div className="flex items-center justify-between gap-3">
                          <button
                            type="button"
                            disabled={noteFlashcards.length <= 1}
                            onClick={() => {
                              setFlipped(false);
                              setCardIndex((i) =>
                                i - 1 < 0 ? noteFlashcards.length - 1 : i - 1
                              );
                            }}
                            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center gap-1 px-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] text-xs font-medium text-slate-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer"
                          >
                            <ChevronLeft className="w-4 h-4" />
                            <span>Prev</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setFlipped(true)}
                            className="min-h-[44px] flex-1 max-w-xs rounded-lg text-sm font-semibold bg-[#2563EB] text-white hover:bg-blue-700 cursor-pointer"
                          >
                            Show Answer
                          </button>

                          <button
                            type="button"
                            disabled={noteFlashcards.length <= 1}
                            onClick={() => {
                              setFlipped(false);
                              setCardIndex((i) => (i + 1) % noteFlashcards.length);
                            }}
                            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center gap-1 px-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] text-xs font-medium text-slate-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer"
                          >
                            <span>Next</span>
                            <ChevronRight className="w-4 h-4" />
                          </button>
                        </div>
                      ) : !activeCardEntry.isCachedOnly && onReviewFlashcard ? (
                        <div className="grid grid-cols-3 gap-2.5">
                          <button
                            type="button"
                            disabled={ratingSubmitting}
                            onClick={() => void handleRateCard('again')}
                            className="min-h-[48px] p-2.5 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 hover:bg-red-100 dark:hover:bg-red-950/50 disabled:opacity-50 text-center cursor-pointer transition-colors"
                          >
                            <span className="block text-sm font-semibold text-red-700 dark:text-red-300">
                              Again
                            </span>
                            <span className="block text-[11px] font-mono text-red-600/80 dark:text-red-400">
                              {previewAgain}d
                            </span>
                          </button>

                          <button
                            type="button"
                            disabled={ratingSubmitting}
                            onClick={() => void handleRateCard('good')}
                            className="min-h-[48px] p-2.5 rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 hover:bg-blue-100 dark:hover:bg-blue-950/50 disabled:opacity-50 text-center cursor-pointer transition-colors"
                          >
                            <span className="block text-sm font-semibold text-blue-700 dark:text-blue-300">
                              Good
                            </span>
                            <span className="block text-[11px] font-mono text-blue-600/80 dark:text-blue-400">
                              {previewGood}d
                            </span>
                          </button>

                          <button
                            type="button"
                            disabled={ratingSubmitting}
                            onClick={() => void handleRateCard('easy')}
                            className="min-h-[48px] p-2.5 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 hover:bg-emerald-100 dark:hover:bg-emerald-950/50 disabled:opacity-50 text-center cursor-pointer transition-colors"
                          >
                            <span className="block text-sm font-semibold text-emerald-700 dark:text-emerald-300">
                              Easy
                            </span>
                            <span className="block text-[11px] font-mono text-emerald-600/80 dark:text-emerald-400">
                              {previewEasy}d
                            </span>
                          </button>
                        </div>
                      ) : (
                        <div className="flex justify-center">
                          <button
                            type="button"
                            onClick={() => {
                              setFlipped(false);
                              setCardIndex((i) => (i + 1) % noteFlashcards.length);
                            }}
                            className="min-h-[44px] px-6 rounded-lg text-sm font-semibold bg-[#2563EB] text-white hover:bg-blue-700 cursor-pointer"
                          >
                            Next Flashcard
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div>
                  {quizLoading ? (
                    <div className="py-16 flex flex-col items-center justify-center gap-3 text-center">
                      <Loader2 className="w-6 h-6 animate-spin text-[#2563EB]" />
                      <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                        Building 5-question practice quiz...
                      </p>
                    </div>
                  ) : quizError ? (
                    <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl p-6 text-center space-y-4">
                      <p className="text-sm text-red-600 dark:text-red-400">{quizError}</p>
                      <button
                        type="button"
                        disabled={!isOnline}
                        onClick={() => void loadQuiz(note, true)}
                        className="min-h-[44px] inline-flex items-center gap-2 px-4 rounded-lg text-xs font-semibold bg-[#2563EB] text-white hover:bg-blue-700 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <RefreshCw className="w-4 h-4" />
                        <span>Retry Quiz</span>
                      </button>
                    </div>
                  ) : quizCompleted ? (
                    <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl p-6 sm:p-8 text-center space-y-5">
                      {(() => {
                        const displayScore = verifiedScore?.score ?? quizScore;
                        const displayTotal = verifiedScore?.total ?? questions.length;
                        const displayPassed =
                          displayTotal > 0 && displayScore / displayTotal >= 0.6;
                        return (
                          <>
                            <div
                              className={`mx-auto w-12 h-12 rounded-xl flex items-center justify-center ${
                                displayPassed
                                  ? 'bg-emerald-500/15 text-emerald-500'
                                  : 'bg-amber-500/15 text-amber-500'
                              }`}
                            >
                              <Award className="w-6 h-6" />
                            </div>

                            <div className="space-y-1.5">
                              <p
                                className={`text-xs font-semibold ${
                                  displayPassed
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-amber-600 dark:text-amber-400'
                                }`}
                              >
                                {displayPassed
                                  ? 'Handout Mastered'
                                  : 'Score 3/5 (60%) or higher to mark as Mastered'}
                              </p>
                              <h3 className="text-2xl font-bold text-slate-900 dark:text-slate-100">
                                <span className="font-mono tabular-nums">
                                  {displayScore} / {displayTotal}
                                </span>
                              </h3>
                              <p className="text-xs text-slate-500 dark:text-slate-400">
                                {submissionStatus === 'submitting'
                                  ? 'Saving your score...'
                                  : submissionStatus === 'pending'
                                  ? 'Saved offline — syncs automatically when back online.'
                                  : verifiedScore?.verified
                                  ? 'Score verified & saved.'
                                  : 'Saved to your study vault.'}
                              </p>
                            </div>
                          </>
                        );
                      })()}

                      <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
                        <button
                          type="button"
                          onClick={handleRetakeOfflineQuiz}
                          className="min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-lg text-xs font-semibold bg-[#2563EB] text-white hover:bg-blue-700 cursor-pointer"
                        >
                          <RotateCw className="w-4 h-4" />
                          <span>Retake Quiz</span>
                        </button>
                        {isOnline && (
                          <button
                            type="button"
                            onClick={() => void loadQuiz(note, true)}
                            className="min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <RefreshCw className="w-4 h-4" />
                            <span>New Questions</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setActiveTab('breakdown')}
                          className="min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <BookOpen className="w-4 h-4" />
                          <span>Review Breakdown</span>
                        </button>
                      </div>
                    </div>
                  ) : activeQuestion ? (
                    <div className="space-y-4">
                      {/* Practice Exam Controls */}
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <span>Independent Practice Exam · Cached Offline</span>
                        <div className="flex items-center gap-2">
                          {resumedSessionNotice && (
                            <button
                              type="button"
                              onClick={handleRetakeOfflineQuiz}
                              className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              Restart
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setTimedExamMode((t) => !t)}
                            className={`min-h-[36px] px-2.5 rounded-lg border font-mono tabular-nums cursor-pointer transition-colors ${
                              timedExamMode
                                ? 'border-[#2563EB] bg-[#2563EB]/10 text-[#2563EB] dark:text-blue-400 font-semibold'
                                : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                            }`}
                          >
                            {timedExamMode
                              ? `Timer: ${String(
                                  Math.floor(Math.max(0, 600 - examElapsedSeconds) / 60)
                                ).padStart(2, '0')}:${String(
                                  Math.max(0, 600 - examElapsedSeconds) % 60
                                ).padStart(2, '0')}`
                              : 'Timed Mode (10:00)'}
                          </button>
                        </div>
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                          <span>
                            Question {currentIdx + 1} of {questions.length}
                          </span>
                          <span>
                            Score: {quizScore} / {questions.length}
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                          <div
                            className="h-full bg-[#2563EB] transition-all duration-200"
                            style={{
                              width: `${
                                ((currentIdx + 1) / Math.max(1, questions.length)) * 100
                              }%`,
                            }}
                          />
                        </div>
                      </div>

                      <div key={`q_${currentIdx}`} className="kv-tab-enter bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
                        <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                          {activeQuestion.question}
                        </h3>

                        <div className="space-y-2.5">
                          {activeQuestion.options.map((opt, idx) => {
                            const isPicked = selectedOption === idx;
                            const isCorrect = idx === activeQuestion.correctIndex;
                            const showFeedback = selectedOption !== undefined;

                            let btnStyle =
                              'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1120] hover:border-blue-500/60 text-slate-800 dark:text-slate-200';
                            if (showFeedback) {
                              if (isCorrect) {
                                btnStyle =
                                  'border-emerald-500/70 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200';
                              } else if (isPicked) {
                                btnStyle =
                                  'border-red-500/70 bg-red-50 dark:bg-red-950/40 text-red-900 dark:text-red-200';
                              } else {
                                btnStyle =
                                  'border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 text-slate-500 dark:text-slate-400';
                              }
                            }

                            return (
                              <button
                                key={idx}
                                type="button"
                                disabled={showFeedback}
                                onClick={() => handleSelectOption(idx)}
                                className={`kv-pressable w-full min-h-[44px] text-left px-3.5 py-3 rounded-xl border text-sm flex items-start gap-3 transition-colors cursor-pointer disabled:cursor-default ${btnStyle}`}
                              >
                                <span className="font-mono text-xs font-semibold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 shrink-0 mt-0.5">
                                  {String.fromCharCode(65 + idx)}
                                </span>
                                <span className="flex-1 leading-relaxed">{opt}</span>
                                {showFeedback && isCorrect && (
                                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                                )}
                                {showFeedback && isPicked && !isCorrect && (
                                  <XCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                                )}
                              </button>
                            );
                          })}
                        </div>

                        {selectedOption !== undefined && (
                          <div className="kv-tab-enter pt-3 border-t border-slate-200 dark:border-slate-800 space-y-4">
                            <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-[#0B1120] border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300 leading-relaxed space-y-1.5">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-semibold text-slate-900 dark:text-slate-100">
                                  {selectedOption === activeQuestion.correctIndex
                                    ? 'Correct Answer · Why Distractors Fail'
                                    : 'Explanation & Distractor Traps'}
                                </span>
                                {activeQuestion.sourceRef && (
                                  <span className="font-mono text-[11px] text-blue-600 dark:text-blue-400">
                                    Ref: {activeQuestion.sourceRef}
                                  </span>
                                )}
                              </div>
                              <p>{activeQuestion.explanation}</p>
                            </div>

                            <div className="flex justify-end">
                              <button
                                type="button"
                                onClick={handleNextOrFinishQuiz}
                                className="min-h-[44px] inline-flex items-center gap-1.5 px-5 rounded-lg text-sm font-semibold bg-[#2563EB] text-white hover:bg-blue-700 cursor-pointer"
                              >
                                <span>
                                  {currentIdx < questions.length - 1
                                    ? 'Next Question'
                                    : 'Finish Quiz'}
                                </span>
                                <ChevronRight className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          )}

          {/* TAB 3: ASK AI (STRICTLY GROUNDED IN THIS HANDOUT) */}
          {activeTab === 'ask_ai' && (
            <div key="tab-ask-ai" className="kv-tab-enter max-w-2xl mx-auto flex flex-col gap-4">
              <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5 min-w-0">
                  <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Handout Tutor · Strictly Grounded in {note.courseCode}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Answers from "{note.title}" with page/slide citations &amp; worked steps.
                  </p>
                </div>
                {onAskAi && (
                  <button
                    type="button"
                    onClick={() => onAskAi(note)}
                    className="min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Multi-Note Ask AI</span>
                  </button>
                )}
              </div>

              {chatError && (
                <div
                  role="alert"
                  className="px-3.5 py-2.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-2"
                >
                  <span>{chatError}</span>
                  <button
                    type="button"
                    onClick={() => setChatError(null)}
                    className="min-h-[44px] px-3 underline shrink-0 cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
              )}

              {/* Conversation History */}
              {chatMessages.length === 0 ? (
                <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    Quick prompts for this handout:
                  </p>
                  <div className="grid grid-cols-1 gap-2">
                    {[
                      'Walk through any worked calculations step by step with units.',
                      'List the exact definitions and formulas lecturers grade on here.',
                      'What trick questions or exam traps appear in this handout?',
                    ].map((quickPrompt) => (
                      <button
                        key={quickPrompt}
                        type="button"
                        onClick={() => void handleSendNoteChat(quickPrompt)}
                        className="min-h-[44px] px-3.5 py-2.5 text-left text-xs sm:text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] text-slate-800 dark:text-slate-200 hover:border-[#2563EB]/60 cursor-pointer transition-colors"
                      >
                        {quickPrompt}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {chatMessages.map((msg) => (
                    <div
                      key={msg.id}
                      className={`rounded-xl p-4 text-sm ${
                        msg.role === 'user'
                          ? 'bg-[#2563EB] text-white ml-6 sm:ml-14'
                          : 'bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 mr-2 sm:mr-8'
                      }`}
                    >
                      {msg.role === 'user' ? (
                        <p className="leading-relaxed whitespace-pre-wrap">{msg.text}</p>
                      ) : msg.text ? (
                        <MarkdownRenderer content={msg.text} />
                      ) : (
                        <div className="inline-flex items-center gap-2 text-xs text-slate-500">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#2563EB]" />
                          <span>{chatStatus || 'Reading handout...'}</span>
                        </div>
                      )}
                    </div>
                  ))}
                  <div ref={chatBottomRef} />
                </div>
              )}

              {/* Prompt Input Form */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSendNoteChat();
                }}
                className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl p-2.5 flex items-end gap-2 sticky bottom-0"
              >
                <textarea
                  rows={2}
                  value={chatDraft}
                  onChange={(e) => setChatDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSendNoteChat();
                    }
                  }}
                  placeholder={
                    isOnline
                      ? 'Ask a question from this handout...'
                      : 'Offline — search saved breakdown & notes...'
                  }
                  className="flex-1 min-h-[44px] max-h-32 px-3 py-2 text-sm rounded-lg bg-slate-50 dark:bg-[#0B1120] border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 resize-none"
                />
                {chatStreaming ? (
                  <button
                    type="button"
                    onClick={() => chatAbortRef.current?.abort()}
                    aria-label="Stop response"
                    className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg bg-red-600 text-white hover:bg-red-700 cursor-pointer shrink-0"
                  >
                    <Square className="w-4 h-4 fill-current" />
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={!chatDraft.trim()}
                    aria-label="Send question"
                    className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg bg-[#2563EB] text-white hover:bg-blue-700 disabled:opacity-45 cursor-pointer shrink-0"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                )}
              </form>
            </div>
          )}

          {/* TAB 4: STUDY PLAN (OFFLINE CHECK-OFFS & COUNTDOWN) */}
          {activeTab === 'study_plan' && (
            <div key="tab-study-plan" className="kv-tab-enter max-w-2xl mx-auto space-y-4">
              {/* Exam-Countdown Generator Card */}
              <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-100">
                      Exam-Countdown Revision Schedule
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Saved offline under your account for 1-tap check-offs anywhere.
                    </p>
                  </div>
                  {onOpenPlanner && (
                    <button
                      type="button"
                      onClick={onOpenPlanner}
                      className="min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Full Planner</span>
                    </button>
                  )}
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                  <div className="flex-1 flex items-center gap-2">
                    <label
                      htmlFor="note-exam-date"
                      className="text-xs font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap"
                    >
                      Test / Exam Date:
                    </label>
                    <input
                      id="note-exam-date"
                      type="date"
                      value={planExamDate}
                      min={getTodayDateKey()}
                      onChange={(e) => setPlanExamDate(e.target.value)}
                      className="min-h-[44px] flex-1 px-3 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={buildingNotePlan}
                    onClick={() => void handleBuildCountdownPlan()}
                    className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-4 rounded-lg text-xs font-semibold bg-[#2563EB] text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    {buildingNotePlan ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Sparkles className="w-4 h-4" />
                    )}
                    <span>
                      {buildingNotePlan ? 'Building Plan...' : 'Build Countdown Plan'}
                    </span>
                  </button>
                </div>

                {planNotice && (
                  <p className="text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 rounded-lg px-3 py-2">
                    {planNotice}
                  </p>
                )}
                {planError && (
                  <p className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-lg px-3 py-2">
                    {planError}
                  </p>
                )}
              </div>

              {/* Offline Task Checklist */}
              <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Revision Checklist ({note.courseCode})
                  </span>
                  <span className="text-xs font-mono text-emerald-600 dark:text-emerald-400">
                    Saved Offline
                  </span>
                </div>

                {scopedTodos.length > 0 ? (
                  <ul className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {scopedTodos.map((todo) => (
                      <li
                        key={todo.id}
                        className="py-2.5 flex items-start justify-between gap-2.5"
                      >
                        <button
                          type="button"
                          onClick={() => void onToggleTodo?.(todo)}
                          className="flex-1 min-h-[44px] flex items-start gap-3 text-left cursor-pointer"
                        >
                          {todo.completed ? (
                            <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" />
                          ) : (
                            <Circle className="w-5 h-5 text-slate-400 shrink-0 mt-0.5" />
                          )}
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <p
                              className={`text-sm font-medium ${
                                todo.completed
                                  ? 'line-through text-slate-400 dark:text-slate-500'
                                  : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {todo.title}
                            </p>
                            {todo.notes && (
                              <p className="text-xs text-slate-500 dark:text-slate-400">
                                {todo.notes}
                              </p>
                            )}
                            <p className="text-[11px] font-mono text-slate-400 tabular-nums">
                              {todo.scheduledDate} · {todo.durationMinutes} min
                            </p>
                          </div>
                        </button>
                        {onDeleteTodo && (
                          <button
                            type="button"
                            onClick={() => void onDeleteTodo(todo)}
                            aria-label={`Delete ${todo.title}`}
                            className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-500/10 cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : localFallbackTasks.length > 0 ? (
                  <ul className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {localFallbackTasks.map((task, idx) => (
                      <li key={`${task.title}_${idx}`} className="py-2.5">
                        <button
                          type="button"
                          onClick={() => handleToggleCachedPlanTask(idx)}
                          className="w-full min-h-[44px] flex items-start gap-3 text-left cursor-pointer"
                        >
                          {task.completed ? (
                            <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" />
                          ) : (
                            <Circle className="w-5 h-5 text-slate-400 shrink-0 mt-0.5" />
                          )}
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <p
                              className={`text-sm font-medium ${
                                task.completed
                                  ? 'line-through text-slate-400 dark:text-slate-500'
                                  : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {task.title}
                            </p>
                            {task.notes && (
                              <p className="text-xs text-slate-500 dark:text-slate-400">
                                {task.notes}
                              </p>
                            )}
                            <p className="text-[11px] font-mono text-slate-400 tabular-nums">
                              {task.scheduledDate} · {task.durationMinutes} min
                            </p>
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-slate-500 dark:text-slate-400 py-2">
                    No tasks scheduled for this handout yet. Tap &ldquo;Build Countdown Plan&rdquo; above or add a quick target below.
                  </p>
                )}

                {/* Quick Add Offline Revision Task */}
                <form
                  onSubmit={(e) => void handleQuickAddNoteTask(e)}
                  className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
                >
                  <input
                    type="text"
                    maxLength={VAULT_LIMITS.TITLE_MAX}
                    value={newTaskTitle}
                    onChange={(e) => setNewTaskTitle(e.target.value)}
                    placeholder="Add quick revision task..."
                    className="flex-1 min-h-[44px] px-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100"
                  />
                  <div className="flex items-center gap-2">
                    <input
                      type="date"
                      value={newTaskDate}
                      onChange={(e) => setNewTaskDate(e.target.value)}
                      aria-label="Task date"
                      className="min-h-[44px] px-2.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100"
                    />
                    <select
                      value={newTaskDuration}
                      onChange={(e) => setNewTaskDuration(Number(e.target.value))}
                      aria-label="Duration minutes"
                      className="min-h-[44px] px-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100"
                    >
                      <option value={20}>20m</option>
                      <option value={30}>30m</option>
                      <option value={45}>45m</option>
                      <option value={60}>60m</option>
                    </select>
                    <button
                      type="submit"
                      disabled={!newTaskTitle.trim() || addingTask}
                      className="min-h-[44px] inline-flex items-center gap-1 px-3.5 rounded-lg text-xs font-semibold bg-[#2563EB] text-white hover:bg-blue-700 disabled:opacity-45 cursor-pointer whitespace-nowrap"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add</span>
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
