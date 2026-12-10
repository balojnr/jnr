import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarPlus,
  CheckCircle2,
  GraduationCap,
  Loader2,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { formatExactError } from '../lib/firebase';
import {
  getTodayDateKey,
  normalizeCourseCode,
  VAULT_LIMITS,
  type AssessmentCategory,
  type CourseAssessment,
  type CourseFolder,
  type TodoPriority,
  type TodoTimeSlot,
} from '../types/vault';

interface CourseGradebookModalProps {
  open: boolean;
  courses: CourseFolder[];
  assessments: CourseAssessment[];
  initialCourseCode?: string;
  onClose: () => void;
  onAddAssessment: (payload: {
    courseCode: string;
    title: string;
    category: AssessmentCategory;
    weightPercent: number;
    scorePercent?: number;
    completed: boolean;
    dueDate?: string;
  }) => Promise<void> | void;
  onUpdateAssessment: (assessment: CourseAssessment) => Promise<void> | void;
  onDeleteAssessment: (assessment: CourseAssessment) => Promise<void> | void;
  onAddToPlanner: (payload: {
    title: string;
    notes?: string;
    courseCode?: string;
    scheduledDate: string;
    timeSlot: TodoTimeSlot;
    durationMinutes: number;
    priority: TodoPriority;
  }) => Promise<void> | void;
}

const CATEGORIES: Array<{ value: AssessmentCategory; label: string }> = [
  { value: 'assignment', label: 'Assignment' },
  { value: 'quiz', label: 'Quiz' },
  { value: 'lab', label: 'Lab' },
  { value: 'project', label: 'Project' },
  { value: 'midterm', label: 'Midterm' },
  { value: 'final', label: 'Final Exam' },
];

