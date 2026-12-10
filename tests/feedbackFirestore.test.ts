import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFirestoreFeedbackCommitBody,
  resolveServerFirebaseTarget,
  sanitizeFeedbackId,
} from '../server/firestoreFeedback.ts';

test('resolveServerFirebaseTarget resolves project and database ID without email env vars', () => {
  const target = resolveServerFirebaseTarget({} as NodeJS.ProcessEnv);
  assert.ok(target);
  assert.equal(target.projectId, 'central-calling-b83d0');
  assert.equal(target.databaseId, 'ai-studio-31e82da9-fc62-4233-b1f0-244d21d54a8d');
});

test('buildFirestoreFeedbackCommitBody constructs valid Firestore REST commit payload with REQUEST_TIME', () => {
  const { feedbackId, body } = buildFirestoreFeedbackCommitBody(
    {
      projectId: 'central-calling-b83d0',
      databaseId: 'ai-studio-31e82da9-fc62-4233-b1f0-244d21d54a8d',
    },
    {
      uid: 'student_uid_123',
      email: 'student@uni.edu',
      category: 'Bug Report',
      courseDepartment: 'FIN 301',
      message: 'Quiz modal scrolled smoothly on mobile.',
      userAgent: 'Mozilla/5.0',
      currentRoute: '/#library',
      feedbackId: 'fb_test_1',
      clientTimestampMs: 1_760_000_000_000,
    }
  );

  assert.equal(feedbackId, 'fb_test_1');
  const writes = body.writes as Array<{
    update: { name: string; fields: Record<string, { stringValue?: string; integerValue?: string }> };
    updateTransforms: Array<{ fieldPath: string; setToServerValue: string }>;
    currentDocument: { exists: boolean };
  }>;
  assert.equal(writes.length, 1);
  assert.equal(
    writes[0].update.name,
    'projects/central-calling-b83d0/databases/ai-studio-31e82da9-fc62-4233-b1f0-244d21d54a8d/documents/feedback/fb_test_1'
  );
  assert.equal(writes[0].update.fields.uid.stringValue, 'student_uid_123');
  assert.equal(writes[0].update.fields.category.stringValue, 'Bug Report');
  assert.equal(writes[0].update.fields.message.stringValue, 'Quiz modal scrolled smoothly on mobile.');
  assert.equal(writes[0].updateTransforms[0].fieldPath, 'createdAt');
  assert.equal(writes[0].updateTransforms[0].setToServerValue, 'REQUEST_TIME');
  assert.equal(writes[0].currentDocument.exists, false);
});

test('sanitizeFeedbackId normalizes invalid characters cleanly', () => {
  assert.equal(sanitizeFeedbackId('fb/123:abc'), 'fb_123_abc');
  assert.match(sanitizeFeedbackId(undefined), /^fb_\d+_/);
});
