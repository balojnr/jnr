import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Award,
  Calculator,
  CheckCircle2,
  ChevronRight,
  HelpCircle,
  Loader2,
  MessageSquareText,
  RefreshCw,
  X,
  XCircle,
} from 'lucide-react';
import { formatExactError } from '../lib/firebase';
import {
  getCachedQuantLab,
  getCachedQuiz,
  saveCachedQuantLab,
  saveCachedQuiz,
} from '../lib/offlineFiles';
import { generateQuantLabViaApi, generateQuizViaApi, resolveNoteBlob } from '../lib/vaultService';
import {
  isPptxNote,
  type LectureNote,
  type QuantLabResponse,
  type QuizQuestion,
} from '../types/vault';

export type PracticeMode = 'quiz' | 'quant';

export interface QuizCompletionMeta {
  attemptId: string;
  quizToken?: string;
  answers: Array<number | null>;
}

export interface QuizSubmissionStatus {
  syncStatus: 'synced' | 'pending';
  verified: boolean;
  score?: number;
  total?: number;
}

interface PracticeModalProps {
  storageUserId: string;
  isCloudConnected: boolean;
  isOnline?: boolean;
  note: LectureNote | null;
  initialMode: PracticeMode;
  courseColor?: string;
  onClose: () => void;
  onMasterNote: (
    note: LectureNote,
    score: number,
    total: number,
    meta?: QuizCompletionMeta
  ) => Promise<QuizSubmissionStatus | void> | void;
  onAskAI: (note: LectureNote) => void;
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

function parseNumericInput(raw: string): number | null {
  const cleaned = raw.replace(/[$,%\s,]/g, '').trim();
  if (!cleaned) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

export function PracticeModal({
  storageUserId,
  isCloudConnected,
  isOnline = true,
  note,
  initialMode,
  courseColor = '#2563EB',
  onClose,
  onMasterNote,
  onAskAI,
}: PracticeModalProps) {
  const [mode, setMode] = useState<PracticeMode>(initialMode);

  // Quiz state
  const [quizLoading, setQuizLoading] = useState(false);
  const [quizStatus, setQuizStatus] = useState('Building 5-question exam quiz...');
  const [quizError, setQuizError] = useState<string | null>(null);
  const [questions, setQuestions] = useState<QuizQuestion[]>([]);
  const [quizToken, setQuizToken] = useState<string | undefined>(undefined);
  const [quizAttemptId, setQuizAttemptId] = useState<string>('');
  const [currentIdx, setCurrentIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [quizCompleted, setQuizCompleted] = useState(false);
  const [submissionStatus, setSubmissionStatus] = useState<'idle' | 'submitting' | 'synced' | 'pending'>('idle');
  const [verifiedScore, setVerifiedScore] = useState<{ score: number; total: number; verified: boolean } | null>(null);

  // Quant Lab state
  const [quantLoading, setQuantLoading] = useState(false);
  const [quantStatus, setQuantStatus] = useState('Extracting formulas & generating fresh numbers...');
  const [quantError, setQuantError] = useState<string | null>(null);
  const [quantData, setQuantData] = useState<QuantLabResponse | null>(null);
  const [userAnswer, setUserAnswer] = useState('');
  const [checkResult, setCheckResult] = useState<'idle' | 'correct' | 'incorrect'>('idle');
  const [showHint, setShowHint] = useState(false);
  const [revealedSteps, setRevealedSteps] = useState(0);
  const quizRequestSeqRef = useRef(0);
  const quantRequestSeqRef = useRef(0);
  const submittingLockRef = useRef(false);

  const resolveNotePayload = useCallback(async (targetNote: LectureNote) => {
    let base64Data: string | undefined;
    const text = targetNote.contentText?.trim() || '';
    const isPptx = isPptxNote(targetNote);
    const isPlaceholderText =
      !isPptx &&
      (text.length < 20 ||
        text.startsWith('Original file "') ||
        text.startsWith('PDF file "') ||
        text.startsWith('Word document "') ||
        text.startsWith('Word document saved in your private Vault'));
    if (isPlaceholderText) {
      const blob = await resolveNoteBlob(storageUserId, isCloudConnected, targetNote);
      if (blob && blob.size <= 3 * 1024 * 1024) {
        base64Data = await readBlobAsBase64(blob);
      }
    }
    return {
      title: targetNote.title,
      courseCode: targetNote.courseCode,
      fileName: targetNote.fileName,
      mimeType: targetNote.mimeType,
      contentText: targetNote.contentText,
      base64Data,
    };
  }, [storageUserId, isCloudConnected]);

  const loadQuiz = useCallback(
    async (targetNote: LectureNote) => {
      const reqId = ++quizRequestSeqRef.current;
      setQuizLoading(true);
      setQuizError(null);
      setQuizStatus('Building 5-question exam quiz...');
      setQuizToken(undefined);
      setQuizAttemptId(`quiz_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
      setCurrentIdx(0);
      setAnswers({});
      setQuizCompleted(false);
      setSubmissionStatus('idle');
      setVerifiedScore(null);
      submittingLockRef.current = false;

      if (!isOnline) {
        const cached = getCachedQuiz(storageUserId, targetNote.id);
        if (cached && cached.questions.length > 0) {
          setQuestions(cached.questions);
          setQuizToken(cached.quizToken);
          setQuizLoading(false);
          return;
        }
        setQuizError(
          'You are offline and no 5-Q quiz has been cached for this note yet. Connect to the internet once to generate it.'
        );
        setQuizLoading(false);
        return;
      }

      const timer = window.setTimeout(() => {
        if (quizRequestSeqRef.current === reqId) {
          setQuizStatus('Finalizing exam questions...');
        }
      }, 1500);

      try {
        const payload = await resolveNotePayload(targetNote);
        const result = await generateQuizViaApi({
          noteId: targetNote.id,
          ...payload,
        });
        if (quizRequestSeqRef.current !== reqId) return;
        if (!Array.isArray(result.questions) || result.questions.length === 0) {
          throw new Error('Quiz generator returned no questions. Please tap Retry Quiz.');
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
        window.clearTimeout(timer);
        if (quizRequestSeqRef.current === reqId) {
          setQuizLoading(false);
        }
      }
    },
    [isOnline, resolveNotePayload, storageUserId]
  );

  const loadQuantLab = useCallback(
    async (targetNote: LectureNote, focusFormula?: string, previousPrompt?: string) => {
      const reqId = ++quantRequestSeqRef.current;
      setQuantLoading(true);
      setQuantError(null);
      setQuantStatus('Extracting formulas & generating fresh numbers...');
      setUserAnswer('');
      setCheckResult('idle');
      setShowHint(false);
      setRevealedSteps(0);

      if (!isOnline) {
        const cached = getCachedQuantLab(storageUserId, targetNote.id);
        if (cached?.problem?.prompt) {
          setQuantData(cached);
          setQuantLoading(false);
          return;
        }
        setQuantError(
          'You are offline and no Quant Lab problem has been cached for this note yet. Connect to the internet once to generate it.'
        );
        setQuantLoading(false);
        return;
      }

      const timer = window.setTimeout(() => {
        if (quantRequestSeqRef.current === reqId) {
          setQuantStatus('Verifying calculation steps...');
        }
      }, 1800);

      try {
        const payload = await resolveNotePayload(targetNote);
        const result = await generateQuantLabViaApi({
          ...payload,
          focusFormula,
          previousPrompt,
        });
        if (quantRequestSeqRef.current !== reqId) return;
        if (!result?.problem || !result.problem.prompt) {
          throw new Error('Quant Lab returned an incomplete problem. Please retry.');
        }
        const normalized: QuantLabResponse = {
          ...result,
          formulas: Array.isArray(result.formulas) ? result.formulas : [],
          problem: {
            ...result.problem,
            givenValues: Array.isArray(result.problem.givenValues) ? result.problem.givenValues : [],
            steps: Array.isArray(result.problem.steps) ? result.problem.steps : [],
          },
        };
        setQuantData(normalized);
        saveCachedQuantLab(storageUserId, targetNote.id, normalized);
      } catch (err) {
        if (quantRequestSeqRef.current !== reqId) return;
        const cached = getCachedQuantLab(storageUserId, targetNote.id);
        if (cached?.problem?.prompt) {
          setQuantData(cached);
        } else {
          setQuantError(formatExactError(err) || 'Unable to load Quant Lab.');
        }
      } finally {
        window.clearTimeout(timer);
        if (quantRequestSeqRef.current === reqId) {
          setQuantLoading(false);
        }
      }
    },
    [isOnline, resolveNotePayload, storageUserId]
  );

  useEffect(() => {
    if (!note) {
      quizRequestSeqRef.current++;
      quantRequestSeqRef.current++;
      return;
    }
    setMode(initialMode);
    setQuestions([]);
    setQuantData(null);
    if (initialMode === 'quiz') {
      void loadQuiz(note);
    } else {
      void loadQuantLab(note);
    }
  }, [note?.id, initialMode, loadQuiz, loadQuantLab]);

  useEffect(() => {
    if (!note) return;
    if (mode === 'quiz' && questions.length === 0 && !quizLoading && !quizError) {
      void loadQuiz(note);
    }
    if (mode === 'quant' && !quantData && !quantLoading && !quantError) {
      void loadQuantLab(note);
    }
  }, [mode, note, questions.length, quizLoading, quizError, quantData, quantLoading, quantError, loadQuiz, loadQuantLab]);

  useEffect(() => {
    if (!note) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [note, onClose]);

  if (!note) return null;

  const activeQuestion = questions[currentIdx];
  const selectedOption = answers[currentIdx];
  const score = questions.reduce(
    (acc, q, idx) => (answers[idx] === q.correctIndex ? acc + 1 : acc),
    0
  );

  const handleSelectOption = (optionIdx: number) => {
    if (selectedOption !== undefined || quizCompleted) return;
    setAnswers((prev) => ({ ...prev, [currentIdx]: optionIdx }));
  };

  const handleNextOrFinish = () => {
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

  const handleCheckQuantAnswer = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quantData || !userAnswer.trim()) return;
    const expectedNum = quantData.problem.numericAnswer;
    const parsedUser = parseNumericInput(userAnswer);

    if (parsedUser !== null && Number.isFinite(expectedNum)) {
      const tolerance = Math.max(0.05, Math.abs(expectedNum) * 0.025);
      if (Math.abs(parsedUser - expectedNum) <= tolerance) {
        setCheckResult('correct');
        return;
      }
      // Also handle decimal vs percent input (e.g., 0.131 vs 13.1%)
      if (
        quantData.problem.targetUnit.includes('%') &&
        Math.abs(parsedUser * 100 - expectedNum) <= tolerance
      ) {
        setCheckResult('correct');
        return;
      }
    }

    const normUser = userAnswer.trim().toLowerCase();
    const normExpected = quantData.problem.expectedAnswer.trim().toLowerCase();
    setCheckResult(normUser === normExpected ? 'correct' : 'incorrect');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-5 bg-slate-950/75 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="practice-modal-title"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl max-h-[92vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-xs mb-1">
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md font-mono font-semibold bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200">
                <span
                  className="w-2 h-2 rounded-xs"
                  style={{ backgroundColor: courseColor }}
                />
                <span>{note.courseCode}</span>
              </span>
              {(note.mastered || (quizCompleted && questions.length > 0 && score / questions.length >= 0.6)) && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                  <Award className="w-3 h-3" />
                  <span>Mastered</span>
                </span>
              )}
            </div>
            <h2
              id="practice-modal-title"
              className="text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100 truncate"
            >
              {note.title}
            </h2>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Mode Switcher */}
            <div className="inline-flex p-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200/70 dark:border-slate-700/60">
              <button
                type="button"
                onClick={() => setMode('quiz')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  mode === 'quiz'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Award className="w-3.5 h-3.5" />
                <span>5-Question Quiz</span>
              </button>
              <button
                type="button"
                onClick={() => setMode('quant')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  mode === 'quant'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Calculator className="w-3.5 h-3.5" />
                <span>Quant Lab</span>
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close practice modal"
              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-6 bg-slate-50/50 dark:bg-slate-950/40">
          {mode === 'quiz' ? (
            quizLoading ? (
              <div className="py-20 flex flex-col items-center justify-center gap-3 text-center">
                <Loader2 className="w-6 h-6 animate-spin text-blue-600 dark:text-blue-400" />
                <p className="text-sm font-medium text-slate-700 dark:text-slate-200">{quizStatus}</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Generating 5 exam questions grounded in this lecture note.
                </p>
              </div>
            ) : quizError ? (
              <div className="max-w-lg mx-auto py-12 text-center space-y-4">
                <p className="text-sm text-red-600 dark:text-red-400">{quizError}</p>
                <button
                  type="button"
                  disabled={!isOnline}
                  onClick={() => void loadQuiz(note)}
                  title={!isOnline ? 'Connect to internet to generate a new quiz' : undefined}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry Quiz</span>
                </button>
              </div>
            ) : quizCompleted ? (
              <div className="max-w-xl mx-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 sm:p-8 text-center space-y-5">
                {(() => {
                  const displayScore = verifiedScore?.score ?? score;
                  const displayTotal = verifiedScore?.total ?? questions.length;
                  const displayPassed = displayTotal > 0 && displayScore / displayTotal >= 0.6;
                  return (
                    <>
                      {displayPassed ? (
                        <>
                          <div className="mx-auto w-12 h-12 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center">
                            <Award className="w-6 h-6 text-emerald-600 dark:text-emerald-400" />
                          </div>
                          <div className="space-y-1.5">
                            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Note Marked as Mastered</span>
                            </div>
                            <h3 className="text-xl font-bold text-slate-900 dark:text-slate-100">
                              Quiz Complete: <span className="font-mono tabular-nums">{displayScore} / {displayTotal}</span>
                            </h3>
                            <p className="text-sm text-slate-600 dark:text-slate-300">
                              Your {note.courseCode} course readiness progress bar has been updated automatically.
                            </p>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="mx-auto w-12 h-12 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center">
                            <Award className="w-6 h-6 text-amber-600 dark:text-amber-400" />
                          </div>
                          <div className="space-y-1.5">
                            <span className="text-xs font-semibold text-amber-700 dark:text-amber-300 block">
                              Score 60%+ (3/5) to unlock Mastered
                            </span>
                            <h3 className="text-xl font-bold text-slate-900 dark:text-slate-100">
                              Quiz Complete: <span className="font-mono tabular-nums">{displayScore} / {displayTotal}</span>
                            </h3>
                            <p className="text-sm text-slate-600 dark:text-slate-300">
                              Review the note or try Quant Lab / AI Chat, then retake the quiz to master this topic.
                            </p>
                          </div>
                        </>
                      )}

                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {submissionStatus === 'submitting'
                          ? 'Saving and verifying your quiz answers...'
                          : submissionStatus === 'pending'
                          ? 'Saved safely on this device — will sync automatically when back online.'
                          : verifiedScore?.verified
                          ? 'Attempt verified & saved to your cloud account.'
                          : isCloudConnected
                          ? 'Attempt saved to your vault.'
                          : 'Saved to this browser session.'}
                      </p>
                    </>
                  );
                })()}

                <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
                  <button
                    type="button"
                    disabled={!isOnline}
                    onClick={() => void loadQuiz(note)}
                    title={!isOnline ? 'Connect to internet to generate a new quiz' : undefined}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>New 5-Question Quiz</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setMode('quant')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                  >
                    <Calculator className="w-3.5 h-3.5" />
                    <span>Open Quant Lab</span>
                  </button>
                  <button
                    type="button"
                    disabled={!isOnline}
                    onClick={() => {
                      onClose();
                      onAskAI(note);
                    }}
                    title={!isOnline ? 'Connect to internet to use Ask AI' : undefined}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <MessageSquareText className="w-3.5 h-3.5" />
                    <span>Discuss in AI Chat</span>
                  </button>
                </div>
              </div>
            ) : activeQuestion ? (
              <div className="max-w-2xl mx-auto space-y-5">
                {/* Progress Header */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    <span>Question {currentIdx + 1} of {questions.length}</span>
                    <span>Score: {score} / {questions.length}</span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-blue-600 transition-all duration-200"
                      style={{ width: `${((currentIdx + 1) / Math.max(1, questions.length)) * 100}%` }}
                    />
                  </div>
                </div>

                {/* Question Card */}
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-6 space-y-4">
                  <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                    {activeQuestion.question}
                  </h3>

                  <div className="space-y-2.5">
                    {activeQuestion.options.map((opt, idx) => {
                      const isPicked = selectedOption === idx;
                      const isCorrect = idx === activeQuestion.correctIndex;
                      const showFeedback = selectedOption !== undefined;

                      let btnStyle =
                        'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/60 hover:border-blue-500/60 text-slate-800 dark:text-slate-200';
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
                          className={`w-full text-left px-4 py-3 rounded-lg border text-sm flex items-start gap-3 transition-colors cursor-pointer disabled:cursor-default ${btnStyle}`}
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
                      <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                        <span className="font-semibold text-slate-900 dark:text-slate-100 block mb-1">
                          {selectedOption === activeQuestion.correctIndex ? 'Correct Answer' : 'Explanation'}
                        </span>
                        {activeQuestion.explanation}
                      </div>

                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={handleNextOrFinish}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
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
            ) : null
          ) : /* QUANT LAB MODE */
          quantLoading ? (
            <div className="py-20 flex flex-col items-center justify-center gap-3 text-center">
              <Loader2 className="w-6 h-6 animate-spin text-blue-600 dark:text-blue-400" />
              <p className="text-sm font-medium text-slate-700 dark:text-slate-200">{quantStatus}</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Extracting lecture formulas and building a fresh step-by-step problem.
              </p>
            </div>
          ) : quantError ? (
            <div className="max-w-lg mx-auto py-12 text-center space-y-4">
              <p className="text-sm text-red-600 dark:text-red-400">{quantError}</p>
              <button
                type="button"
                disabled={!isOnline}
                onClick={() => void loadQuantLab(note)}
                title={!isOnline ? 'Connect to internet to generate practice calculations' : undefined}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry Quant Lab</span>
              </button>
            </div>
          ) : quantData ? (
            <div className="space-y-5">
              {/* Extracted Formulas Strip */}
              <section className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    {quantData.noteHasExplicitFormulas
                      ? 'Extracted Lecture Formulas'
                      : 'Applied Quantitative Frameworks'}
                  </h3>
                  <button
                    type="button"
                    disabled={!isOnline}
                    onClick={() =>
                      void loadQuantLab(
                        note,
                        quantData.problem.formulaName,
                        quantData.problem.prompt
                      )
                    }
                    title={!isOnline ? 'Connect to internet to generate new numbers' : undefined}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>New Numbers</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {quantData.formulas.map((f, i) => {
                    const isActive =
                      f.name.toLowerCase() === quantData.problem.formulaName.toLowerCase();
                    return (
                      <div
                        key={i}
                        className={`p-4 rounded-xl border bg-white dark:bg-slate-900 space-y-2 ${
                          isActive
                            ? 'border-blue-500/60'
                            : 'border-slate-200 dark:border-slate-800'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                            {f.name}
                          </span>
                          <button
                            type="button"
                            disabled={!isOnline}
                            onClick={() =>
                              void loadQuantLab(note, f.name, quantData.problem.prompt)
                            }
                            title={!isOnline ? 'Connect to internet to generate new problems' : undefined}
                            className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            Practice this
                          </button>
                        </div>
                        <div className="px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-xs text-blue-700 dark:text-blue-300 overflow-x-auto">
                          {f.expression}
                        </div>
                        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                          {f.whenToUse}
                        </p>
                        {f.variables.length > 0 && (
                          <div className="pt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                            {f.variables.slice(0, 5).map((v, vi) => (
                              <span key={vi}>
                                <strong className="font-mono text-slate-700 dark:text-slate-300">
                                  {v.symbol}
                                </strong>
                                : {v.meaning}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Active Calculation Problem */}
              <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="text-xs font-mono font-semibold text-blue-600 dark:text-blue-400">
                      {quantData.problem.formulaName}
                    </span>
                    <h4 className="text-base font-bold text-slate-900 dark:text-slate-100">
                      {quantData.problem.scenarioTitle}
                    </h4>
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowHint((h) => !h)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <HelpCircle className="w-3.5 h-3.5" />
                    <span>{showHint ? 'Hide Hint' : 'Show Hint'}</span>
                  </button>
                </div>

                <p className="text-sm text-slate-700 dark:text-slate-200 leading-relaxed">
                  {quantData.problem.prompt}
                </p>

                {/* Given Numbers Table */}
                {quantData.problem.givenValues.length > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                    {quantData.problem.givenValues.map((gv, i) => (
                      <div
                        key={i}
                        className="px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
                      >
                        <span className="block text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {gv.label}
                        </span>
                        <span className="font-mono tabular-nums text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {gv.value}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {showHint && (
                  <div className="p-3.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 text-xs text-amber-900 dark:text-amber-200">
                    <strong className="block mb-0.5">Formula Setup Hint</strong>
                    {quantData.problem.hint}
                  </div>
                )}

                {/* Answer Check Form */}
                <form
                  onSubmit={handleCheckQuantAnswer}
                  className="pt-2 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5"
                >
                  <div className="relative flex-1">
                    <input
                      type="text"
                      value={userAnswer}
                      onChange={(e) => {
                        setUserAnswer(e.target.value);
                        if (checkResult !== 'idle') setCheckResult('idle');
                      }}
                      placeholder={`Enter your answer (${quantData.problem.targetUnit || 'number'})`}
                      className="w-full px-3.5 py-2.5 pr-16 text-sm font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
                    />
                    {quantData.problem.targetUnit && (
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-mono text-slate-400 pointer-events-none">
                        {quantData.problem.targetUnit}
                      </span>
                    )}
                  </div>
                  <button
                    type="submit"
                    disabled={!userAnswer.trim()}
                    className="px-4 py-2.5 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40 cursor-pointer whitespace-nowrap"
                  >
                    Check Answer
                  </button>
                </form>

                {checkResult === 'correct' && (
                  <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/60 flex items-center gap-2 text-xs font-medium text-emerald-800 dark:text-emerald-200">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span>
                      Exact match! Final answer: <strong className="font-mono tabular-nums">{quantData.problem.expectedAnswer}</strong>.
                    </span>
                  </div>
                )}

                {checkResult === 'incorrect' && (
                  <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 flex items-center gap-2 text-xs font-medium text-red-800 dark:text-red-200">
                    <XCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
                    <span>
                      Not quite yet — try using the Hint or walk through the steps below to see where the numbers diverge.
                    </span>
                  </div>
                )}

                {/* Step-by-Step Solution Controls */}
                <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h5 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Step-by-Step Solution Walkthrough
                    </h5>
                    <div className="flex items-center gap-2">
                      {revealedSteps < quantData.problem.steps.length && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              setRevealedSteps((s) =>
                                Math.min(quantData.problem.steps.length, s + 1)
                              )
                            }
                            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 hover:opacity-90 cursor-pointer whitespace-nowrap"
                          >
                            Reveal Step {revealedSteps + 1} of {quantData.problem.steps.length}
                          </button>
                          <button
                            type="button"
                            onClick={() => setRevealedSteps(quantData.problem.steps.length)}
                            className="px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                          >
                            Show All Steps
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {revealedSteps > 0 && (
                    <div className="space-y-2.5">
                      {quantData.problem.steps.slice(0, revealedSteps).map((step) => (
                        <div
                          key={step.stepNumber}
                          className="p-3.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                              Step {step.stepNumber}: {step.title}
                            </span>
                            <span className="font-mono tabular-nums text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                              = {step.result}
                            </span>
                          </div>
                          <div className="font-mono tabular-nums text-xs text-blue-700 dark:text-blue-300">
                            {step.calculation}
                          </div>
                          <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                            {step.explanation}
                          </p>
                        </div>
                      ))}

                      {revealedSteps >= quantData.problem.steps.length && (
                        <div className="p-3.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-between gap-3">
                          <span className="text-xs font-medium text-emerald-800 dark:text-emerald-200">
                            Final Solution: <strong className="font-mono tabular-nums">{quantData.problem.expectedAnswer}</strong>
                          </span>
                          <button
                            type="button"
                            disabled={!isOnline}
                            onClick={() =>
                              void loadQuantLab(
                                note,
                                quantData.problem.formulaName,
                                quantData.problem.prompt
                              )
                            }
                            title={!isOnline ? 'Connect to internet to generate another problem' : undefined}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            <span>Try Another Problem</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </section>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
