import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  FAST_MODEL_CHAIN,
  REASONING_MODEL_CHAIN,
  computeJitteredBackoffMs,
} from '../server/geminiConfig.ts';
import { extractDocxTextFromZipBuffer, inflateRawCapped } from '../server/zipSafety.ts';

test('Gemini model chains contain only verified canonical models', () => {
  const allowed = new Set(['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
  for (const model of FAST_MODEL_CHAIN) {
    assert.ok(allowed.has(model), `Unexpected fast model: ${model}`);
  }
  for (const model of REASONING_MODEL_CHAIN) {
    assert.ok(allowed.has(model), `Unexpected reasoning model: ${model}`);
  }
  assert.equal(FAST_MODEL_CHAIN[0], 'gemini-4-hydrogen');
});

test('Jittered backoff scales within bounded jitter window', () => {
  assert.equal(computeJitteredBackoffMs(0, () => 0), 1200);
  assert.equal(computeJitteredBackoffMs(0, () => 1), 1850);
  assert.equal(computeJitteredBackoffMs(1, () => 0.5), 2925);
});

test('inflateRawCapped rejects oversized decompressed payloads (ZIP bomb guard)', async () => {
  // 2 MB of zeroes compresses down to a few KB
  const bigPlain = Buffer.alloc(2 * 1024 * 1024, 0x41);
  const compressed = zlib.deflateRawSync(bigPlain);
  await assert.rejects(
    () => inflateRawCapped(compressed, 64 * 1024),
    /exceeds|maxOutputLength|limit/i
  );
});

test('extractDocxTextFromZipBuffer extracts clean text from valid local-header ZIP', async () => {
  const xml =
    '<?xml version="1.0"?><w:document><w:body><w:p><w:r><w:t>Capital Asset Pricing Model</w:t></w:r></w:p></w:body></w:document>';
  const compressed = zlib.deflateRawSync(Buffer.from(xml, 'utf8'));
  const entryName = Buffer.from('word/document.xml', 'utf8');
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(0, 6);
  header.writeUInt16LE(8, 8); // deflate
  header.writeUInt32LE(compressed.length, 18);
  header.writeUInt32LE(xml.length, 22);
  header.writeUInt16LE(entryName.length, 26);
  header.writeUInt16LE(0, 28);

  const zipBuf = Buffer.concat([header, entryName, compressed]);
  const extracted = await extractDocxTextFromZipBuffer(zipBuf);
  assert.equal(extracted, 'Capital Asset Pricing Model');
});

test('CORS origin validation allows same-host and configured origins while blocking foreign origins', async () => {
  const { getAllowedOrigins, isOriginAllowed } = await import('../server/security.ts');
  const allowed = getAllowedOrigins({
    APP_URL: 'https://klasvault.example.edu/',
  } as NodeJS.ProcessEnv);

  assert.equal(isOriginAllowed(undefined, 'klasvault.example.edu', allowed), true);
  assert.equal(isOriginAllowed('https://klasvault.example.edu', 'other.host', allowed), true);
  assert.equal(isOriginAllowed('https://app.preview.run.app', 'app.preview.run.app', allowed), true);
  assert.equal(isOriginAllowed('https://evil.attacker.example', 'klasvault.example.edu', allowed), false);
});

test('Quiz submission grading verifies signed keys, blocks tampering, and deduplicates retries', async () => {
  const {
    SubmissionStore,
    gradeAndRecordSubmission,
    signQuizAnswerKey,
  } = await import('../server/submissions.ts');

  const secret = 'test_secret_for_klasvault_phase1_verification';
  const store = new SubmissionStore();
  const now = 1_760_000_000_000;
  const token = signQuizAnswerKey(
    {
      uid: 'student_1',
      noteId: 'note_abc',
      courseCode: 'FIN 301',
      correctIndices: [0, 2, 1, 3, 1],
      issuedAtMs: now,
    },
    secret
  );

  // Tampered token fails
  assert.throws(
    () =>
      gradeAndRecordSubmission(
        {
          uid: 'student_1',
          isGuest: false,
          attemptId: 'attempt_bad',
          noteId: 'note_abc',
          quizToken: `${token}tamper`,
          answers: [0, 2, 1, 3, 1],
        },
        { store, secret, nowMs: now + 1000 }
      ),
    /signature/i
  );

  // Wrong user fails
  assert.throws(
    () =>
      gradeAndRecordSubmission(
        {
          uid: 'student_2',
          isGuest: false,
          attemptId: 'attempt_wrong_uid',
          noteId: 'note_abc',
          quizToken: token,
          answers: [0, 2, 1, 3, 1],
        },
        { store, secret, nowMs: now + 1000 }
      ),
    /active user/i
  );

  // First valid submit grades accurately (4/5 -> passed=true)
  const first = gradeAndRecordSubmission(
    {
      uid: 'student_1',
      isGuest: false,
      attemptId: 'attempt_001',
      noteId: 'note_abc',
      courseCode: 'FIN 301',
      quizToken: token,
      answers: [0, 2, 1, 0, 1],
    },
    { store, secret, nowMs: now + 2000 }
  );
  assert.equal(first.score, 4);
  assert.equal(first.total, 5);
  assert.equal(first.passed, true);
  assert.equal(first.verified, true);
  assert.equal(first.deduplicated, false);

  // Duplicate retry returns exact same graded receipt with deduplicated=true
  const retry = gradeAndRecordSubmission(
    {
      uid: 'student_1',
      isGuest: false,
      attemptId: 'attempt_001',
      noteId: 'note_abc',
      courseCode: 'FIN 301',
      quizToken: token,
      answers: [0, 2, 1, 0, 1],
    },
    { store, secret, nowMs: now + 5000 }
  );
  assert.equal(retry.score, 4);
  assert.equal(retry.receiptSignature, first.receiptSignature);
  assert.equal(retry.deduplicated, true);
});

test('API auth middleware rejects missing credentials with 401 and accepts explicit guest header', async () => {
  const { verifyApiAuthMiddleware } = await import('../server/authMiddleware.ts');

  const createMockRes = () => {
    const out: { statusCode: number; body: unknown } = { statusCode: 200, body: null };
    const res = {
      status(code: number) {
        out.statusCode = code;
        return this;
      },
      json(payload: unknown) {
        out.body = payload;
        return this;
      },
    };
    return { res, out };
  };

  let nextCalled = false;
  const mock1 = createMockRes();
  await verifyApiAuthMiddleware(
    { headers: {} } as never,
    mock1.res as never,
    () => {
      nextCalled = true;
    }
  );
  assert.equal(nextCalled, false);
  assert.equal(mock1.out.statusCode, 401);

  const guestReq = { headers: { 'x-klasvault-guest': '1' } } as {
    headers: Record<string, string>;
    authUser?: { uid: string; isGuest: boolean };
  };
  const mock2 = createMockRes();
  let guestNext = false;
  await verifyApiAuthMiddleware(guestReq as never, mock2.res as never, () => {
    guestNext = true;
  });
  assert.equal(guestNext, true);
  assert.equal(guestReq.authUser?.uid, 'guest');
  assert.equal(guestReq.authUser?.isGuest, true);
});

test('verifyFirebaseIdToken validates RS256 signature, audience, issuer, and expiry without CJS/ESM deps', async () => {
  const crypto = await import('node:crypto');
  const { verifyFirebaseIdToken } = await import('../server/authMiddleware.ts');

  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const signJwt = (header: Record<string, unknown>, payload: Record<string, unknown>) => {
    const h = Buffer.from(JSON.stringify(header)).toString('base64url');
    const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(`${h}.${p}`);
    signer.end();
    const sig = signer.sign(privateKey).toString('base64url');
    return `${h}.${p}.${sig}`;
  };

  const now = 1_760_000_000;
  const projectId = 'central-calling-b83d0';
  const getCerts = async () => ({ kid_1: publicKey });

  const validToken = signJwt(
    { alg: 'RS256', kid: 'kid_1', typ: 'JWT' },
    {
      aud: projectId,
      iss: `https://securetoken.google.com/${projectId}`,
      sub: 'user_123',
      email: 'student@example.edu',
      email_verified: true,
      iat: now - 60,
      auth_time: now - 60,
      exp: now + 3600,
    }
  );

  const verified = await verifyFirebaseIdToken(validToken, projectId, {
    nowSec: now,
    getCerts,
  });
  assert.equal(verified.uid, 'user_123');
  assert.equal(verified.email, 'student@example.edu');
  assert.equal(verified.emailVerified, true);

  await assert.rejects(
    () => verifyFirebaseIdToken(`${validToken}x`, projectId, { nowSec: now, getCerts }),
    /signature/i
  );

  const wrongAud = signJwt(
    { alg: 'RS256', kid: 'kid_1' },
    {
      aud: 'other-project',
      iss: `https://securetoken.google.com/other-project`,
      sub: 'user_123',
      iat: now - 60,
      exp: now + 3600,
    }
  );
  await assert.rejects(
    () => verifyFirebaseIdToken(wrongAud, projectId, { nowSec: now, getCerts }),
    /audience/i
  );

  const expired = signJwt(
    { alg: 'RS256', kid: 'kid_1' },
    {
      aud: projectId,
      iss: `https://securetoken.google.com/${projectId}`,
      sub: 'user_123',
      iat: now - 7200,
      exp: now - 10,
    }
  );
  await assert.rejects(
    () => verifyFirebaseIdToken(expired, projectId, { nowSec: now, getCerts }),
    /expired/i
  );
});

test('Submission outbox enqueues durably, deduplicates attemptId, tracks errors, and clears on sync', async () => {
  const mem = new Map<string, string>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window: unknown }).window = {
    localStorage: {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
      removeItem: (k: string) => {
        mem.delete(k);
      },
    },
  };

  try {
    const {
      enqueuePendingSubmission,
      listPendingSubmissions,
      removePendingSubmission,
      updatePendingSubmissionError,
    } = await import('../src/lib/localStore.ts');

    await enqueuePendingSubmission({
      attemptId: 'quiz_attempt_99',
      ownerId: 'user_alpha',
      noteId: 'note_1',
      courseCode: 'FIN 301',
      quizToken: 'tok.sig',
      answers: [0, 1, 2, 3, 0],
      localScore: 4,
      localTotal: 5,
      createdAtMs: 1_760_000_100_000,
    });

    // Re-enqueueing same attemptId replaces instead of creating duplicates
    await enqueuePendingSubmission({
      attemptId: 'quiz_attempt_99',
      ownerId: 'user_alpha',
      noteId: 'note_1',
      courseCode: 'FIN 301',
      quizToken: 'tok.sig',
      answers: [0, 1, 2, 3, 0],
      localScore: 4,
      localTotal: 5,
      createdAtMs: 1_760_000_100_000,
    });

    let queued = await listPendingSubmissions('user_alpha');
    assert.equal(queued.length, 1);
    assert.equal(queued[0]?.attemptId, 'quiz_attempt_99');

    await updatePendingSubmissionError('user_alpha', 'quiz_attempt_99', 'Offline');
    queued = await listPendingSubmissions('user_alpha');
    assert.equal(queued[0]?.retryCount, 1);
    assert.equal(queued[0]?.lastError, 'Offline');

    await removePendingSubmission('user_alpha', 'quiz_attempt_99');
    queued = await listPendingSubmissions('user_alpha');
    assert.equal(queued.length, 0);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window: unknown }).window = prevWindow;
    }
  }
});


