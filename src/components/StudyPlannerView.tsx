import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BellRing,
  BookOpen,
  Calendar,
  CalendarPlus,
  CheckCircle2,
  Circle,
  Clock,
  ExternalLink,
  Loader2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Smartphone,
  Sparkles,
  Sun,
  Sunrise,
  Sunset,
  Trash2,
} from 'lucide-react';
import {
  buildGoogleCalendarEventUrl,
  syncStudyTasksToPhoneCalendar,
} from '../lib/calendarSync';
import { formatExactError } from '../lib/firebase';
import {
  getPhoneAlertPermission,
  playStudyAlarmChime,
  requestPhoneAlertPermission,
  showPhoneStudyNotification,
  type PhoneAlertPermission,
} from '../lib/studyAlarm';
import { generateStudyPlanViaApi } from '../lib/vaultService';
import {
  getTodayDateKey,
  VAULT_LIMITS,
  type CourseFolder,
  type LectureNote,
  type StudyTodoItem,
  type TodoPriority,
  type TodoTimeSlot,
} from '../types/vault';

interface StudyPlannerViewProps {
  courses: CourseFolder[];
  notes: LectureNote[];
  todos: StudyTodoItem[];
  onAddTodo: (payload: {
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
  onAddMultipleTodos: (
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
  isOnline?: boolean;
  onToggleTodo: (todo: StudyTodoItem) => Promise<void> | void;
  onDeleteTodo: (todo: StudyTodoItem) => Promise<void> | void;
  onOpenNote: (note: LectureNote) => void;
  onNotify?: (message: string, variant?: 'success' | 'info' | 'error') => void;
}

type PlannerFilter = 'today' | 'upcoming' | 'all' | 'completed';

const SLOT_ORDER: TodoTimeSlot[] = ['morning', 'afternoon', 'evening', 'anytime'];

const SLOT_META: Record<
  TodoTimeSlot,
  { label: string; subtitle: string; icon: typeof Sunrise }
> = {
  morning: { label: 'Morning', subtitle: '06:00 – 12:00', icon: Sunrise },
  afternoon: { label: 'Afternoon', subtitle: '12:00 – 17:00', icon: Sun },
  evening: { label: 'Evening', subtitle: '17:00 – 23:00', icon: Sunset },
  anytime: { label: 'Flexible / Anytime', subtitle: 'Fit in today', icon: Clock },
};

const PRIORITY_STYLES: Record<TodoPriority, string> = {
  high: 'bg-red-500/15 text-red-700 dark:text-red-300',
  medium: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  low: 'bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300',
};

function formatTimerSeconds(totalSec: number): string {
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function StudyPlannerView({
  courses,
  notes,
  todos,
  isOnline = true,
  onAddTodo,
  onAddMultipleTodos,
  onToggleTodo,
  onDeleteTodo,
  onOpenNote,
  onNotify,
}: StudyPlannerViewProps) {
  const todayKey = getTodayDateKey();

  const [filter, setFilter] = useState<PlannerFilter>('today');
  const [courseFilter, setCourseFilter] = useState<string>('ALL');

  // New task form
  const [title, setTitle] = useState('');
  const [taskNotes, setTaskNotes] = useState('');
  const [selectedCourseCode, setSelectedCourseCode] = useState('');
  const [selectedNoteId, setSelectedNoteId] = useState('');
  const [scheduledDate, setScheduledDate] = useState(todayKey);
  const [timeSlot, setTimeSlot] = useState<TodoTimeSlot>('morning');
  const [startTime, setStartTime] = useState('');
  const [durationMinutes, setDurationMinutes] = useState(30);
  const [priority, setPriority] = useState<TodoPriority>('medium');
  const [savingTask, setSavingTask] = useState(false);
  const [deletingTodoId, setDeletingTodoId] = useState<string | null>(null);
  const [taskError, setTaskError] = useState<string | null>(null);

  // AI Study Schedule Builder
  const defaultExamDate = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + 5);
    return getTodayDateKey(d);
  }, []);
  const [examDate, setExamDate] = useState(defaultExamDate);
  const [planCourse, setPlanCourse] = useState('ALL');
  const [hoursPerDay, setHoursPerDay] = useState(2);
  const [buildingPlan, setBuildingPlan] = useState(false);
  const [planSummary, setPlanSummary] = useState<string | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);

  // Lightweight Focus Timer & Phone Study Alarms
  const [focusPresetMin, setFocusPresetMin] = useState(25);
  const [secondsLeft, setSecondsLeft] = useState(25 * 60);
  const [timerRunning, setTimerRunning] = useState(false);
  const [timerFinished, setTimerFinished] = useState(false);
  const [focusedTaskTitle, setFocusedTaskTitle] = useState<string | null>(null);
  const focusCardRef = useRef<HTMLDivElement | null>(null);

