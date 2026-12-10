import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Award,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Edit3,
  Layers,
  Loader2,
  MessageSquareText,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
  Sparkles,
  StickyNote,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { formatExactError } from '../lib/firebase';
import {
  getCachedQuiz,
  getCachedStudyPack,
  saveCachedQuiz,
  saveCachedStudyPack,
} from '../lib/offlineFiles';
import {
  generateQuizViaApi,
  generateStudyPackViaApi,
  resolveNoteBlob,
} from '../lib/vaultService';
import { capCleanTextForAiPayload } from '../lib/textNormalization';
import {
  composeNoteContentWithBreakdown,
  computeNextSm2Schedule,
  extractSlideCountFromNote,
  formatBytes,
  formatDateMs,
  getNoteFileTypeBadge,
  normalizeCourseCode,
  splitNoteBreakdownAndText,
  VAULT_LIMITS,
  type Flashcard,
  type FlashcardRating,
  type LectureNote,
  type QuizQuestion,
} from '../types/vault';
import type { QuizCompletionMeta, QuizSubmissionStatus } from './PracticeModal';
import { MarkdownRenderer } from './MarkdownRenderer';

export type StudyViewerTab = 'breakdown' | 'flashcards' | 'quiz' | 'original';

interface DocumentReaderModalProps {
  storageUserId: string;
  isCloudConnected: boolean;
  isOnline?: boolean;
  isOfflineReady?: boolean;
  note: LectureNote | null;
  initialViewMode?: StudyViewerTab;
  courseColor?: string;
  flashcards?: Flashcard[];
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

export function DocumentReaderModal({
  storageUserId,
  isCloudConnected,
  isOnline = true,
  isOfflineReady = false,
  note,
  initialViewMode = 'breakdown',
  courseColor = '#2563EB',
  flashcards = [],
  onClose,
  onUpdateNote,
  onCreateFlashcard,
  onReviewFlashcard,
  onDeleteFlashcard,
  onAskAi,
  onMasterNote,
}: DocumentReaderModalProps) {
  const [viewMode, setViewMode] = useState<StudyViewerTab>(initialViewMode);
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

  const quizRequestSeqRef = useRef(0);
  const submittingLockRef = useRef(false);

  const cachedStudyPack = useMemo(
    () => (note ? getCachedStudyPack(storageUserId, note.id) : null),
    [storageUserId, note?.id, generatingPack, questions.length]
  );

  // Reset modal state on note change or initial tab change
  useEffect(() => {
    if (!note) return;
    let revoked = false;
    let origUrl: string | null = null;
    let textUrl: string | null = null;

    setViewMode(initialViewMode);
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

    // Hydrate cached quiz immediately if available
    const cachedQ =
      getCachedQuiz(storageUserId, note.id) ||
      getCachedStudyPack(storageUserId, note.id)?.quiz ||
      null;
    if (cachedQ && Array.isArray(cachedQ.questions) && cachedQ.questions.length > 0) {
      setQuestions(cachedQ.questions);
      setQuizToken(cachedQ.quizToken);
    } else {
      setQuestions([]);
      setQuizToken(undefined);
    }
    setQuizAttemptId(`quiz_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
    setCurrentIdx(0);
    setAnswers({});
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

      const cappedText = !isPlaceholderText
        ? capCleanTextForAiPayload(text, 50_000)
        : text;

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

  // Auto-load quiz if user switches to quiz tab and none cached yet
  useEffect(() => {
    if (!note || viewMode !== 'quiz') return;
    if (questions.length === 0 && !quizLoading && !quizError) {
      void loadQuiz(note, false);
    }
  }, [viewMode, note, questions.length, quizLoading, quizError, loadQuiz]);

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
      if (viewMode !== 'flashcards' || !activeCardEntry) return;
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
  }, [note, saving, onClose, viewMode, activeCardEntry, flipped, handleRateCard]);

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
      questions.length > 0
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

      if (onCreateFlashcard && pack.flashcards?.length && flashcards.filter((c) => c.noteId === note.id).length === 0) {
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
    setQuizAttemptId(`quiz_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
    setCurrentIdx(0);
    setAnswers({});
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
        className="w-full max-w-4xl h-[100dvh] sm:h-[90vh] bg-white dark:bg-[#111827] border-0 sm:border border-slate-200 dark:border-slate-800 rounded-none sm:rounded-xl shadow-2xl flex flex-col overflow-hidden"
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

        {/* Unified 4-Tab Bar */}
        <div className="px-4 sm:px-5 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] flex items-center justify-between gap-2 shrink-0 overflow-x-auto">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setViewMode('breakdown')}
              className={`min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-lg text-xs sm:text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                viewMode === 'breakdown'
                  ? 'bg-[#2563EB] text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
              }`}
            >
              <BookOpen className="w-4 h-4 shrink-0" />
              <span>Breakdown</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setViewMode('flashcards');
                setEditing(false);
              }}
              className={`min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-lg text-xs sm:text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                viewMode === 'flashcards'
                  ? 'bg-[#2563EB] text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
              }`}
            >
              <Layers className="w-4 h-4 shrink-0" />
              <span>
                Flashcards{noteFlashcards.length > 0 ? ` (${noteFlashcards.length})` : ''}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setViewMode('quiz');
                setEditing(false);
              }}
              className={`min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-lg text-xs sm:text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                viewMode === 'quiz'
                  ? 'bg-[#2563EB] text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
              }`}
            >
              <Award className="w-4 h-4 shrink-0" />
              <span>5-Q Quiz</span>
            </button>

            {onAskAi && (
              <button
                type="button"
                onClick={() => onAskAi(note)}
                className="min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-lg text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
              >
                <MessageSquareText className="w-4 h-4 text-emerald-500 shrink-0" />
                <span>Ask AI</span>
              </button>
            )}

            {(isPdf || isImage) && (hasBinaryViewer || loadingBlob) && (
              <button
                type="button"
                onClick={() => {
                  setViewMode('original');
                  setEditing(false);
                }}
                className={`min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-lg text-xs sm:text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  viewMode === 'original'
                    ? 'bg-[#2563EB] text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                }`}
              >
                <span>Original</span>
              </button>
            )}
          </div>

          {savedFlag && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400 shrink-0">
              <Check className="w-3.5 h-3.5" />
              <span>Saved</span>
            </span>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto bg-slate-50/70 dark:bg-[#0B1120] p-4 sm:p-6">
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

          {viewMode === 'breakdown' && (
            <div className="max-w-3xl mx-auto space-y-4">
              {!editing && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {!effectiveBreakdown && isOnline && (
                      <button
                        type="button"
                        disabled={generatingPack}
                        onClick={() => void handleGenerateStudyPackHere()}
                        className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-lg text-xs font-semibold bg-[#2563EB] text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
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
                      onClick={() => setViewMode('flashcards')}
                      className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Layers className="w-3.5 h-3.5 text-amber-500" />
                      <span>Practice Flashcards</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setViewMode('quiz')}
                      className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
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

          {viewMode === 'flashcards' && (
            <div className="max-w-2xl mx-auto space-y-4">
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
                      placeholder="e.g., State Ohm's Law..."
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
                      placeholder="e.g., V = I * R..."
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
                    className="w-full min-h-[240px] p-6 sm:p-8 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] hover:border-blue-500/60 transition-colors flex flex-col justify-between cursor-pointer select-text"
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

                    <div className="my-auto py-3 w-full">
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
          )}

          {viewMode === 'quiz' && (
            <div className="max-w-2xl mx-auto">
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
                    const displayPassed = displayTotal > 0 && displayScore / displayTotal >= 0.6;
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
                      onClick={() => setViewMode('breakdown')}
                      className="min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <BookOpen className="w-4 h-4" />
                      <span>Review Breakdown</span>
                    </button>
                  </div>
                </div>
              ) : activeQuestion ? (
                <div className="space-y-4">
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
                          width: `${((currentIdx + 1) / Math.max(1, questions.length)) * 100}%`,
                        }}
                      />
                    </div>
                  </div>

                  <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-6 space-y-4">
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
                            className={`w-full min-h-[44px] text-left px-3.5 py-3 rounded-lg border text-sm flex items-start gap-3 transition-colors cursor-pointer disabled:cursor-default ${btnStyle}`}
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
                      <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-4">
                        <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-[#0B1120] border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300 leading-relaxed space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-slate-900 dark:text-slate-100">
                              {selectedOption === activeQuestion.correctIndex
                                ? 'Correct Answer'
                                : 'Explanation'}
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

          {viewMode === 'original' && (
            <div className="max-w-4xl mx-auto h-full">
              {loadingBlob ? (
                <div className="h-full min-h-[300px] flex items-center justify-center gap-2 text-xs text-slate-500">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Loading original handout...</span>
                </div>
              ) : hasBinaryViewer ? (
                isPdf ? (
                  <iframe
                    src={originalBlobUrl!}
                    title={note.fileName}
                    className="w-full h-full min-h-[460px] rounded-lg border border-slate-200 dark:border-slate-800 bg-white"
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
              ) : (
                <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl p-6 text-center text-sm text-slate-500 dark:text-slate-400">
                  Original binary preview is not available offline for this file. Switch to Breakdown to read it.
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
