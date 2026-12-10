import type { StudyTodoItem, TodoTimeSlot } from '../types/vault';

export const SLOT_DEFAULT_START_TIME: Record<TodoTimeSlot, string> = {
  morning: '08:00',
  afternoon: '13:00',
  evening: '18:00',
  anytime: '09:00',
};

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

function parseStartTimeOrDefault(
  startTime: string | undefined,
  slot: TodoTimeSlot
): { hour: number; minute: number; label: string } {
  const candidate = (startTime || '').trim();
  const match = /^(\d{1,2}):(\d{2})$/.exec(candidate);
  if (match) {
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      return { hour, minute, label: `${pad2(hour)}:${pad2(minute)}` };
    }
  }
  const fallback = SLOT_DEFAULT_START_TIME[slot] || '09:00';
  const [fbH, fbM] = fallback.split(':').map(Number);
  return { hour: fbH, minute: fbM, label: fallback };
}

function formatUtcCompact(date: Date): string {
  return (
    `${date.getUTCFullYear()}` +
    `${pad2(date.getUTCMonth() + 1)}` +
    `${pad2(date.getUTCDate())}T` +
    `${pad2(date.getUTCHours())}` +
    `${pad2(date.getUTCMinutes())}` +
    `${pad2(date.getUTCSeconds())}`
  );
}

export interface ResolvedStudyWindow {
  startStamp: string;
  endStamp: string;
  effectiveStartTime: string;
  durationMinutes: number;
}

export function resolveStudyWindow(task: StudyTodoItem): ResolvedStudyWindow {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec((task.scheduledDate || '').trim());
  const now = new Date();
  const year = dateMatch ? Number(dateMatch[1]) : now.getFullYear();
  const month = dateMatch ? Number(dateMatch[2]) : now.getMonth() + 1;
  const day = dateMatch ? Number(dateMatch[3]) : now.getDate();

  const { hour, minute, label } = parseStartTimeOrDefault(task.startTime, task.timeSlot);
  const durationMinutes = Math.max(
    10,
    Math.min(360, Math.round(Number(task.durationMinutes) || 30))
  );

  // Use UTC calendar arithmetic to avoid timezone/DST drift when formatting local floating timestamps
  const startUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0);
  const endUtcMs = startUtcMs + durationMinutes * 60_000;

  return {
    startStamp: formatUtcCompact(new Date(startUtcMs)),
    endStamp: formatUtcCompact(new Date(endUtcMs)),
    effectiveStartTime: label,
    durationMinutes,
  };
}

export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

export function buildStudyTaskIcs(
  tasks: StudyTodoItem[],
  options?: {
    calendarName?: string;
    reminderMinutes?: number;
    now?: Date;
  }
): string {
  const calName = options?.calendarName || 'KlasVault Study Alarms';
  const reminderMinutes =
    typeof options?.reminderMinutes === 'number'
      ? Math.max(0, Math.min(120, Math.round(options.reminderMinutes)))
      : 15;
  const dtStamp = `${formatUtcCompact(options?.now ?? new Date())}Z`;

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//KlasVault//Study Planner Alarm//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calName)}`,
  ];

  for (const task of tasks) {
    const windowInfo = resolveStudyWindow(task);
    const summaryText = task.courseCode
      ? `[${task.courseCode}] ${task.title}`
      : task.title;
    const descParts = [
      task.notes ? task.notes.trim() : '',
      task.noteTitle ? `Linked lecture note: ${task.noteTitle}` : '',
      `Priority: ${task.priority.toUpperCase()} | Duration: ${windowInfo.durationMinutes} min`,
      'Synced from KlasVault Study Planner',
    ].filter(Boolean);
    const safeUid = `${(task.id || 'task').replace(/[^a-zA-Z0-9_-]/g, '')}-${windowInfo.startStamp}@klasvault.app`;

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${safeUid}`);
    lines.push(`DTSTAMP:${dtStamp}`);
    lines.push(`DTSTART:${windowInfo.startStamp}`);
    lines.push(`DTEND:${windowInfo.endStamp}`);
    lines.push(`SUMMARY:${escapeIcsText(summaryText)}`);
    lines.push(`DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`);
    lines.push('STATUS:CONFIRMED');

    // Primary alarm right when the study session starts
    lines.push('BEGIN:VALARM');
    lines.push('ACTION:DISPLAY');
    lines.push('TRIGGER:PT0M');
    lines.push(`DESCRIPTION:${escapeIcsText(`Study Alarm: ${summaryText}`)}`);
    lines.push('END:VALARM');

    // Optional heads-up reminder before session start
    if (reminderMinutes > 0) {
      lines.push('BEGIN:VALARM');
      lines.push('ACTION:DISPLAY');
      lines.push(`TRIGGER:-PT${reminderMinutes}M`);
      lines.push(
        `DESCRIPTION:${escapeIcsText(`Starts in ${reminderMinutes} min: ${summaryText}`)}`
      );
      lines.push('END:VALARM');
    }

    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return `${lines.join('\r\n')}\r\n`;
}

export function buildGoogleCalendarEventUrl(task: StudyTodoItem): string {
  const windowInfo = resolveStudyWindow(task);
  const title = task.courseCode ? `[${task.courseCode}] ${task.title}` : task.title;
  const details = [
    task.notes?.trim() || '',
    task.noteTitle ? `Lecture note: ${task.noteTitle}` : '',
    'KlasVault study session',
  ]
    .filter(Boolean)
    .join('\n');

  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: title,
    dates: `${windowInfo.startStamp}/${windowInfo.endStamp}`,
    details,
  });

  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

export async function syncStudyTasksToPhoneCalendar(
  tasks: StudyTodoItem[],
  options?: {
    fileName?: string;
    reminderMinutes?: number;
  }
): Promise<'shared' | 'downloaded'> {
  if (tasks.length === 0) {
    throw new Error('No study tasks available to sync.');
  }

  const icsContent = buildStudyTaskIcs(tasks, {
    reminderMinutes: options?.reminderMinutes ?? 15,
  });
  const fileName = options?.fileName || 'klasvault-study-alarms.ics';
  const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      const icsFile = new File([blob], fileName, { type: 'text/calendar' });
      const canShareFiles =
        typeof navigator.canShare === 'function' && navigator.canShare({ files: [icsFile] });
      if (canShareFiles) {
        await navigator.share({
          title: 'KlasVault Study Alarms',
          text: `Add ${tasks.length} study ${tasks.length === 1 ? 'alarm' : 'alarms'} to your phone calendar`,
          files: [icsFile],
        });
        return 'shared';
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      // Fall back to direct .ics download if share sheet fails
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return 'downloaded';
}