  const [alertPermission, setAlertPermission] = useState<PhoneAlertPermission>(() =>
    getPhoneAlertPermission()
  );
  const [syncingPhoneCalendar, setSyncingPhoneCalendar] = useState(false);
  const [syncingTaskId, setSyncingTaskId] = useState<string | null>(null);
  const [expandedSyncTodoId, setExpandedSyncTodoId] = useState<string | null>(null);
  const [ringingTask, setRingingTask] = useState<StudyTodoItem | null>(null);
  const firedAlarmKeysRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!timerRunning) return;
    const id = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          setTimerRunning(false);
          setTimerFinished(true);
          playStudyAlarmChime();
          const label = focusedTaskTitle || `${focusPresetMin}-minute study block`;
          void showPhoneStudyNotification(
            'Study Timer Complete',
            `Time is up for: ${label}`
          );
          onNotify?.(`Study timer complete: ${label}`, 'success');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [timerRunning, focusedTaskTitle, focusPresetMin, onNotify]);

  useEffect(() => {
    const checkDueStudyAlarms = () => {
      const now = new Date();
      const nowDateKey = getTodayDateKey(now);
      const nowTime = `${String(now.getHours()).padStart(2, '0')}:${String(
        now.getMinutes()
      ).padStart(2, '0')}`;

      for (const item of todos) {
        if (item.completed || !item.startTime) continue;
        if (item.scheduledDate !== nowDateKey) continue;
        if (item.startTime.trim() !== nowTime) continue;

        const dedupeKey = `klasvault_alarm:${item.id}:${nowDateKey}:${nowTime}`;
        if (firedAlarmKeysRef.current.has(dedupeKey)) continue;
        try {
          if (window.localStorage.getItem(dedupeKey) === '1') {
            firedAlarmKeysRef.current.add(dedupeKey);
            continue;
          }
          window.localStorage.setItem(dedupeKey, '1');
        } catch {
          // Ignore storage unavailability
        }
        firedAlarmKeysRef.current.add(dedupeKey);

        setRingingTask(item);
        playStudyAlarmChime();
        const label = item.courseCode ? `[${item.courseCode}] ${item.title}` : item.title;
        void showPhoneStudyNotification(
          'KlasVault Study Alarm',
          `${label} (${item.durationMinutes} min)`
        );
        onNotify?.(`Study alarm: ${label}`, 'info');
      }
    };

    checkDueStudyAlarms();
    const intervalId = window.setInterval(checkDueStudyAlarms, 15_000);
    return () => window.clearInterval(intervalId);
  }, [todos, onNotify]);

  const setTimerDuration = (mins: number, taskTitle?: string) => {
    setTimerRunning(false);
    setTimerFinished(false);
    setFocusPresetMin(mins);
    setSecondsLeft(mins * 60);
    if (taskTitle) setFocusedTaskTitle(taskTitle);
  };

  const handleEnablePhoneAlerts = async () => {
    const perm = await requestPhoneAlertPermission();
    setAlertPermission(perm);
    if (perm === 'granted') {
      playStudyAlarmChime();
      await showPhoneStudyNotification(
        'KlasVault Phone Alerts Active',
        'Study timer & scheduled task alarms will notify and chime on this device.'
      );
      onNotify?.('Phone study alerts enabled!', 'success');
    } else if (perm === 'denied') {
      onNotify?.(
        'Browser notifications are blocked. Use "Sync to Phone (.ics)" or enable notifications in your browser settings.',
        'info'
      );
    } else if (perm === 'unsupported') {
      onNotify?.(
        'In-browser notifications are unavailable here—use "Sync to Phone (.ics)" to ring via your phone Calendar.',
        'info'
      );
    }
  };

  const handleSyncTasksToPhone = async (
    tasksToSync: StudyTodoItem[],
    singleTaskId?: string
  ) => {
    if (tasksToSync.length === 0) {
      onNotify?.('Add at least one pending study task to sync to your phone.', 'info');
      return;
    }
    if (singleTaskId) setSyncingTaskId(singleTaskId);
    else setSyncingPhoneCalendar(true);
    try {
      const outcome = await syncStudyTasksToPhoneCalendar(tasksToSync, {
        fileName: singleTaskId
          ? `klasvault-alarm-${tasksToSync[0]?.scheduledDate || todayKey}.ics`
          : `klasvault-study-schedule-${todayKey}.ics`,
      });
      onNotify?.(
        outcome === 'shared'
          ? 'Open the shared calendar file to save study alarms on your phone.'
          : 'Calendar alarm file ready! Open it to add 15-min & start-time alarms to your phone.',
        'success'
      );
      setExpandedSyncTodoId(null);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      onNotify?.(
        formatExactError(err) || 'Unable to export study alarm file.',
        'error'
      );
    } finally {
      if (singleTaskId) setSyncingTaskId(null);
      else setSyncingPhoneCalendar(false);
    }
  };

  const courseColorMap = useMemo(
    () => new Map(courses.map((c) => [c.code.toUpperCase(), c.color])),
    [courses]
  );

  const noteMap = useMemo(() => new Map(notes.map((n) => [n.id, n])), [notes]);

  const availableCourseNotes = useMemo(() => {
    if (!selectedCourseCode) return notes;
    return notes.filter(
      (n) => n.courseCode.toUpperCase() === selectedCourseCode.toUpperCase()
    );
  }, [notes, selectedCourseCode]);

  const stats = useMemo(() => {
    const dueTodayOrOverdue = todos.filter(
      (t) =>
        t.scheduledDate === todayKey ||
        (!t.completed && t.scheduledDate < todayKey) ||
        (t.completed &&
          typeof t.completedAtMs === 'number' &&
          getTodayDateKey(new Date(t.completedAtMs)) === todayKey)
    );
    const todayDone = dueTodayOrOverdue.filter((t) => t.completed).length;
    const totalPending = todos.filter((t) => !t.completed).length;
    const totalCompleted = todos.filter((t) => t.completed).length;
    const todayMinutes = dueTodayOrOverdue
      .filter((t) => !t.completed)
      .reduce((acc, t) => acc + t.durationMinutes, 0);
    return {
      todayCount: dueTodayOrOverdue.length,
      todayDone,
      totalPending,
      totalCompleted,
      todayMinutes,
    };
  }, [todos, todayKey]);

  const visibleTodos = useMemo(() => {
    let list = [...todos];
    if (filter === 'today') {
      list = list.filter((t) => {
        const completedToday =
          t.completed &&
          (t.scheduledDate === todayKey ||
            (typeof t.completedAtMs === 'number' &&
              getTodayDateKey(new Date(t.completedAtMs)) === todayKey));
        return (!t.completed && t.scheduledDate <= todayKey) || completedToday;
      });
    } else if (filter === 'upcoming') {
      list = list.filter((t) => t.scheduledDate >= todayKey && !t.completed);
    } else if (filter === 'completed') {
      list = list.filter((t) => t.completed);
    }

    if (courseFilter !== 'ALL') {
      list = list.filter(
        (t) => (t.courseCode || '').toUpperCase() === courseFilter.toUpperCase()
      );
    }

    const priorityRank: Record<TodoPriority, number> = { high: 0, medium: 1, low: 2 };
    list.sort((a, b) => {
      if (a.completed !== b.completed) return a.completed ? 1 : -1;
      if (a.scheduledDate !== b.scheduledDate) {
        return a.scheduledDate.localeCompare(b.scheduledDate);
      }
      if (a.startTime && b.startTime && a.startTime !== b.startTime) {
        return a.startTime.localeCompare(b.startTime);
      }
      return priorityRank[a.priority] - priorityRank[b.priority];
    });
    return list;
  }, [todos, filter, courseFilter, todayKey]);

  const groupedBySlot = useMemo(() => {
    const groups = new Map<TodoTimeSlot, StudyTodoItem[]>();
    for (const slot of SLOT_ORDER) groups.set(slot, []);
    for (const item of visibleTodos) {
      const slot = SLOT_ORDER.includes(item.timeSlot) ? item.timeSlot : 'anytime';
      groups.get(slot)!.push(item);
    }
    return groups;
  }, [visibleTodos]);

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle || savingTask) return;

    const linkedNote = selectedNoteId ? noteMap.get(selectedNoteId) : undefined;
    setSavingTask(true);
    setTaskError(null);
    try {
      await onAddTodo({
        title: cleanTitle,
        notes: taskNotes.trim() || undefined,
        courseCode: linkedNote?.courseCode || selectedCourseCode || undefined,
        noteId: linkedNote?.id,
        noteTitle: linkedNote?.title,
        scheduledDate: scheduledDate || todayKey,
        timeSlot,
        startTime: startTime.trim() || undefined,
        durationMinutes,
        priority,
      });
      setTitle('');
      setTaskNotes('');
      setStartTime('');
      setSelectedNoteId('');
      onNotify?.('Study task added to your schedule!', 'success');
    } catch (err) {
      const message = formatExactError(err) || 'Unable to save study task.';
      setTaskError(message);
      onNotify?.(message, 'error');
    } finally {
      setSavingTask(false);
    }
  };

  const handleBuildAiPlan = async () => {
    if (buildingPlan) return;
    setBuildingPlan(true);
    setPlanError(null);
    setPlanSummary(null);

    try {
      const targetNotes =
        planCourse === 'ALL'
          ? notes
          : notes.filter((n) => n.courseCode.toUpperCase() === planCourse.toUpperCase());

      const safeExamDate = examDate && examDate >= todayKey ? examDate : todayKey;
      if (safeExamDate !== examDate) setExamDate(safeExamDate);

      const response = await generateStudyPlanViaApi({
        examDate: safeExamDate,
        todayDate: todayKey,
        courseCode: planCourse === 'ALL' ? undefined : planCourse,
        hoursPerDay,
        notes: targetNotes.map((n) => ({
          id: n.id,
          title: n.title,
          courseCode: n.courseCode,
          mastered: n.mastered,
          topics: n.topics,
        })),
      });

      if (response.tasks.length > 0) {
        await onAddMultipleTodos(
          response.tasks.map((t) => ({
            title: t.title,
            notes: t.notes,
            courseCode: t.courseCode,
            noteId: t.noteId,
            noteTitle: t.noteTitle,
            scheduledDate: t.scheduledDate,
            timeSlot: t.timeSlot,
            durationMinutes: t.durationMinutes,
            priority: t.priority,
          }))
        );
        setFilter('upcoming');
        onNotify?.(
          `AI study schedule ready (${response.tasks.length} ${response.tasks.length === 1 ? 'task' : 'tasks'} added)!`,
          'success'
        );
      } else {
        onNotify?.('AI study schedule summary ready.', 'info');
      }
      setPlanSummary(response.planSummary);
    } catch (err) {
      const message = formatExactError(err) || 'Unable to generate study plan.';
      setPlanError(message);
      onNotify?.(message, 'error');
    } finally {
      setBuildingPlan(false);
    }
  };

  return (
    <div className="kv-fade-up max-w-6xl mx-auto w-full px-4 sm:px-6 py-6 sm:py-8 space-y-6">
      {/* Top Day Overview + Focus Timer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 bg-white dark:bg-[#111827] border border-slate-200/80 dark:border-slate-800 kv-surface rounded-3xl p-5 sm:p-6 flex flex-col justify-between gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                Daily Study Schedule &amp; To-Do
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-0.5">
                Organize your study blocks, link lecture notes, and check off tasks privately.
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-mono bg-[#F7F8FD] dark:bg-[#0B1120] border border-slate-200/80 dark:border-slate-800 text-slate-700 dark:text-slate-200">
              <Calendar className="w-3.5 h-3.5 text-[#2563EB] dark:text-blue-400" />
              <span>{todayKey}</span>
            </span>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-2xl bg-[#F7F8FD] dark:bg-[#0B1120] border border-slate-200/80 dark:border-slate-800 px-3.5 py-2.5">
              <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                Today&apos;s Progress
              </span>
              <span className="text-base font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {stats.todayDone} / {stats.todayCount}
              </span>
            </div>
            <div className="rounded-2xl bg-[#F7F8FD] dark:bg-[#0B1120] border border-slate-200/80 dark:border-slate-800 px-3.5 py-2.5">
              <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                Planned Today
              </span>
              <span className="text-base font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {stats.todayMinutes} min
              </span>
            </div>
            <div className="rounded-2xl bg-[#F7F8FD] dark:bg-[#0B1120] border border-slate-200/80 dark:border-slate-800 px-3.5 py-2.5">
              <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                Completed Total
              </span>
              <span className="text-base font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                {stats.totalCompleted}
              </span>
            </div>
          </div>
        </div>

        {/* Focus Timer Card */}
        <div
          ref={focusCardRef}
          className="lg:col-span-5 bg-white dark:bg-[#111827] border border-slate-200/80 dark:border-slate-800 kv-surface rounded-3xl p-5 sm:p-6 flex flex-col justify-between gap-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 block">
                Focus Study Timer
              </span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate block">
                {focusedTaskTitle ? `Focusing on: ${focusedTaskTitle}` : 'Pick a block length to start'}
              </span>
            </div>
            <div className="flex items-center gap-1">
              {[15, 25, 50].map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setTimerDuration(m)}
                  className={`px-2 py-1 rounded text-[11px] font-mono cursor-pointer ${
                    focusPresetMin === m
                      ? 'bg-blue-600 text-white font-semibold'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  {m}m
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 pt-1">
            <div>
              <span className="text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 block">
                {formatTimerSeconds(secondsLeft)}
              </span>
              {timerFinished && (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                  <BellRing className="w-3 h-3" />
                  <span>Session complete!</span>
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setTimerFinished(false);
                  if (secondsLeft === 0) {
                    setSecondsLeft(focusPresetMin * 60);
                    setTimerRunning(true);
                  } else {
                    setTimerRunning((r) => !r);
                  }
                }}
                className="kv-pressable min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-full text-xs font-semibold bg-[#2563EB] text-white hover:bg-blue-700 cursor-pointer"
              >
                {timerRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                <span>{timerRunning ? 'Pause' : secondsLeft === 0 ? 'Restart' : 'Start'}</span>
              </button>
              <button
                type="button"
                onClick={() => setTimerDuration(focusPresetMin)}
                aria-label="Reset focus timer"
                className="kv-pressable min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-full border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Main Split: Left (Add Task + AI Planner) | Right (Schedule & Tasks) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <aside className="lg:col-span-4 space-y-5">
          {/* Add Study Task Form */}
          <form
            onSubmit={(e) => void handleCreateTask(e)}
            className="bg-white dark:bg-[#111827] border border-slate-200/80 dark:border-slate-800 kv-surface rounded-3xl p-5 space-y-4"
          >
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Plus className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span>Add Study Task</span>
            </h2>

            <div className="space-y-3">
              <div>
                <label
                  htmlFor="todo-title"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Task
                </label>
                <input
                  id="todo-title"
                  type="text"
                  maxLength={VAULT_LIMITS.TITLE_MAX}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g., Practice 3 NPV problems & take quiz"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="todo-date"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Date
                  </label>
                  <input
                    id="todo-date"
                    type="date"
                    value={scheduledDate}
                    onChange={(e) => setScheduledDate(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                </div>

                <div>
                  <label
                    htmlFor="todo-slot"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Time Block
                  </label>
                  <select
                    id="todo-slot"
                    value={timeSlot}
                    onChange={(e) => setTimeSlot(e.target.value as TodoTimeSlot)}
                    className="w-full px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  >
                    <option value="morning">Morning</option>
                    <option value="afternoon">Afternoon</option>
                    <option value="evening">Evening</option>
                    <option value="anytime">Anytime</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label
                    htmlFor="todo-start"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Start (opt.)
                  </label>
                  <input
                    id="todo-start"
                    type="time"
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    className="w-full px-2 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                </div>

                <div>
                  <label
                    htmlFor="todo-duration"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Duration
                  </label>
                  <select
                    id="todo-duration"
                    value={durationMinutes}
                    onChange={(e) => setDurationMinutes(Number(e.target.value))}
                    className="w-full px-2 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  >
                    <option value={15}>15m</option>
                    <option value={30}>30m</option>
                    <option value={45}>45m</option>
                    <option value={60}>60m</option>
                    <option value={90}>90m</option>
                    <option value={120}>120m</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="todo-priority"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Priority
                  </label>
                  <select
                    id="todo-priority"
                    value={priority}
                    onChange={(e) => setPriority(e.target.value as TodoPriority)}
                    className="w-full px-2 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  >
                    <option value="high">High</option>
                    <option value="medium">Medium</option>
                    <option value="low">Low</option>
                  </select>
                </div>
              </div>

              {courses.length > 0 && (
                <div className="grid grid-cols-1 gap-2.5">
                  <div>
                    <label
                      htmlFor="todo-course"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Course Folder (optional)
                    </label>
                    <select
                      id="todo-course"
                      value={selectedCourseCode}
                      onChange={(e) => {
                        setSelectedCourseCode(e.target.value);
                        setSelectedNoteId('');
                      }}
                      className="w-full px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    >
                      <option value="">General / No course</option>
                      {courses.map((c) => (
                        <option key={c.id} value={c.code}>
                          {c.code} {c.name && c.name !== c.code ? `— ${c.name}` : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  {availableCourseNotes.length > 0 && (
                    <div>
                      <label
                        htmlFor="todo-note"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                      >
                        Link Lecture Note (optional)
                      </label>
                      <select
                        id="todo-note"
                        value={selectedNoteId}
                        onChange={(e) => setSelectedNoteId(e.target.value)}
                        className="w-full px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                      >
                        <option value="">None</option>
                        {availableCourseNotes.map((n) => (
                          <option key={n.id} value={n.id}>
                            [{n.courseCode}] {n.title}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}

              <div>
                <input
                  type="text"
                  maxLength={VAULT_LIMITS.TODO_NOTES_MAX}
                  value={taskNotes}
                  onChange={(e) => setTaskNotes(e.target.value)}
                  placeholder="Optional note (e.g., Focus on chapter 4 formulas)"
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
                />
              </div>

              <button
                type="submit"
                disabled={!title.trim() || savingTask}
                className="kv-pressable w-full min-h-[44px] inline-flex items-center justify-center gap-1.5 px-4 rounded-full text-xs font-semibold bg-[#2563EB] text-white hover:bg-blue-700 disabled:opacity-40 cursor-pointer"
              >
                {savingTask ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Plus className="w-3.5 h-3.5" />
                )}
                <span>Add to Schedule</span>
              </button>
            </div>
          </form>

          {/* AI Exam Schedule Builder */}
          <div className="bg-white dark:bg-[#111827] border border-slate-200/80 dark:border-slate-800 kv-surface rounded-3xl p-5 space-y-3.5">
            <div className="flex items-start gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-blue-600/10 border border-blue-600/20 flex items-center justify-center shrink-0">
                <Sparkles className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  AI Study Schedule Builder
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Automatically turns your unmastered notes into a daily study plan before your exam.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label
                  htmlFor="ai-exam-date"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Exam / Target Date
                </label>
                <input
                  id="ai-exam-date"
                  type="date"
                  min={todayKey}
                  value={examDate}
                  onChange={(e) => setExamDate(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label
                  htmlFor="ai-hours-day"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Hours / Day
                </label>
                <select
                  id="ai-hours-day"
                  value={hoursPerDay}
                  onChange={(e) => setHoursPerDay(Number(e.target.value))}
                  className="w-full px-2.5 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                >
                  <option value={1}>1 hr/day</option>
                  <option value={2}>2 hrs/day</option>
                  <option value={3}>3 hrs/day</option>
                  <option value={4}>4 hrs/day</option>
                  <option value={6}>6 hrs/day</option>
                </select>
              </div>
            </div>

            {courses.length > 0 && (
              <div>
                <label
                  htmlFor="ai-plan-course"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Focus Course
                </label>
                <select
                  id="ai-plan-course"
                  value={planCourse}
                  onChange={(e) => setPlanCourse(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                >
                  <option value="ALL">All Courses ({notes.length} notes)</option>
                  {courses.map((c) => (
                    <option key={c.id} value={c.code}>
                      {c.code}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <button
              type="button"
              disabled={buildingPlan || !isOnline}
              onClick={() => void handleBuildAiPlan()}
              title={!isOnline ? 'Connect to internet to build an AI study plan' : undefined}
              className="kv-pressable w-full min-h-[44px] inline-flex items-center justify-center gap-1.5 px-4 rounded-full text-xs font-semibold border border-[#2563EB]/30 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
            >
              {buildingPlan ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Building your schedule...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{isOnline ? 'Build My Study Plan' : 'AI Plan Unavailable Offline'}</span>
                </>
              )}
            </button>

            {planError && (
              <p className="text-xs text-red-600 dark:text-red-400">{planError}</p>
            )}
            {planSummary && (
              <p className="text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 rounded-lg p-3">
                {planSummary}
              </p>
            )}
          </div>
        </aside>

        {/* Right: Structured Daily Schedule & To-Do List */}
        <section className="lg:col-span-8 space-y-4">
          {/* Filter Tabs */}
          <div className="bg-white dark:bg-[#111827] border border-slate-200/80 dark:border-slate-800 kv-surface rounded-2xl p-3 flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex p-1 rounded-full bg-[#F7F8FD] dark:bg-[#0B1120] overflow-x-auto max-w-full">
              {(
                [
                  { id: 'today', label: 'Today' },
                  { id: 'upcoming', label: 'Upcoming' },
                  { id: 'all', label: 'All Tasks' },
                  { id: 'completed', label: `Completed (${stats.totalCompleted})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    filter === tab.id
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {courses.length > 0 && (
              <select
                aria-label="Filter tasks by course"
                value={courseFilter}
                onChange={(e) => setCourseFilter(e.target.value)}
                className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-200"
              >
                <option value="ALL">All Courses</option>
                {courses.map((c) => (
                  <option key={c.id} value={c.code}>
                    {c.code}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* Direct Phone Alarm & Calendar Sync Bar */}
          <div className="bg-white dark:bg-[#111827] border border-slate-200/80 dark:border-slate-800 kv-surface rounded-2xl px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-[#2563EB]/10 border border-[#2563EB]/20 flex items-center justify-center shrink-0 mt-0.5 sm:mt-0">
                <Smartphone className="w-4 h-4 text-[#2563EB] dark:text-blue-400" />
              </div>
              <div className="min-w-0">
                <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 block">
                  Sync Study Alarms to Phone
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 block">
                  Export to Apple or Google Calendar so reminders ring on your phone even when KlasVault is closed.
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void handleEnablePhoneAlerts()}
                className={`kv-pressable min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
                  alertPermission === 'granted'
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-slate-200 dark:border-slate-700 bg-[#F7F8FD] dark:bg-[#0B1120] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {alertPermission === 'granted' ? (
                  <BellRing className="w-3.5 h-3.5" />
                ) : (
                  <Bell className="w-3.5 h-3.5" />
                )}
                <span>{alertPermission === 'granted' ? 'Phone Alerts On' : 'Enable Alerts'}</span>
              </button>

              <button
                type="button"
                disabled={syncingPhoneCalendar || stats.totalPending === 0}
                onClick={() => {
                  const pendingUpcoming = todos.filter((t) => !t.completed);
                  void handleSyncTasksToPhone(pendingUpcoming);
                }}
                className="kv-pressable min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-full text-xs font-semibold bg-[#2563EB] text-white hover:bg-blue-700 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              >
                {syncingPhoneCalendar ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CalendarPlus className="w-3.5 h-3.5" />
                )}
                <span>Sync Schedule (.ics)</span>
              </button>
            </div>
          </div>

          {ringingTask && (
            <div
              role="alert"
              className="px-4 py-3 rounded-xl border border-blue-500/40 bg-blue-50 dark:bg-blue-950/50 text-xs text-blue-900 dark:text-blue-100 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <BellRing className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 animate-pulse" />
                <span className="font-semibold">
                  Study Alarm: {ringingTask.courseCode ? `[${ringingTask.courseCode}] ` : ''}
                  {ringingTask.title}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setTimerDuration(Math.max(5, ringingTask.durationMinutes), ringingTask.title);
                    setTimerRunning(true);
                    setRingingTask(null);
                    focusCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                  }}
                  className="px-2.5 py-1 rounded-md bg-blue-600 text-white font-semibold hover:bg-blue-700 cursor-pointer"
                >
                  Start Focus Timer
                </button>
                <button
                  type="button"
                  onClick={() => setRingingTask(null)}
                  className="px-2 py-1 rounded-md border border-blue-300 dark:border-blue-800 hover:bg-blue-100 dark:hover:bg-blue-900/50 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {taskError && (
            <div
              role="alert"
              className="px-4 py-2.5 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-3"
            >
              <span>{taskError}</span>
              <button
                type="button"
                onClick={() => setTaskError(null)}
                className="underline shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Empty State or Time-Blocked Schedule */}
          {visibleTodos.length === 0 ? (
            <div className="bg-white dark:bg-[#111827] border border-slate-200/80 dark:border-slate-800 kv-surface rounded-3xl p-12 text-center space-y-3">
              <div className="mx-auto w-12 h-12 rounded-2xl bg-[#F7F8FD] dark:bg-[#0B1120] border border-slate-200/80 dark:border-slate-800 flex items-center justify-center">
                <Calendar className="w-5 h-5 text-[#2563EB] dark:text-blue-400" />
              </div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {filter === 'completed'
                  ? 'No completed tasks yet'
                  : 'Your study schedule is open'}
              </h3>
              <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                Add a task on the left for Morning, Afternoon, or Evening—or let the AI Study Schedule Builder plan your week from your lecture notes.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {SLOT_ORDER.map((slot) => {
                const items = groupedBySlot.get(slot) || [];
                if (items.length === 0) return null;
                const meta = SLOT_META[slot];
                const SlotIcon = meta.icon;

                return (
                  <div
                    key={slot}
                    className="bg-white dark:bg-[#111827] border border-slate-200/80 dark:border-slate-800 kv-surface rounded-3xl overflow-hidden"
                  >
                    <div className="px-4 py-3 border-b border-slate-200/80 dark:border-slate-800 bg-[#F7F8FD]/90 dark:bg-[#0B1120] flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <SlotIcon className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {meta.label}
                        </span>
                        <span className="text-[11px] text-slate-400">{meta.subtitle}</span>
                      </div>
                      <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        {items.length} {items.length === 1 ? 'task' : 'tasks'}
                      </span>
                    </div>

                    <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {items.map((item) => {
                        const linkedNote = item.noteId ? noteMap.get(item.noteId) : undefined;
                        const courseColor = item.courseCode
                          ? courseColorMap.get(item.courseCode.toUpperCase())
                          : undefined;

                        return (
                          <div
                            key={item.id}
                            className="p-4 hover:bg-slate-50/60 dark:hover:bg-slate-800/30 transition-colors space-y-2.5"
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex items-start gap-3 min-w-0 flex-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setTaskError(null);
                                    void Promise.resolve(onToggleTodo(item)).catch((err) => {
                                      setTaskError(
                                        formatExactError(err) || 'Unable to update study task.'
                                      );
                                    });
                                  }}
                                  aria-label={
                                    item.completed
                                      ? `Mark ${item.title} incomplete`
                                      : `Mark ${item.title} complete`
                                  }
                                  className="mt-0.5 text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 cursor-pointer shrink-0"
                                >
                                  {item.completed ? (
                                    <CheckCircle2 className="w-5 h-5 text-emerald-500" />
                                  ) : (
                                    <Circle className="w-5 h-5" />
                                  )}
                                </button>

                                <div className="min-w-0 flex-1 space-y-1.5">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span
                                      className={`text-sm font-medium ${
                                        item.completed
                                          ? 'line-through text-slate-400 dark:text-slate-500'
                                          : 'text-slate-900 dark:text-slate-100'
                                      }`}
                                    >
                                      {item.title}
                                    </span>
                                    <span
                                      className={`px-2 py-0.5 rounded text-[10px] font-semibold uppercase ${PRIORITY_STYLES[item.priority]}`}
                                    >
                                      {item.priority}
                                    </span>
                                  </div>

                                  {item.notes && (
                                    <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                                      {item.notes}
                                    </p>
                                  )}

                                  <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                                    {item.courseCode && (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-semibold">
                                        <span
                                          className="w-1.5 h-1.5 rounded-xs"
                                          style={{ backgroundColor: courseColor || '#2563EB' }}
                                        />
                                        <span>{item.courseCode}</span>
                                      </span>
                                    )}
                                    <span>{item.scheduledDate}</span>
                                    {!item.completed && item.scheduledDate < todayKey && (
                                      <span className="font-sans font-semibold text-amber-600 dark:text-amber-400">
                                        · Overdue
                                      </span>
                                    )}
                                    {item.startTime && <span>· {item.startTime}</span>}
                                    <span>· {item.durationMinutes} min</span>

                                    {linkedNote && (
                                      <button
                                        type="button"
                                        onClick={() => onOpenNote(linkedNote)}
                                        className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline font-sans font-medium cursor-pointer"
                                      >
                                        <BookOpen className="w-3 h-3" />
                                        <span>Open {linkedNote.title}</span>
                                      </button>
                                    )}
                                  </div>
                                </div>
                              </div>

                              <div className="flex items-center gap-1 shrink-0">
                                {!item.completed && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedSyncTodoId((prev) =>
                                          prev === item.id ? null : item.id
                                        )
                                      }
                                      title="Sync study alarm to phone calendar"
                                      aria-label={`Sync ${item.title} to phone calendar`}
                                      className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border cursor-pointer ${
                                        expandedSyncTodoId === item.id
                                          ? 'border-blue-600/40 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                                      }`}
                                    >
                                      <CalendarPlus className="w-3 h-3" />
                                      <span className="hidden sm:inline">Alarm</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setTimerDuration(
                                          Math.max(5, item.durationMinutes),
                                          item.title
                                        );
                                        setTimerRunning(true);
                                        focusCardRef.current?.scrollIntoView({
                                          behavior: 'smooth',
                                          block: 'nearest',
                                        });
                                      }}
                                      title="Start focus timer for this task"
                                      className="px-2.5 py-1 rounded-md text-[11px] font-medium border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                                    >
                                      Focus
                                    </button>
                                  </>
                                )}
                                <button
                                  type="button"
                                  disabled={deletingTodoId === item.id}
                                  onClick={() => {
                                    if (deletingTodoId === item.id) return;
                                    setDeletingTodoId(item.id);
                                    setTaskError(null);
                                    void Promise.resolve(onDeleteTodo(item))
                                      .then(() => {
                                        onNotify?.('Study task removed.', 'info');
                                      })
                                      .catch((err) => {
                                        const message =
                                          formatExactError(err) || 'Unable to delete study task.';
                                        setTaskError(message);
                                        onNotify?.(message, 'error');
                                      })
                                      .finally(() => {
                                        setDeletingTodoId((prev) => (prev === item.id ? null : prev));
                                      });
                                  }}
                                  aria-label={`Delete ${item.title}`}
                                  className="p-1.5 rounded-md text-slate-400 hover:text-red-500 hover:bg-red-500/10 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                                >
                                  {deletingTodoId === item.id ? (
                                    <Loader2 className="w-4 h-4 animate-spin" />
                                  ) : (
                                    <Trash2 className="w-4 h-4" />
                                  )}
                                </button>
                              </div>
                            </div>

                            {expandedSyncTodoId === item.id && !item.completed && (
                              <div className="ml-8 flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800/80">
                                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                  Add phone alarm (15m heads-up + start alert):
                                </span>
                                <button
                                  type="button"
                                  disabled={syncingTaskId === item.id}
                                  onClick={() => void handleSyncTasksToPhone([item], item.id)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-45 cursor-pointer"
                                >
                                  {syncingTaskId === item.id ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <CalendarPlus className="w-3 h-3" />
                                  )}
                                  <span>Phone Calendar (.ics)</span>
                                </button>
                                <a
                                  href={buildGoogleCalendarEventUrl(item)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                                >
                                  <span>Google Calendar</span>
                                  <ExternalLink className="w-3 h-3" />
                                </a>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