export function CourseGradebookModal({
  open,
  courses,
  assessments,
  initialCourseCode,
  onClose,
  onAddAssessment,
  onUpdateAssessment,
  onDeleteAssessment,
  onAddToPlanner,
}: CourseGradebookModalProps) {
  const [selectedCourse, setSelectedCourse] = useState(
    initialCourseCode || courses[0]?.code || 'GENERAL'
  );
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<AssessmentCategory>('midterm');
  const [weight, setWeight] = useState('25');
  const [score, setScore] = useState('');
  const [completed, setCompleted] = useState(false);
  const [dueDate, setDueDate] = useState('');
  const [targetGrade, setTargetGrade] = useState(85);
  const [saving, setSaving] = useState(false);
  const [schedulingId, setSchedulingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [scheduledToast, setScheduledToast] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [scoreDrafts, setScoreDrafts] = useState<Record<string, string>>({});
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setSelectedCourse(initialCourseCode || courses[0]?.code || 'GENERAL');
      setTitle('');
      setWeight('25');
      setScore('');
      setCompleted(false);
      setDueDate('');
      setScheduledToast(null);
      setActionError(null);
      setScoreDrafts({});
    }
    wasOpenRef.current = open;
  }, [open, initialCourseCode, courses]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const availableCourseCodes = useMemo(() => {
    const set = new Set<string>(courses.map((c) => c.code.toUpperCase()));
    for (const a of assessments) set.add(a.courseCode.toUpperCase());
    if (selectedCourse) set.add(normalizeCourseCode(selectedCourse));
    return Array.from(set).sort();
  }, [courses, assessments, selectedCourse]);

  const courseItems = useMemo(() => {
    return assessments
      .filter((a) => a.courseCode.toUpperCase() === normalizeCourseCode(selectedCourse).toUpperCase())
      .sort((a, b) => Number(a.completed) - Number(b.completed) || a.createdAtMs - b.createdAtMs);
  }, [assessments, selectedCourse]);

  const metrics = useMemo(() => {
    let totalPlannedWeight = 0;
    let gradedWeight = 0;
    let earnedWeightedPoints = 0;

    for (const item of courseItems) {
      totalPlannedWeight += item.weightPercent;
      if (item.completed && typeof item.scorePercent === 'number') {
        gradedWeight += item.weightPercent;
        earnedWeightedPoints += (item.scorePercent * item.weightPercent) / 100;
      }
    }

    const currentAverage =
      gradedWeight > 0 ? (earnedWeightedPoints / gradedWeight) * 100 : null;
    const remainingSyllabusWeight = Math.max(0, 100 - gradedWeight);
    const neededOnRemaining =
      remainingSyllabusWeight > 0
        ? ((targetGrade - earnedWeightedPoints) / remainingSyllabusWeight) * 100
        : null;

    return {
      totalPlannedWeight: Number(totalPlannedWeight.toFixed(1)),
      gradedWeight: Number(gradedWeight.toFixed(1)),
      earnedWeightedPoints: Number(earnedWeightedPoints.toFixed(2)),
      currentAverage: currentAverage !== null ? Number(currentAverage.toFixed(1)) : null,
      remainingSyllabusWeight: Number(remainingSyllabusWeight.toFixed(1)),
      neededOnRemaining: neededOnRemaining !== null ? Number(neededOnRemaining.toFixed(1)) : null,
    };
  }, [courseItems, targetGrade]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const w = Number(weight);
    if (!title.trim() || !Number.isFinite(w) || w <= 0 || w > 100 || saving) {
      setActionError('Enter an assessment title and weight between 0.5% and 100%.');
      return;
    }
    const parsedScore = score.trim() !== '' ? Number(score) : undefined;
    if (parsedScore !== undefined && (!Number.isFinite(parsedScore) || parsedScore < 0 || parsedScore > 100)) {
      setActionError('Score must be between 0% and 100%.');
      return;
    }
    const isGraded = completed && parsedScore !== undefined && Number.isFinite(parsedScore);

    setSaving(true);
    setActionError(null);
    try {
      await onAddAssessment({
        courseCode: normalizeCourseCode(selectedCourse),
        title: title.trim(),
        category,
        weightPercent: Math.min(100, Math.max(0.5, w)),
        scorePercent:
          parsedScore !== undefined && Number.isFinite(parsedScore)
            ? Math.max(0, Math.min(100, parsedScore))
            : undefined,
        completed: isGraded,
        dueDate: dueDate || undefined,
      });
      setTitle('');
      setScore('');
      setCompleted(false);
      setDueDate('');
    } catch (err) {
      setActionError(formatExactError(err) || 'Unable to add assessment.');
    } finally {
      setSaving(false);
    }
  };

  const handleScoreCommit = async (item: CourseAssessment, rawValue: string) => {
    const trimmed = rawValue.trim();
    const currentDisplay = typeof item.scorePercent === 'number' ? String(item.scorePercent) : '';
    if (trimmed === currentDisplay) {
      setScoreDrafts((prev) => {
        if (!(item.id in prev)) return prev;
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      return;
    }

    setActionError(null);
    try {
      if (trimmed === '') {
        await onUpdateAssessment({
          ...item,
          scorePercent: undefined,
          completed: false,
        });
      } else {
        const parsed = Number(trimmed);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
          setActionError('Score must be between 0% and 100%.');
          setScoreDrafts((prev) => {
            const next = { ...prev };
            delete next[item.id];
            return next;
          });
          return;
        }
        await onUpdateAssessment({
          ...item,
          scorePercent: Math.round(parsed * 100) / 100,
          completed: true,
        });
      }
      setScoreDrafts((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    } catch (err) {
      setActionError(formatExactError(err) || 'Unable to update grade.');
    }
  };

  const handleDelete = async (item: CourseAssessment) => {
    if (deletingId === item.id) return;
    setDeletingId(item.id);
    setActionError(null);
    try {
      await onDeleteAssessment(item);
    } catch (err) {
      setActionError(formatExactError(err) || 'Unable to remove assessment.');
    } finally {
      setDeletingId((prev) => (prev === item.id ? null : prev));
    }
  };

  const handleSchedulePrep = async (item: CourseAssessment) => {
    if (schedulingId === item.id) return;
    setSchedulingId(item.id);
    setActionError(null);
    try {
      const targetDate = item.dueDate || getTodayDateKey();
      await onAddToPlanner({
        title: `Prep: ${item.title} (${item.weightPercent}%)`,
        notes: `Gradebook weight ${item.weightPercent}% (${item.category})`,
        courseCode: item.courseCode,
        scheduledDate: targetDate,
        timeSlot: 'afternoon',
        durationMinutes: item.category === 'final' || item.category === 'midterm' ? 90 : 45,
        priority: item.weightPercent >= 20 ? 'high' : 'medium',
      });
      setScheduledToast(`Added "${item.title}" prep to Study Planner`);
      window.setTimeout(() => setScheduledToast(null), 3000);
    } catch (err) {
      setActionError(formatExactError(err) || 'Unable to schedule prep in planner.');
    } finally {
      setSchedulingId((prev) => (prev === item.id ? null : prev));
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-slate-950/75 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="gradebook-modal-title"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl max-h-[90vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center shrink-0">
              <GraduationCap className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            </div>
            <div>
              <h2 id="gradebook-modal-title" className="text-base font-bold text-slate-900 dark:text-slate-100">
                Course Gradebook &amp; Exam Target Calculator
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Track weighted grades, syllabus progress, and required final exam scores across devices.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <select
              value={normalizeCourseCode(selectedCourse)}
              onChange={(e) => setSelectedCourse(e.target.value)}
              aria-label="Select course for gradebook"
              className="px-3 py-1.5 text-xs font-mono font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            >
              {availableCourseCodes.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close gradebook"
              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-6 space-y-6">
          {/* Deterministic Standing Summary */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50">
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Current Weighted Avg
              </p>
              <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
                {metrics.currentAverage !== null ? `${metrics.currentAverage}%` : '—'}
              </p>
              <p className="text-[11px] text-slate-500 font-mono mt-0.5">
                {metrics.gradedWeight}% of syllabus graded
              </p>
            </div>

            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50">
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Points Locked In
              </p>
              <p className="text-2xl font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400 mt-1">
                {metrics.earnedWeightedPoints}
              </p>
              <p className="text-[11px] text-slate-500 font-mono mt-0.5">
                out of 100 total course pts
              </p>
            </div>

            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50">
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Remaining Weight
              </p>
              <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
                {metrics.remainingSyllabusWeight}%
              </p>
              <p className="text-[11px] text-slate-500 font-mono mt-0.5">
                Syllabus tracked: {metrics.totalPlannedWeight}%
              </p>
            </div>

            <div className="p-4 rounded-xl border border-blue-200 dark:border-blue-900/50 bg-blue-50/50 dark:bg-blue-950/20">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] font-medium text-blue-700 dark:text-blue-300">
                  Target Grade
                </span>
                <select
                  value={targetGrade}
                  onChange={(e) => setTargetGrade(Number(e.target.value))}
                  aria-label="Target final grade percentage"
                  className="text-[11px] font-mono font-semibold bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 rounded px-1.5 py-0.5 text-blue-700 dark:text-blue-300"
                >
                  <option value={93}>93% (A)</option>
                  <option value={90}>90% (A-)</option>
                  <option value={85}>85% (B+)</option>
                  <option value={80}>80% (B)</option>
                  <option value={70}>70% (C)</option>
                  <option value={60}>60% (Pass)</option>
                </select>
              </div>
              <p className="text-xl font-bold font-mono tabular-nums text-blue-700 dark:text-blue-300 mt-1">
                {metrics.neededOnRemaining === null
                  ? 'Finalized'
                  : metrics.neededOnRemaining <= 0
                  ? 'Guaranteed!'
                  : `${metrics.neededOnRemaining}%`}
              </p>
              <p className="text-[11px] text-blue-600/80 dark:text-blue-400/80 mt-0.5">
                {metrics.neededOnRemaining === null
                  ? '100% graded'
                  : metrics.neededOnRemaining > 100
                  ? 'Exceeds 100% — pick another target'
                  : `Needed avg on remaining ${metrics.remainingSyllabusWeight}%`}
              </p>
            </div>
          </div>

          {actionError && (
            <div
              role="alert"
              className="px-3.5 py-2.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-2"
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

          {scheduledToast && (
            <div className="px-3.5 py-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-xs font-medium text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{scheduledToast}</span>
            </div>
          )}

          {/* Add Assessment Form */}
          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-3"
          >
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Add Exam, Assignment, or Quiz to {normalizeCourseCode(selectedCourse)}
            </h3>

            <div className="grid sm:grid-cols-12 gap-3">
              <div className="sm:col-span-4">
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  Title
                </label>
                <input
                  type="text"
                  required
                  maxLength={VAULT_LIMITS.ASSESSMENT_TITLE_MAX}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g., Midterm Exam"
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  Category
                </label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as AssessmentCategory)}
                  className="w-full px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                >
                  {CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-2">
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  Weight (%)
                </label>
                <input
                  type="number"
                  min={0.5}
                  max={100}
                  step="0.5"
                  required
                  value={weight}
                  onChange={(e) => setWeight(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  Score (%)
                </label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step="0.5"
                  value={score}
                  onChange={(e) => {
                    setScore(e.target.value);
                    if (e.target.value.trim() !== '') setCompleted(true);
                  }}
                  placeholder="Pending"
                  className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  Due / Exam Date
                </label>
                <input
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={completed}
                  onChange={(e) => setCompleted(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>Already graded</span>
              </label>

              <button
                type="submit"
                disabled={saving || !title.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{saving ? 'Adding...' : 'Add to Gradebook'}</span>
              </button>
            </div>
          </form>

          {/* Assessments Table */}
          <div className="space-y-2">
            {courseItems.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 text-center py-6">
                No syllabus assessments added for {normalizeCourseCode(selectedCourse)} yet.
              </p>
            ) : (
              courseItems.map((item) => (
                <div
                  key={item.id}
                  className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2 py-0.5 rounded text-[11px] font-mono uppercase bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                        {item.category}
                      </span>
                      <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {item.title}
                      </span>
                      {item.dueDate && (
                        <span className="text-[11px] font-mono text-slate-500">
                          · Due {item.dueDate}
                        </span>
                      )}
                    </div>
                    <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
                      Weight: {item.weightPercent}%
                      {item.completed && typeof item.scorePercent === 'number'
                        ? ` · Earned: ${item.scorePercent}% (${((item.scorePercent * item.weightPercent) / 100).toFixed(2)} pts)`
                        : ' · Pending grade'}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="0.5"
                      value={
                        item.id in scoreDrafts
                          ? scoreDrafts[item.id]
                          : typeof item.scorePercent === 'number'
                            ? String(item.scorePercent)
                            : ''
                      }
                      placeholder="Score %"
                      aria-label={`Score percentage for ${item.title}`}
                      onChange={(e) => {
                        const val = e.target.value;
                        setScoreDrafts((prev) => ({ ...prev, [item.id]: val }));
                      }}
                      onBlur={(e) => void handleScoreCommit(item, e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                      className="w-20 px-2.5 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />

                    {!item.completed && (
                      <button
                        type="button"
                        disabled={schedulingId === item.id}
                        onClick={() => void handleSchedulePrep(item)}
                        title="Add study prep block to Study Planner"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                      >
                        {schedulingId === item.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-500" />
                        ) : (
                          <CalendarPlus className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                        )}
                        <span className="hidden sm:inline">
                          {schedulingId === item.id ? 'Planning...' : 'Plan Prep'}
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={deletingId === item.id}
                      onClick={() => void handleDelete(item)}
                      aria-label={`Delete ${item.title}`}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-500/10 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                    >
                      {deletingId === item.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
