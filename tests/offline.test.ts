import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearOfflineFileCache,
  deleteOfflineFile,
  formatOfflineSizeMb,
  getCachedQuantLab,
  getCachedQuiz,
  getOfflineCacheStats,
  getOfflineFile,
  hasOfflineFile,
  listCachedQuantNoteIds,
  listCachedQuizNoteIds,
  listOfflineNoteIds,
  saveCachedQuantLab,
  saveCachedQuiz,
  saveOfflineFile,
  subscribeOfflineCacheChanges,
} from '../src/lib/offlineFiles.ts';

test('offlineFiles saves, retrieves, lists, calculates stats, and deletes blobs per user', async () => {
  await clearOfflineFileCache('user_a');
  await clearOfflineFileCache('user_b');

  const pdfBlob = new Blob(['%PDF-1.4 Lecture notes content'], { type: 'application/pdf' });
  const pptxBlob = new Blob([new Uint8Array(2048)], {
    type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  });
  const docxBlob = new Blob(['DOCX payload'], {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });

  let notifications = 0;
  const unsub = subscribeOfflineCacheChanges(() => {
    notifications++;
  });

  await saveOfflineFile('user_a', 'note_1', pdfBlob, 'Extracted text 1', {
    fileName: 'cardiology.pdf',
    mimeType: 'application/pdf',
  });
  await saveOfflineFile('user_a', 'note_2', pptxBlob, 'Slide 1 text', {
    fileName: 'pharmacology.pptx',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  });
  await saveOfflineFile('user_b', 'note_b1', docxBlob, 'User B notes', {
    fileName: 'anatomy.docx',
  });

  assert.equal(notifications, 3);
  assert.equal(await hasOfflineFile('user_a', 'note_1'), true);
  assert.equal(await hasOfflineFile('user_a', 'note_2'), true);
  assert.equal(await hasOfflineFile('user_a', 'note_b1'), false);

  const loaded1 = await getOfflineFile('user_a', 'note_1');
  assert.ok(loaded1);
  assert.equal(loaded1.fileName, 'cardiology.pdf');
  assert.equal(loaded1.contentText, 'Extracted text 1');
  assert.equal(await loaded1.blob.text(), '%PDF-1.4 Lecture notes content');

  const idsA = await listOfflineNoteIds('user_a');
  assert.deepEqual(idsA.sort(), ['note_1', 'note_2']);

  const statsA = await getOfflineCacheStats('user_a');
  assert.equal(statsA.fileCount, 2);
  assert.equal(statsA.totalBytes, pdfBlob.size + pptxBlob.size);

  await deleteOfflineFile('user_a', 'note_1');
  assert.equal(await hasOfflineFile('user_a', 'note_1'), false);

  const removedA = await clearOfflineFileCache('user_a');
  assert.equal(removedA, 1);
  assert.equal((await getOfflineCacheStats('user_a')).fileCount, 0);

  // User B's offline files remain completely untouched
  assert.equal(await hasOfflineFile('user_b', 'note_b1'), true);
  assert.equal((await getOfflineCacheStats('user_b')).fileCount, 1);

  await clearOfflineFileCache('user_b');
  unsub();
});

test('formatOfflineSizeMb formats KB and MB cleanly', () => {
  assert.equal(formatOfflineSizeMb(0), '0.0 MB');
  assert.equal(formatOfflineSizeMb(2048), '2 KB');
  assert.equal(formatOfflineSizeMb(5 * 1024 * 1024), '5.0 MB');
  assert.equal(formatOfflineSizeMb(1.25 * 1024 * 1024), '1.3 MB');
});

test('cached quizzes and quant lab problems persist per user and note', () => {
  saveCachedQuiz('student_1', 'note_quiz_1', {
    quizToken: 'tok_123',
    questions: [
      {
        id: 'q1',
        question: 'What is the primary pacemaker of the heart?',
        options: ['SA node', 'AV node', 'Purkinje fibers', 'Bundle of His'],
        correctIndex: 0,
        explanation: 'The sinoatrial (SA) node initiates normal sinus rhythm.',
      },
    ],
  });

  saveCachedQuantLab('student_1', 'note_quant_1', {
    noteHasExplicitFormulas: true,
    formulas: [
      {
        name: 'IV Flow Rate',
        expression: 'gtt/min = (Volume mL × Drop Factor gtt/mL) / Time min',
        variables: [
          { symbol: 'Volume', meaning: 'Total infusion volume in mL' },
          { symbol: 'Time', meaning: 'Total time in minutes' },
        ],
        whenToUse: 'Use for gravity IV drip calculations.',
      },
    ],
    problem: {
      formulaName: 'IV Flow Rate',
      scenarioTitle: 'IV Drip Rate Calculation',
      prompt: 'Infuse 1000 mL over 8 hours with a 15 gtt/mL tubing set. Calculate gtt/min.',
      givenValues: [
        { label: 'Volume', value: '1000 mL' },
        { label: 'Time', value: '8 hours' },
      ],
      targetUnit: 'gtt/min',
      expectedAnswer: '31.25 gtt/min',
      numericAnswer: 31.25,
      hint: 'Convert hours to minutes first.',
      steps: [
        {
          stepNumber: 1,
          title: 'Convert hours to minutes',
          calculation: '8 × 60',
          result: '480 min',
          explanation: 'Multiply hours by 60 to get total minutes.',
        },
        {
          stepNumber: 2,
          title: 'Compute drip rate',
          calculation: '(1000 × 15) / 480',
          result: '31.25 gtt/min',
          explanation: 'Divide total drops by total minutes.',
        },
      ],
    },
  });

  const cachedQuiz = getCachedQuiz('student_1', 'note_quiz_1');
  assert.ok(cachedQuiz);
  assert.equal(cachedQuiz.questions.length, 1);
  assert.equal(cachedQuiz.questions[0].correctIndex, 0);
  assert.deepEqual(listCachedQuizNoteIds('student_1'), ['note_quiz_1']);
  assert.deepEqual(listCachedQuizNoteIds('student_2'), []);

  const cachedQuant = getCachedQuantLab('student_1', 'note_quant_1');
  assert.ok(cachedQuant);
  assert.equal(cachedQuant.problem.numericAnswer, 31.25);
  assert.deepEqual(listCachedQuantNoteIds('student_1'), ['note_quant_1']);
});
