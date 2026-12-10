import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGoogleCalendarEventUrl,
  buildStudyTaskIcs,
  resolveStudyWindow,
} from '../src/lib/calendarSync.ts';
import type { StudyTodoItem } from '../src/types/vault.ts';

function makeTask(overrides: Partial<StudyTodoItem> = {}): StudyTodoItem {
  return {
    id: 'todo_1',
    ownerId: 'user_1',
    visibility: 'private',
    title: 'Review CAPM Formulas, Beta & Quiz',
    notes: 'Focus on chapters 3 and 4.\nDo 3 worked problems.',
    courseCode: 'FIN301',
    noteId: 'note_1',
    noteTitle: 'Portfolio Theory Lecture 2',
    scheduledDate: '2026-12-10',
    timeSlot: 'morning',
    durationMinutes: 45,
    priority: 'high',
    completed: false,
    createdAtMs: 1_760_000_000_000,
    updatedAtMs: 1_760_000_000_000,
    ...overrides,
  };
}

test('resolveStudyWindow honors explicit startTime and rolls past midnight cleanly', () => {
  const explicit = resolveStudyWindow(makeTask({ startTime: '14:30', durationMinutes: 45 }));
  assert.equal(explicit.effectiveStartTime, '14:30');
  assert.equal(explicit.startStamp, '20261210T143000');
  assert.equal(explicit.endStamp, '20261210T151500');

  const rollover = resolveStudyWindow(makeTask({ startTime: '23:30', durationMinutes: 60 }));
  assert.equal(rollover.startStamp, '20261210T233000');
  assert.equal(rollover.endStamp, '20261211T003000');

  const slotFallback = resolveStudyWindow(makeTask({ startTime: undefined, timeSlot: 'evening', durationMinutes: 30 }));
  assert.equal(slotFallback.effectiveStartTime, '18:00');
  assert.equal(slotFallback.startStamp, '20261210T180000');
  assert.equal(slotFallback.endStamp, '20261210T183000');
});

test('buildStudyTaskIcs generates RFC 5545 calendar with VALARM alerts and escaped text', () => {
  const ics = buildStudyTaskIcs([makeTask({ startTime: '09:15', durationMinutes: 30 })], {
    reminderMinutes: 15,
    now: new Date('2026-12-10T00:00:00Z'),
  });

  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /BEGIN:VEVENT\r\n/);
  assert.match(ics, /DTSTART:20261210T091500\r\n/);
  assert.match(ics, /DTEND:20261210T094500\r\n/);
  assert.match(ics, /SUMMARY:\[FIN301\] Review CAPM Formulas\\, Beta & Quiz\r\n/);
  assert.match(ics, /TRIGGER:PT0M\r\n/);
  assert.match(ics, /TRIGGER:-PT15M\r\n/);
  assert.match(ics, /BEGIN:VALARM\r\n/);
  assert.match(ics, /END:VCALENDAR\r\n$/);
});

test('buildGoogleCalendarEventUrl builds a valid Google Calendar template URL', () => {
  const urlStr = buildGoogleCalendarEventUrl(
    makeTask({ startTime: '16:00', durationMinutes: 60 })
  );
  const url = new URL(urlStr);
  assert.equal(url.origin, 'https://calendar.google.com');
  assert.equal(url.pathname, '/calendar/render');
  assert.equal(url.searchParams.get('action'), 'TEMPLATE');
  assert.equal(url.searchParams.get('dates'), '20261210T160000/20261210T170000');
  assert.match(url.searchParams.get('text') || '', /FIN301/);
});
