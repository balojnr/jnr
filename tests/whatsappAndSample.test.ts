import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SAMPLE_FINANCE_HANDOUT,
  buildSampleStudyPlanTasks,
} from '../src/lib/sampleHandout.ts';
import { inferCourseCodeFromFilename } from '../src/lib/whatsappImport.ts';

test('SAMPLE_FINANCE_HANDOUT has full breakdown, 8+ flashcards, 5-Q McPherson exam quiz, and countdown plan', () => {
  assert.equal(SAMPLE_FINANCE_HANDOUT.courseCode, 'FIN 301');
  assert.ok(SAMPLE_FINANCE_HANDOUT.examBreakdown.includes('## Core Concepts'));
  assert.ok(SAMPLE_FINANCE_HANDOUT.examBreakdown.includes('## Key Formulas & Definitions'));
  assert.ok(SAMPLE_FINANCE_HANDOUT.examBreakdown.includes('## Common Exam Traps'));
  assert.ok(SAMPLE_FINANCE_HANDOUT.handoutText.includes('[Page 1]'));
  assert.ok(SAMPLE_FINANCE_HANDOUT.flashcards.length >= 8);
  assert.equal(SAMPLE_FINANCE_HANDOUT.quiz.questions.length, 5);

  for (const q of SAMPLE_FINANCE_HANDOUT.quiz.questions) {
    assert.equal(q.options.length, 4);
    assert.ok(q.correctIndex >= 0 && q.correctIndex < 4);
    assert.ok(q.sourceRef && q.sourceRef.length > 0);
    assert.ok(q.explanation.length > 30);
  }

  const tasks = buildSampleStudyPlanTasks('2026-12-17');
  assert.equal(tasks.length, 3);
  assert.equal(tasks[0].scheduledDate, '2026-12-17');
  assert.equal(tasks[1].scheduledDate, '2026-12-18');
  assert.equal(tasks[2].scheduledDate, '2026-12-19');
});

test('inferCourseCodeFromFilename extracts university course codes and ignores WhatsApp media prefixes', () => {
  assert.equal(inferCourseCodeFromFilename('FIN_301_Capital_Budgeting.pdf'), 'FIN 301');
  assert.equal(inferCourseCodeFromFilename('CSC201-Week2-Trees.pptx'), 'CSC 201');
  assert.equal(inferCourseCodeFromFilename('GST 104 Summary Notes.docx'), 'GST 104');
  assert.equal(inferCourseCodeFromFilename('ACC-302_Ratio_Analysis.pdf'), 'ACC 302');

  // WhatsApp default forwarded filenames must NOT become DOC 202 / IMG 202 etc.
  assert.equal(inferCourseCodeFromFilename('DOC-20261217-WA0014.pdf'), 'GENERAL');
  assert.equal(inferCourseCodeFromFilename('IMG-20261217-WA0002.jpg'), 'GENERAL');
  assert.equal(
    inferCourseCodeFromFilename('DOC-20261217-WA0014.pdf', 'Revision for MGS 305 test'),
    'MGS 305'
  );
});
