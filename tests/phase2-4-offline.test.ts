import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateNetworkSnapshot } from '../src/lib/connectivity.ts';
import { computeAcademicIntelligence } from '../src/lib/academicIntelligence.ts';
import {
  clearInProgressQuiz,
  clearOfflineFileCache,
  getInProgressQuiz,
  hasOfflineFile,
  removeNotesOfflineCache,
  saveInProgressQuiz,
  saveOfflineFile,
} from '../src/lib/offlineFiles.ts';
import type {
  CourseFolder,
  Flashcard,
  LectureNote,
  QuizResultRecord,
  StudyTodoItem,
} from '../src/types/vault.ts';

test('evaluateNetworkSnapshot classifies online, limited, and offline tiers accurately', () => {
  const offlineSnap = evaluateNetworkSnapshot(false, { effectiveType: '4g', rtt: 50 });
  assert.equal(offlineSnap.tier, 'offline');
  assert.equal(offlineSnap.isOnline, false);

  const onlineSnap = evaluateNetworkSnapshot(true, {
    effectiveType: '4g',
    type: 'wifi',
    rtt: 45,
    downlink: 12,
    saveData: false,
  });
  assert.equal(onlineSnap.tier, 'online');
  assert.equal(onlineSnap.isOnline, true);
  assert.equal(onlineSnap.isCellularLikely, false);

  const saveDataSnap = evaluateNetworkSnapshot(true, {
    effectiveType: '4g',
    type: 'cellular',
    saveData: true,
    rtt: 80,
    downlink: 8,
  });
  assert.equal(saveDataSnap.tier, 'limited');
  assert.equal(saveDataSnap.isCellularLikely, true);

  const twoGSnap = evaluateNetworkSnapshot(true, {
    effectiveType: '2g',
    rtt: 400,
    downlink: 0.4,
  });
  assert.equal(twoGSnap.tier, 'limited');
  assert.equal(twoGSnap.isCellularLikely, true);

  const highRttSnap = evaluateNetworkSnapshot(true, {
    effectiveType: '4g',
    rtt: 1100,
    downlink: 5,
  });
  assert.equal(highRttSnap.tier, 'limited');
});

test('computeAcademicIntelligence computes evidence-based readiness without fabricated metrics', () => {
  const now = 1_760_000_000_000;
  const courses: CourseFolder[] = [
    {
      id: 'c1',
      ownerId: 'u1',
      visibility: 'private',
      code: 'CSC 201',
      name: 'Data Structures',
      color: '#2563EB',
      createdAtMs: now - 10_000,
      updatedAtMs: now - 10_000,
    },
    {
      id: 'c2',
      ownerId: 'u1',
      visibility: 'private',
      code: 'MTH 202',
      name: 'Linear Algebra',
      color: '#10B981',
      createdAtMs: now - 10_000,
      updatedAtMs: now - 10_000,
    },
  ];

  const notes: LectureNote[] = [
    {
      id: 'n1',
      ownerId: 'u1',
      visibility: 'private',
      courseCode: 'CSC 201',
      title: 'Binary Trees Lecture',
      fileName: 'trees.pdf',
      mimeType: 'application/pdf',
      fileSize: 20_000,
      contentText: 'Trees content',
      topics: ['Trees'],
      mastered: false,
      lastQuizScore: 2,
      lastQuizTotal: 5,
      createdAtMs: now - 5000,
      updatedAtMs: now - 5000,
    },
    {
      id: 'n2',
      ownerId: 'u1',
      visibility: 'private',
      courseCode: 'MTH 202',
      title: 'Eigenvalues Handout',
      fileName: 'eigen.pdf',
      mimeType: 'application/pdf',
      fileSize: 25_000,
      contentText: 'Eigenvalues content',
      topics: ['Eigenvalues'],
      mastered: false,
      createdAtMs: now - 4000,
      updatedAtMs: now - 4000,
    },
  ];

  // Zero quiz attempts -> accuracy must be null (no fake percentages)
  const emptyAttemptsSummary = computeAcademicIntelligence({
    courses,
    notes: [notes[1]],
    quizResults: [],
    flashcards: [],
    todos: [],
    nowMs: now,
  });
  assert.equal(emptyAttemptsSummary.overallAccuracyPercent, null);
  assert.equal(emptyAttemptsSummary.totalQuizAttempts, 0);
  assert.equal(emptyAttemptsSummary.recommendations[0]?.kind, 'first_quiz');

  // With weak quiz attempt + due flashcards + no upcoming tasks -> prioritized recommendations
  const quizResults: QuizResultRecord[] = [
    {
      id: 'q1',
      ownerId: 'u1',
      noteId: 'n1',
      courseCode: 'CSC 201',
      score: 2,
      total: 5,
      completedAtMs: now - 1000,
      passed: false,
    },
  ];
  const flashcards: Flashcard[] = [
    {
      id: 'fc1',
      ownerId: 'u1',
      courseCode: 'CSC 201',
      noteId: 'n1',
      front: 'Height of balanced BST?',
      back: 'O(log n)',
      intervalDays: 1,
      repetitions: 1,
      easeFactor: 2.5,
      nextReviewAtMs: now - 500,
      createdAtMs: now - 3000,
      updatedAtMs: now - 3000,
    },
  ];
  const todos: StudyTodoItem[] = [];

  const summary = computeAcademicIntelligence({
    courses,
    notes,
    quizResults,
    flashcards,
    todos,
    nowMs: now,
  });

  assert.equal(summary.overallAccuracyPercent, 40);
  assert.equal(summary.totalDueFlashcards, 1);
  assert.equal(summary.masteredNotes, 0);
  assert.ok(summary.recommendations.some((r) => r.kind === 'retake_quiz' && r.note?.id === 'n1'));
  assert.ok(
    summary.recommendations.some(
      (r) => r.kind === 'review_flashcards' && r.courseCode === 'CSC 201'
    )
  );
  assert.ok(
    summary.recommendations.some(
      (r) => r.kind === 'schedule_revision' && r.courseCode === 'CSC 201'
    )
  );
});

