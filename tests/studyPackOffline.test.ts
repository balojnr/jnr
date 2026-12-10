import test from 'node:test';
import assert from 'node:assert/strict';
import {
  composeNoteContentWithBreakdown,
  splitNoteBreakdownAndText,
  VAULT_LIMITS,
} from '../src/types/vault.ts';
import {
  deleteOfflineFile,
  getCachedQuiz,
  getCachedStudyPack,
  hydrateOfflineStudyPacks,
  listCachedStudyPackNoteIds,
  saveCachedStudyPack,
} from '../src/lib/offlineFiles.ts';

test('composeNoteContentWithBreakdown and splitNoteBreakdownAndText round-trip cleanly', () => {
  const breakdown = '### Core Concepts\n- Big-O notation measures asymptotic upper bounds.';
  const handout = 'Page 1: Introduction to Algorithms and Asymptotic Analysis.';

  const combined = composeNoteContentWithBreakdown(breakdown, handout);
  const parsed = splitNoteBreakdownAndText(combined);

  assert.equal(parsed.examBreakdown, breakdown);
  assert.equal(parsed.handoutText, handout);
});

test('composeNoteContentWithBreakdown respects VAULT_LIMITS.CONTENT_TEXT_MAX', () => {
  const breakdown = '### Exam Summary\nKey points for the exam.';
  const hugeHandout = 'A'.repeat(VAULT_LIMITS.CONTENT_TEXT_MAX + 5000);

  const combined = composeNoteContentWithBreakdown(breakdown, hugeHandout);
  assert.ok(combined.length <= VAULT_LIMITS.CONTENT_TEXT_MAX);

  const parsed = splitNoteBreakdownAndText(combined);
  assert.equal(parsed.examBreakdown, breakdown);
  assert.ok(parsed.handoutText.length > 0);
});

test('saveCachedStudyPack stores breakdown, flashcards, quiz, and cleans up per user on delete', async () => {
  const uidA = 'student_alpha';
  const uidB = 'student_beta';
  const noteId = 'note_pack_1';

  saveCachedStudyPack(uidA, noteId, {
    title: 'Data Structures Week 1',
    courseCode: 'CSC 201',
    examBreakdown: '### Exam Points\n- Stack is LIFO.',
    topics: ['Stacks', 'Queues'],
    flashcards: [
      { front: 'What order does a stack follow?', back: 'LIFO (Last In, First Out).' },
    ],
    quiz: {
      quizToken: 'signed_tok_abc',
      questions: [
        {
          id: 'q1',
          question: 'Which structure uses LIFO?',
          options: ['Stack', 'Queue', 'Heap', 'Graph'],
          correctIndex: 0,
          sourceRef: 'Slide 4',
          explanation: 'Stacks pop the most recently pushed item first; Queue is FIFO, Heap orders by priority, and Graph models edges.',
        },
      ],
    },
  });

  const loadedA = getCachedStudyPack(uidA, noteId);
  assert.ok(loadedA);
  assert.equal(loadedA.title, 'Data Structures Week 1');
  assert.equal(loadedA.flashcards.length, 1);
  assert.equal(loadedA.quiz.questions.length, 1);
  assert.equal(loadedA.quiz.questions[0].sourceRef, 'Slide 4');

  assert.deepEqual(listCachedStudyPackNoteIds(uidA), [noteId]);
  assert.deepEqual(listCachedStudyPackNoteIds(uidB), []);
  assert.equal(getCachedStudyPack(uidB, noteId), null);

  const hydratedIds = await hydrateOfflineStudyPacks(uidA);
  assert.deepEqual(hydratedIds, [noteId]);

  // Also mirrors quiz into cached quizzes store
  const mirroredQuiz = getCachedQuiz(uidA, noteId);
  assert.ok(mirroredQuiz);
  assert.equal(mirroredQuiz.quizToken, 'signed_tok_abc');
  assert.equal(mirroredQuiz.questions[0].sourceRef, 'Slide 4');

  await deleteOfflineFile(uidA, noteId);
  assert.equal(getCachedStudyPack(uidA, noteId), null);
  assert.equal(getCachedQuiz(uidA, noteId), null);
  assert.deepEqual(listCachedStudyPackNoteIds(uidA), []);
});
