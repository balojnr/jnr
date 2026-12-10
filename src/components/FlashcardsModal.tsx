import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Layers,
  Loader2,
  Plus,
  RotateCw,
  Trash2,
  X,
} from 'lucide-react';
import { formatExactError } from '../lib/firebase';
import {
  computeNextSm2Schedule,
  normalizeCourseCode,
  VAULT_LIMITS,
  type CourseFolder,
  type Flashcard,
  type FlashcardRating,
  type LectureNote,
} from '../types/vault';
import { MarkdownRenderer } from './MarkdownRenderer';

interface FlashcardsModalProps {
  open: boolean;
  courses: CourseFolder[];
  notes: LectureNote[];
  flashcards: Flashcard[];
  initialCourseCode?: string;
  initialNote?: LectureNote | null;
  onClose: () => void;
  onCreateFlashcard: (payload: {
    courseCode: string;
    noteId?: string;
    noteTitle?: string;
    front: string;
    back: string;
  }) => Promise<void> | void;
  onReviewFlashcard: (card: Flashcard, rating: FlashcardRating) => Promise<void> | void;
  onDeleteFlashcard: (card: Flashcard) => Promise<void> | void;
}

export function FlashcardsModal({
  open,
  courses,
  notes,
  flashcards,
  initialCourseCode,
  initialNote,
  onClose,
  onCreateFlashcard,
  onReviewFlashcard,
  onDeleteFlashcard,
}: FlashcardsModalProps) {
  const [tab, setTab] = useState<'review' | 'manage'>('review');
  const [courseFilter, setCourseFilter] = useState<string>('ALL');
  const [practiceAll, setPracticeAll] = useState(false);
  const [flipped, setFlipped] = useState(false);
  const [reviewIndex, setReviewIndex] = useState(0);

  // New card form
  const [newCourse, setNewCourse] = useState(initialCourseCode || courses[0]?.code || 'GENERAL');
  const [newNoteId, setNewNoteId] = useState(initialNote?.id || '');
  const [newFront, setNewFront] = useState('');
  const [newBack, setNewBack] = useState('');
  const [saving, setSaving] = useState(false);
  const [ratingSubmitting, setRatingSubmitting] = useState(false);
  const [deletingCardId, setDeletingCardId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setCourseFilter(initialCourseCode ? initialCourseCode.toUpperCase() : 'ALL');
      setNewCourse(initialNote?.courseCode || initialCourseCode || courses[0]?.code || 'GENERAL');
      setNewNoteId(initialNote?.id || '');
      setFlipped(false);
      setReviewIndex(0);
      setPracticeAll(false);
      setActionError(null);
      setTab(flashcards.length === 0 ? 'manage' : 'review');
    }
    wasOpenRef.current = open;
  }, [open, initialCourseCode, initialNote?.id, courses, flashcards.length]);

  const nowMs = Date.now();

  const scopedCards = useMemo(() => {
    return flashcards.filter((c) =>
      courseFilter === 'ALL' ? true : c.courseCode.toUpperCase() === courseFilter.toUpperCase()
    );
  }, [flashcards, courseFilter]);

  const dueCards = useMemo(() => {
    return scopedCards
      .filter((c) => c.nextReviewAtMs <= nowMs)
      .sort((a, b) => a.nextReviewAtMs - b.nextReviewAtMs);
  }, [scopedCards, nowMs]);

  const queue = useMemo(() => {
    if (practiceAll) return scopedCards;
    return dueCards;
  }, [practiceAll, scopedCards, dueCards]);

  const safeIndex = queue.length > 0 ? Math.min(reviewIndex, queue.length - 1) : 0;
  const activeCard = queue[safeIndex];

  const handleRate = async (rating: FlashcardRating) => {
    if (!activeCard || ratingSubmitting) return;
    setRatingSubmitting(true);
    setActionError(null);
    setFlipped(false);
    try {
      await onReviewFlashcard(activeCard, rating);
      if (practiceAll) {
        setReviewIndex((prev) => (prev + 1 < queue.length ? prev + 1 : 0));
      } else {
        setReviewIndex(0);
      }
    } catch (err) {
      setActionError(formatExactError(err) || 'Unable to save flashcard review.');
    } finally {
      setRatingSubmitting(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (tab !== 'review' || !activeCard) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        setFlipped((f) => !f);
      } else if (flipped && e.key === '1') {
        void handleRate('again');
      } else if (flipped && e.key === '2') {
        void handleRate('good');
      } else if (flipped && e.key === '3') {
        void handleRate('easy');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, tab, activeCard, flipped, onClose]);

  if (!open) return null;

  const previewAgain = activeCard ? computeNextSm2Schedule(activeCard, 'again', nowMs).intervalDays : 1;
  const previewGood = activeCard ? computeNextSm2Schedule(activeCard, 'good', nowMs).intervalDays : 1;
  const previewEasy = activeCard ? computeNextSm2Schedule(activeCard, 'easy', nowMs).intervalDays : 3;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFront.trim() || !newBack.trim() || saving) return;
    setSaving(true);
    setActionError(null);
    try {
      const linkedNote = notes.find((n) => n.id === newNoteId);
      await onCreateFlashcard({
        courseCode: normalizeCourseCode(newCourse),
        noteId: linkedNote?.id,
        noteTitle: linkedNote?.title,
        front: newFront.trim(),
        back: newBack.trim(),
      });
      setNewFront('');
      setNewBack('');
    } catch (err) {
      setActionError(formatExactError(err) || 'Unable to create flashcard.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCard = async (card: Flashcard) => {
    if (deletingCardId === card.id) return;
    setDeletingCardId(card.id);
    setActionError(null);
    try {
      await onDeleteFlashcard(card);
    } catch (err) {
      setActionError(formatExactError(err) || 'Unable to delete flashcard.');
    } finally {
      setDeletingCardId((prev) => (prev === card.id ? null : prev));
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-slate-950/75 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="flashcards-modal-title"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl max-h-[90vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-blue-600/10 border border-blue-600/20 flex items-center justify-center shrink-0">
              <Layers className="w-4 h-4 text-blue-600 dark:text-blue-400" />
            </div>
            <div className="min-w-0">
              <h2 id="flashcards-modal-title" className="text-base font-bold text-slate-900 dark:text-slate-100">
                Spaced-Repetition Flashcards
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                {dueCards.length} due now · {scopedCards.length} total cards
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <select
              value={courseFilter}
              onChange={(e) => {
                setCourseFilter(e.target.value);
                setReviewIndex(0);
                setFlipped(false);
              }}
              aria-label="Filter flashcards by course"
              className="px-2.5 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200"
            >
              <option value="ALL">All Courses</option>
              {courses.map((c) => (
                <option key={c.id} value={c.code}>
                  {c.code}
                </option>
              ))}
            </select>

            <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => setTab('review')}
                className={`px-3 py-1 text-xs font-medium rounded-md cursor-pointer transition-colors ${
                  tab === 'review'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Review ({dueCards.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('manage')}
                className={`px-3 py-1 text-xs font-medium rounded-md cursor-pointer transition-colors ${
                  tab === 'manage'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Deck &amp; Add ({scopedCards.length})
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close flashcards"
              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-6">
          {actionError && (
            <div
              role="alert"
              className="mb-4 px-3.5 py-2.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-2"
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
          {tab === 'review' ? (
            !activeCard ? (
              <div className="py-12 text-center space-y-4">
                <div className="mx-auto w-12 h-12 rounded-xl bg-emerald-500/10 flex items-center justify-center">
                  <CheckCircle2 className="w-6 h-6 text-emerald-500" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    {scopedCards.length === 0 ? 'No flashcards yet' : 'All due cards reviewed'}
                  </h3>
                  <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                    {scopedCards.length === 0
                      ? 'Create your own Q&A cards manually or save any AI Tutor explanation directly as a flashcard.'
                      : 'Nice work! Your spaced-repetition intervals are updated across all your devices.'}
                  </p>
                </div>
                <div className="flex flex-wrap justify-center gap-2.5 pt-2">
                  {scopedCards.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setPracticeAll(true);
                        setReviewIndex(0);
                        setFlipped(false);
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <RotateCw className="w-3.5 h-3.5" />
                      <span>Practice All {scopedCards.length} Cards Anyway</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setTab('manage')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add New Flashcard</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-5 max-w-2xl mx-auto">
                <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                    {activeCard.courseCode}
                    {activeCard.noteTitle ? ` · ${activeCard.noteTitle}` : ''}
                  </span>
                  <span className="font-mono tabular-nums">
                    {practiceAll ? `Practice ${safeIndex + 1} / ${queue.length}` : `${dueCards.length} remaining due`}
                  </span>
                </div>

                {/* Flip Card Surface */}
                <div
                  role="button"
                  tabIndex={0}
                  onClick={(e) => {
                    const target = e.target as HTMLElement | null;
                    if (target?.closest('a')) return;
                    if (window.getSelection()?.toString()) return;
                    setFlipped((f) => !f);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setFlipped((f) => !f);
                    }
                  }}
                  aria-label={flipped ? 'Flashcard answer — click to show question' : 'Flashcard question — click to reveal answer'}
                  className="w-full min-h-[240px] p-6 sm:p-8 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 hover:border-blue-500/50 transition-colors text-left flex flex-col justify-between cursor-pointer select-text"
                >
                  <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-slate-400 mb-3">
                    <span>{flipped ? 'Answer / Explanation' : 'Prompt / Question'}</span>
                    <span>Space or Click to Flip</span>
                  </div>

                  <div className="my-auto py-3 w-full">
                    {!flipped ? (
                      <div className="text-base sm:text-lg font-medium text-slate-900 dark:text-slate-100">
                        <MarkdownRenderer content={activeCard.front} />
                      </div>
                    ) : (
                      <div className="space-y-3 w-full">
                        <div className="text-xs text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800 pb-2.5 opacity-80">
                          <MarkdownRenderer content={activeCard.front} />
                        </div>
                        <div className="w-full">
                          <MarkdownRenderer content={activeCard.back} />
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="text-[11px] text-slate-400 font-mono">
                    Interval: {activeCard.intervalDays}d · Reviews: {activeCard.repetitions}
                  </div>
                </div>

                {!flipped ? (
                  <div className="flex justify-center">
                    <button
                      type="button"
                      onClick={() => setFlipped(true)}
                      className="px-6 py-2.5 rounded-lg text-sm font-semibold bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                    >
                      Show Answer
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-3 gap-3">
                    <button
                      type="button"
                      disabled={ratingSubmitting}
                      onClick={() => void handleRate('again')}
                      className="p-3 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 hover:bg-red-100 dark:hover:bg-red-950/50 disabled:opacity-50 disabled:cursor-not-allowed text-center cursor-pointer transition-colors"
                    >
                      <span className="block text-sm font-semibold text-red-700 dark:text-red-300">
                        Again (1)
                      </span>
                      <span className="block text-[11px] font-mono text-red-600/80 dark:text-red-400 mt-0.5">
                        {previewAgain}d
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={ratingSubmitting}
                      onClick={() => void handleRate('good')}
                      className="p-3 rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 hover:bg-blue-100 dark:hover:bg-blue-950/50 disabled:opacity-50 disabled:cursor-not-allowed text-center cursor-pointer transition-colors"
                    >
                      <span className="block text-sm font-semibold text-blue-700 dark:text-blue-300">
                        Good (2)
                      </span>
                      <span className="block text-[11px] font-mono text-blue-600/80 dark:text-blue-400 mt-0.5">
                        {previewGood}d
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={ratingSubmitting}
                      onClick={() => void handleRate('easy')}
                      className="p-3 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 hover:bg-emerald-100 dark:hover:bg-emerald-950/50 disabled:opacity-50 disabled:cursor-not-allowed text-center cursor-pointer transition-colors"
                    >
                      <span className="block text-sm font-semibold text-emerald-700 dark:text-emerald-300">
                        Easy (3)
                      </span>
                      <span className="block text-[11px] font-mono text-emerald-600/80 dark:text-emerald-400 mt-0.5">
                        {previewEasy}d
                      </span>
                    </button>
                  </div>
                )}
              </div>
            )
          ) : (
            <div className="space-y-6">
              {/* Create Card Form */}
              <form
                onSubmit={(e) => void handleCreate(e)}
                className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Create Flashcard
                  </h3>
                  <span className="text-[11px] text-slate-500">Synced across devices</span>
                </div>

                <div className="grid sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                      Course Code
                    </label>
                    <input
                      type="text"
                      maxLength={VAULT_LIMITS.COURSE_CODE_MAX}
                      value={newCourse}
                      onChange={(e) => setNewCourse(e.target.value)}
                      placeholder="e.g., FIN 301"
                      className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                      Linked Lecture Note (optional)
                    </label>
                    <select
                      value={newNoteId}
                      onChange={(e) => setNewNoteId(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                    >
                      <option value="">No linked note</option>
                      {notes.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.courseCode} · {n.title}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Front (Question / Concept)
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={VAULT_LIMITS.FLASHCARD_FRONT_MAX}
                    value={newFront}
                    onChange={(e) => setNewFront(e.target.value)}
                    placeholder="e.g., What is the formula for WACC with corporate taxes?"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Back (Answer / Key Steps)
                  </label>
                  <textarea
                    rows={3}
                    required
                    maxLength={VAULT_LIMITS.FLASHCARD_BACK_MAX}
                    value={newBack}
                    onChange={(e) => setNewBack(e.target.value)}
                    placeholder="e.g., WACC = (E / V) × Re + (D / V) × Rd × (1 − Tc)"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={saving || !newFront.trim() || !newBack.trim()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{saving ? 'Saving...' : 'Add Card to Deck'}</span>
                  </button>
                </div>
              </form>

              {/* Card List */}
              <div className="space-y-2.5">
                {scopedCards.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400 text-center py-6">
                    No cards in this course filter yet.
                  </p>
                ) : (
                  scopedCards.map((card) => {
                    const isDue = card.nextReviewAtMs <= nowMs;
                    return (
                      <div
                        key={card.id}
                        className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-start justify-between gap-3"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-semibold">
                              {card.courseCode}
                            </span>
                            <span
                              className={
                                isDue
                                  ? 'text-amber-600 dark:text-amber-400 font-semibold'
                                  : 'text-emerald-600 dark:text-emerald-400'
                              }
                            >
                              {isDue ? 'Due now' : `Next in ${card.intervalDays}d`}
                            </span>
                            {card.noteTitle && (
                              <span className="text-slate-400 truncate max-w-[200px]">
                                · {card.noteTitle}
                              </span>
                            )}
                          </div>
                          <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                            <MarkdownRenderer content={card.front} />
                          </div>
                          <div className="max-h-28 overflow-hidden text-xs text-slate-600 dark:text-slate-300 opacity-90">
                            <MarkdownRenderer content={card.back} />
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={deletingCardId === card.id}
                          onClick={() => void handleDeleteCard(card)}
                          aria-label="Delete flashcard"
                          className="p-1.5 rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-500/10 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer shrink-0"
                        >
                          {deletingCardId === card.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