test('in-progress quiz sessions save, resume, clear, and isolate per user', () => {
  clearInProgressQuiz('student_one', 'note_quiz_1');
  clearInProgressQuiz('student_two', 'note_quiz_1');

  saveInProgressQuiz('student_one', {
    noteId: 'note_quiz_1',
    attemptId: 'attempt_123',
    currentIdx: 2,
    answers: { 0: 1, 1: 3 },
    timedMode: true,
    elapsedSeconds: 145,
  });

  const restoredOne = getInProgressQuiz('student_one', 'note_quiz_1');
  assert.ok(restoredOne);
  assert.equal(restoredOne.attemptId, 'attempt_123');
  assert.equal(restoredOne.currentIdx, 2);
  assert.equal(restoredOne.answers[1], 3);
  assert.equal(restoredOne.timedMode, true);
  assert.equal(restoredOne.elapsedSeconds, 145);

  // User two must not see student_one's interrupted attempt
  assert.equal(getInProgressQuiz('student_two', 'note_quiz_1'), null);

  clearInProgressQuiz('student_one', 'note_quiz_1');
  assert.equal(getInProgressQuiz('student_one', 'note_quiz_1'), null);
});

test('removeNotesOfflineCache deletes selected course notes only for the target user', async () => {
  await clearOfflineFileCache('user_alpha');
  await clearOfflineFileCache('user_beta');

  const blobA = new Blob(['Course 1'], { type: 'text/plain' });
  const blobB = new Blob(['Course 2'], { type: 'text/plain' });

  await saveOfflineFile('user_alpha', 'n_csc_1', blobA, 'CSC 1');
  await saveOfflineFile('user_alpha', 'n_mth_1', blobB, 'MTH 1');
  await saveOfflineFile('user_beta', 'n_csc_1', blobA, 'Beta CSC 1');

  const removed = await removeNotesOfflineCache('user_alpha', ['n_csc_1']);
  assert.equal(removed, 1);

  assert.equal(await hasOfflineFile('user_alpha', 'n_csc_1'), false);
  assert.equal(await hasOfflineFile('user_alpha', 'n_mth_1'), true);
  assert.equal(await hasOfflineFile('user_beta', 'n_csc_1'), true);

  await clearOfflineFileCache('user_alpha');
  await clearOfflineFileCache('user_beta');
});
