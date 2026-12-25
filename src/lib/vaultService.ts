import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  increment,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  deleteObject,
  getBlob as getStorageBlob,
  getDownloadURL,
  ref as storageRef,
  uploadBytesResumable,
} from 'firebase/storage';
import {
  firebaseApp,
  getCurrentIdToken,
  handleFirestoreError,
  isFirestoreUnavailableError,
  OperationType,
  requireFirebaseStorage,
  requireFirestoreDb,
} from './firebase';
import {
  getFileBlob,
  listPendingSubmissions,
  removePendingSubmission,
  saveFileBlob,
  updatePendingSubmissionError,
  type PendingSubmissionRecord,
} from './localStore';
import {
  type ChatAttachment,
  type ChatMessage,
  type ChatSession,
  type CourseAssessment,
  type CourseFolder,
  type ExtractResponse,
  type Flashcard,
  type LectureNote,
  type MathSolverResponse,
  type QuantLabResponse,
  type QuizResponse,
  type QuizResultRecord,
  type StudyPackResponse,
  type StudyPlanResponse,
  type StudyTodoItem,
  type SubmissionReceipt,
  type SubmissionRequest,
  VAULT_LIMITS,
  normalizeCourseCode,
  sanitizeId,
  sanitizeTopics,
} from '../types/vault';

const pendingProfileEnsures = new Map<string, Promise<void>>();

export async function ensureUserProfile(user: User): Promise<void> {
  const existing = pendingProfileEnsures.get(user.uid);
  if (existing) return existing;

  const task = runEnsureUserProfile(user).finally(() => {
    if (pendingProfileEnsures.get(user.uid) === task) {
      pendingProfileEnsures.delete(user.uid);
    }
  });
  pendingProfileEnsures.set(user.uid, task);
  return task;
}

async function runEnsureUserProfile(user: User): Promise<void> {
  const path = `users/${user.uid}`;
  const ref = doc(requireFirestoreDb(), 'users', user.uid);
  const rawDisplayName =
    user.displayName?.trim() || user.email?.split('@')[0]?.trim() || 'Student';
  const displayName = rawDisplayName.slice(0, VAULT_LIMITS.DISPLAY_NAME_MAX);
  const rawEmail = (user.email || `${user.uid}@users.local`).trim();
  const email = (rawEmail.length >= 3 ? rawEmail : `${user.uid}@users.local`).slice(
    0,
    VAULT_LIMITS.EMAIL_MAX
  );
  const photoURL = (user.photoURL || '').trim().slice(0, VAULT_LIMITS.PHOTO_URL_MAX);
  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

  if (isOffline) {
    try {
      await getDoc(ref);
    } catch {
      // Offline cache may not be warmed yet; skip network write while offline.
    }
    return;
  }

  let snap = null;
  try {
    snap = await getDocFromServer(ref);
  } catch (readErr) {
    if (!isFirestoreUnavailableError(readErr)) {
      handleFirestoreError(readErr, OperationType.GET, path);
    }
    try {
      snap = await getDoc(ref);
    } catch {
      // Cannot confirm whether the profile already exists; do not overwrite existing counters/createdAt.
      return;
    }
    if (!snap || !snap.exists()) {
      // Server was unreachable and no cached profile exists yet; retry once back online.
      return;
    }
  }

  if (!snap.exists()) {
    const createPayload: Record<string, unknown> = {
      uid: user.uid,
      email,
      displayName,
      lastActiveAt: serverTimestamp(),
      totalUploads: 0,
      quizzesCompleted: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (photoURL) {
      createPayload.photoURL = photoURL;
    }
    try {
      await setDoc(ref, createPayload);
      return;
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  const existingData = snap.data();
  const updatePayload: Record<string, unknown> = {
    email,
    displayName,
    lastActiveAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (photoURL) {
    updatePayload.photoURL = photoURL;
  }
  if (!existingData?.createdAt) {
    updatePayload.createdAt = serverTimestamp();
  }
  try {
    await updateDoc(ref, updatePayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function recordUserActive(uid: string): Promise<void> {
  if (!uid || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
  try {
    const safeUid = sanitizeId(uid);
    await updateDoc(doc(requireFirestoreDb(), 'users', safeUid), {
      lastActiveAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking retention telemetry
  }
}

export async function incrementUserUploadCount(uid: string): Promise<void> {
  if (!uid || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
  try {
    const safeUid = sanitizeId(uid);
    await updateDoc(doc(requireFirestoreDb(), 'users', safeUid), {
      totalUploads: increment(1),
      lastActiveAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking retention telemetry
  }
}

export async function incrementUserQuizCount(uid: string): Promise<void> {
  if (!uid || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
  try {
    const safeUid = sanitizeId(uid);
    await updateDoc(doc(requireFirestoreDb(), 'users', safeUid), {
      quizzesCompleted: increment(1),
      lastActiveAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking retention telemetry
  }
}

export async function createCloudCourse(
  ownerId: string,
  courseId: string,
  code: string,
  name: string,
  color: string
): Promise<void> {
  const safeUid = sanitizeId(ownerId);
  const safeId = sanitizeId(courseId);
  const path = `users/${safeUid}/courses/${safeId}`;
  try {
    await setDoc(doc(requireFirestoreDb(), 'users', safeUid, 'courses', safeId), {
      ownerId: safeUid,
      visibility: 'private',
      code: normalizeCourseCode(code),
      name: (name.trim() || code).slice(0, VAULT_LIMITS.COURSE_NAME_MAX),
      color: color.trim().slice(0, VAULT_LIMITS.COURSE_COLOR_MAX) || '#2563EB',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function createCloudNote(note: LectureNote, ownerId: string): Promise<void> {
  const safeUid = sanitizeId(ownerId);
  const safeId = sanitizeId(note.id);
  const path = `users/${safeUid}/notes/${safeId}`;
  const payload: Record<string, unknown> = {
    ownerId: safeUid,
    visibility: note.visibility || 'private',
    courseCode: normalizeCourseCode(note.courseCode),
    title: (note.title.trim() || note.fileName).slice(0, VAULT_LIMITS.TITLE_MAX),
    fileName: note.fileName.trim().slice(0, VAULT_LIMITS.FILE_NAME_MAX) || 'note.txt',
    mimeType: note.mimeType.trim().slice(0, VAULT_LIMITS.MIME_TYPE_MAX) || 'text/plain',
    fileSize: Math.max(0, Math.round(note.fileSize)),
    contentText: (note.contentText || '').slice(0, VAULT_LIMITS.CONTENT_TEXT_MAX),
    topics: sanitizeTopics(note.topics || []),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (note.personalNotes?.trim()) {
    payload.personalNotes = note.personalNotes.slice(0, VAULT_LIMITS.PERSONAL_NOTES_MAX);
  }
  try {
    await setDoc(doc(requireFirestoreDb(), 'users', safeUid, 'notes', safeId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateCloudNote(
  ownerId: string,
  noteId: string,
  patch: {
    courseCode: string;
    title: string;
    contentText: string;
    personalNotes?: string;
    topics: string[];
  }
): Promise<void> {
  const safeUid = sanitizeId(ownerId);
  const safeId = sanitizeId(noteId);
  const path = `users/${safeUid}/notes/${safeId}`;
  try {
    await updateDoc(doc(requireFirestoreDb(), 'users', safeUid, 'notes', safeId), {
      courseCode: normalizeCourseCode(patch.courseCode),
      title: (patch.title.trim() || 'Lecture Note').slice(0, VAULT_LIMITS.TITLE_MAX),
      contentText: (patch.contentText || '').slice(0, VAULT_LIMITS.CONTENT_TEXT_MAX),
      personalNotes: (patch.personalNotes || '').slice(0, VAULT_LIMITS.PERSONAL_NOTES_MAX),
      topics: sanitizeTopics(patch.topics || []),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function markCloudNoteMastered(
  ownerId: string,
  noteId: string,
  score: number,
  total: number
): Promise<void> {
  const safeUid = sanitizeId(ownerId);
  const safeId = sanitizeId(noteId);
  const path = `users/${safeUid}/notes/${safeId}`;
  try {
    await updateDoc(doc(requireFirestoreDb(), 'users', safeUid, 'notes', safeId), {
      mastered: true,
      masteredAtMs: Date.now(),
      lastQuizScore: Math.max(0, Math.min(20, Math.round(score))),
      lastQuizTotal: Math.max(1, Math.min(20, Math.round(total))),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function saveCloudQuizAttempt(
  ownerId: string,
  attempt: QuizResultRecord
): Promise<boolean> {
  const safeUid = sanitizeId(ownerId);
  const safeAttemptId = sanitizeId(attempt.id);
  const path = `users/${safeUid}/attempts/${safeAttemptId}`;
  const ref = doc(requireFirestoreDb(), 'users', safeUid, 'attempts', safeAttemptId);

  try {
    let existingSnap = null;
    try {
      existingSnap = await getDoc(ref);
    } catch {
      existingSnap = null;
    }
    if (existingSnap?.exists()) {
      return false;
    }

    const total = Math.max(1, Math.min(20, Math.round(attempt.total || 1)));
    const score = Math.max(0, Math.min(total, Math.round(attempt.score || 0)));
    const passed =
      typeof attempt.passed === 'boolean' ? attempt.passed : score / total >= 0.6;
    const answers = Array.isArray(attempt.answers)
      ? attempt.answers.slice(0, 20).map((a) =>
          typeof a === 'number' && Number.isInteger(a) && a >= 0 && a < 4 ? a : -1
        )
      : [];

    await setDoc(ref, {
      ownerId: safeUid,
      noteId: sanitizeId(attempt.noteId, 'note'),
      courseCode: normalizeCourseCode(attempt.courseCode || 'GENERAL'),
      score,
      total,
      passed,
      verified: Boolean(attempt.verified),
      answers,
      receiptSignature: (attempt.receiptSignature || '').slice(0, 200),
      completedAtMs: Math.max(0, Math.round(attempt.completedAtMs || Date.now())),
      createdAt: serverTimestamp(),
    });
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

const FILE_CHUNK_CHAR_SIZE = 400_000;
const MAX_FILE_CHUNKS = 40;

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to encode file bytes.'));
    reader.readAsDataURL(blob);
  });
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binaryStr = atob(base64);
  const len = binaryStr.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryStr.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || 'application/octet-stream' });
}

export function withUploadTimeout<T>(
  promise: Promise<T>,
  timeoutMs = 35_000,
  label = 'Upload request'
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export async function uploadCloudNoteFile(
  ownerId: string,
  note: LectureNote,
  file: Blob,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal
): Promise<'chunks' | 'storage' | 'failed'> {
  const safeUid = sanitizeId(ownerId);
  const safeId = sanitizeId(note.id);
  const safeName = (note.fileName || 'file').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  const objectPath = `users/${safeUid}/uploads/${safeId}/${safeName}`;

  if (signal?.aborted) return 'failed';

  // 1. Upload to Firebase Storage under users/{uid}/uploads/... when Storage bucket is configured
  const storageBucket = firebaseApp?.options.storageBucket?.trim();
  if (storageBucket) {
    try {
      onProgress?.(78);
      const fileRef = storageRef(requireFirebaseStorage(), objectPath);
      const task = uploadBytesResumable(fileRef, file, {
        contentType: note.mimeType || 'application/octet-stream',
      });

      await new Promise<void>((resolve, reject) => {
        let lastBytes = -1;
        let stallTimer: number | null = null;

        const cancelTask = () => {
          try {
            task.cancel();
          } catch {
            // Ignore cancel errors
          }
        };

        const cleanup = () => {
          if (stallTimer !== null) window.clearTimeout(stallTimer);
          window.clearTimeout(maxTimer);
          signal?.removeEventListener('abort', onAbort);
        };

        const onAbort = () => {
          cleanup();
          cancelTask();
          reject(new DOMException('Storage upload aborted', 'AbortError'));
        };

        const maxTimer = window.setTimeout(() => {
          cleanup();
          cancelTask();
          reject(new Error('Firebase Storage upload timed out (35s).'));
        }, 35_000);

        const resetStallTimer = () => {
          if (stallTimer !== null) window.clearTimeout(stallTimer);
          stallTimer = window.setTimeout(() => {
            cleanup();
            cancelTask();
            reject(new Error('Firebase Storage upload stalled.'));
          }, 10_000);
        };

        signal?.addEventListener('abort', onAbort, { once: true });
        resetStallTimer();

        task.on(
          'state_changed',
          (snapshot) => {
            if (snapshot.bytesTransferred > lastBytes) {
              lastBytes = snapshot.bytesTransferred;
              resetStallTimer();
            }
            if (snapshot.totalBytes > 0) {
              const pct = Math.min(
                95,
                75 + Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 20)
              );
              onProgress?.(pct);
            }
          },
          (err) => {
            cleanup();
            reject(err);
          },
          () => {
            cleanup();
            resolve();
          }
        );
      });

      await withUploadTimeout(
        updateDoc(doc(requireFirestoreDb(), 'users', safeUid, 'notes', safeId), {
          storagePath: objectPath.slice(0, 500),
          updatedAt: serverTimestamp(),
        }),
        15_000,
        'Updating note storage path'
      );
      onProgress?.(100);
      return 'storage';
    } catch (error) {
      console.warn('Firebase Storage unavailable/CORS fallback to Firestore text:', error);
    }
  }

  // 2. Compact Firestore binary chunk fallback ONLY for lightweight files (<= 2.5 MB, e.g. compressed photos)
  if (file.size <= 2.5 * 1024 * 1024 && !signal?.aborted) {
    try {
      const base64 = await blobToBase64(file);
      if (base64) {
        const totalChunks = Math.ceil(base64.length / FILE_CHUNK_CHAR_SIZE);
        if (totalChunks <= MAX_FILE_CHUNKS) {
          const indices = Array.from({ length: totalChunks }, (_, idx) => idx);
          await withUploadTimeout(
            Promise.all(
              indices.map((i) => {
                const slice = base64.slice(
                  i * FILE_CHUNK_CHAR_SIZE,
                  (i + 1) * FILE_CHUNK_CHAR_SIZE
                );
                const chunkId = sanitizeId(`chunk_${String(i).padStart(3, '0')}`);
                return setDoc(doc(requireFirestoreDb(), 'users', safeUid, 'notes', safeId, 'chunks', chunkId), {
                  ownerId: safeUid,
                  noteId: safeId,
                  index: i,
                  data: slice,
                  createdAt: serverTimestamp(),
                });
              })
            ),
            20_000,
            'Saving compact file chunks'
          );

          await withUploadTimeout(
            updateDoc(doc(requireFirestoreDb(), 'users', safeUid, 'notes', safeId), {
              fileChunkCount: totalChunks,
              updatedAt: serverTimestamp(),
            }),
            15_000,
            'Updating note chunk count'
          );
          onProgress?.(100);
          return 'chunks';
        }
      }
    } catch (error) {
      console.warn('Firestore chunk fallback skipped; keeping Firestore text storage:', error);
    }
  }

  return 'failed';
}

export async function downloadCloudNoteFile(
  ownerId: string,
  note: LectureNote
): Promise<Blob | null> {
  const safeUid = sanitizeId(ownerId);
  const safeId = sanitizeId(note.id);

  if (note.storagePath) {
    try {
      const activeStorage = requireFirebaseStorage();
      const fileRef = storageRef(activeStorage, note.storagePath);
      return await getStorageBlob(fileRef);
    } catch {
      try {
        const url = await getDownloadURL(storageRef(requireFirebaseStorage(), note.storagePath));
        const res = await fetch(url);
        if (res.ok) return await res.blob();
      } catch {
        // Fall through to chunk lookup if present
      }
    }
  }

  if (note.fileChunkCount && note.fileChunkCount > 0) {
    try {
      const chunksSnap = await getDocs(
        query(
          collection(requireFirestoreDb(), 'users', safeUid, 'notes', safeId, 'chunks'),
          where('ownerId', '==', safeUid)
        )
      );
      if (!chunksSnap.empty) {
        const ordered = chunksSnap.docs
          .map((d) => d.data() as { index?: number; data?: string })
          .filter((c) => typeof c.data === 'string')
          .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
        const joined = ordered.map((c) => c.data || '').join('');
        if (joined) {
          return base64ToBlob(joined, note.mimeType);
        }
      }
    } catch (error) {
      console.warn('Cloud chunk download warning:', error);
    }
  }

  return null;
}

export async function resolveNoteBlob(
  storageUserId: string,
  isCloudConnected: boolean,
  note: LectureNote
): Promise<Blob | null> {
  // 1. Always check IndexedDB offline file store first (instant offline & online)
  const local = await getFileBlob(storageUserId, note.id);
  if (local?.blob) return local.blob;

  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (!isCloudConnected || isOffline) return null;

  // 2. Fallback to network fetch from Firebase Storage / Firestore chunks and cache locally
  const cloudBlob = await downloadCloudNoteFile(storageUserId, note);
  if (cloudBlob) {
    await saveFileBlob(storageUserId, note.id, cloudBlob, note.contentText, {
      fileName: note.fileName,
      mimeType: note.mimeType,
    });
    return cloudBlob;
  }

  return null;
}

export async function deleteCloudNote(ownerId: string, note: LectureNote): Promise<void> {
  const safeUid = sanitizeId(ownerId);
  const safeId = sanitizeId(note.id);
  const path = `users/${safeUid}/notes/${safeId}`;
  try {
    if (note.storagePath) {
      try {
        await deleteObject(storageRef(requireFirebaseStorage(), note.storagePath));
      } catch {
        // Ignore missing storage object
      }
    }

    if (note.fileChunkCount && note.fileChunkCount > 0) {
      try {
        const chunksSnap = await getDocs(
          query(
            collection(requireFirestoreDb(), 'users', safeUid, 'notes', safeId, 'chunks'),
            where('ownerId', '==', safeUid)
          )
        );
        await Promise.all(chunksSnap.docs.map((d) => deleteDoc(d.ref)));
      } catch {
        // Ignore chunk cleanup failure
      }
    }

    await deleteDoc(doc(requireFirestoreDb(), 'users', safeUid, 'notes', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveCloudChatSession(
  ownerId: string,
  session: ChatSession
): Promise<void> {
  const safeUid = sanitizeId(ownerId);
  const safeId = sanitizeId(session.id);
  const path = `users/${safeUid}/chats/${safeId}`;
  const ref = doc(requireFirestoreDb(), 'users', safeUid, 'chats', safeId);

  const encoder = new TextEncoder();
  const candidateMessages = session.messages
    .slice(-VAULT_LIMITS.CHAT_MESSAGES_MAX)
    .map((m) => ({
      id: sanitizeId(m.id, `m_${Date.now()}`),
      role: m.role === 'assistant' ? 'assistant' : 'user',
      text: (m.text || '').slice(0, 30000),
      createdAtMs: Math.round(m.createdAtMs || Date.now()),
    }));

  // Keep total serialized chat message payload comfortably under Firestore's 1 MiB document limit
  const MAX_CHAT_PAYLOAD_BYTES = 680_000;
  const sanitizedMessages: typeof candidateMessages = [];
  let runningBytes = 0;
  for (let i = candidateMessages.length - 1; i >= 0; i--) {
    const msg = candidateMessages[i];
    const msgBytes = encoder.encode(msg.text).length + 96;
    if (sanitizedMessages.length > 0 && runningBytes + msgBytes > MAX_CHAT_PAYLOAD_BYTES) {
      break;
    }
    runningBytes += msgBytes;
    sanitizedMessages.unshift(msg);
  }

  const sanitizedAttachmentIds = session.attachmentNoteIds
    .slice(0, 30)
    .map((id) => sanitizeId(id));

  const title = (session.title.trim() || 'Study Chat').slice(0, VAULT_LIMITS.TITLE_MAX);

  let snap = null;
  try {
    snap = await getDoc(ref);
  } catch (readErr) {
    if (!isFirestoreUnavailableError(readErr)) {
      handleFirestoreError(readErr, OperationType.GET, path);
    }
    snap = null;
  }

  if (!snap) {
    return;
  }

  if (!snap.exists()) {
    try {
      await setDoc(ref, {
        ownerId: safeUid,
        visibility: session.visibility || 'private',
        title,
        examCramMode: Boolean(session.examCramMode),
        attachmentNoteIds: sanitizedAttachmentIds,
        messages: sanitizedMessages,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  } else {
    try {
      await updateDoc(ref, {
        title,
        examCramMode: Boolean(session.examCramMode),
        attachmentNoteIds: sanitizedAttachmentIds,
        messages: sanitizedMessages,
        visibility: session.visibility || 'private',
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }
}

export async function deleteCloudChatSession(ownerId: string, chatId: string): Promise<void> {
  const safeUid = sanitizeId(ownerId);
  const safeId = sanitizeId(chatId);
  const path = `users/${safeUid}/chats/${safeId}`;
  try {
    await deleteDoc(doc(requireFirestoreDb(), 'users', safeUid, 'chats', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function createCloudTodo(ownerId: string, todo: StudyTodoItem): Promise<void> {
  const safeUid = sanitizeId(ownerId);
  const safeId = sanitizeId(todo.id);
  const path = `users/${safeUid}/todos/${safeId}`;
  const payload: Record<string, unknown> = {
    ownerId: safeUid,
    visibility: todo.visibility || 'private',
    title: (todo.title.trim() || 'Study task').slice(0, VAULT_LIMITS.TITLE_MAX),
    scheduledDate: /^\d{4}-\d{2}-\d{2}$/.test(todo.scheduledDate)
      ? todo.scheduledDate
      : new Date().toISOString().slice(0, 10),
    timeSlot: todo.timeSlot || 'anytime',
    durationMinutes: Math.max(5, Math.min(480, Math.round(todo.durationMinutes || 30))),
    priority: todo.priority || 'medium',
    completed: Boolean(todo.completed),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (todo.notes?.trim()) payload.notes = todo.notes.trim().slice(0, VAULT_LIMITS.TODO_NOTES_MAX);
  if (todo.courseCode?.trim()) payload.courseCode = normalizeCourseCode(todo.courseCode);
  if (todo.noteId?.trim()) payload.noteId = sanitizeId(todo.noteId);
  if (todo.noteTitle?.trim()) payload.noteTitle = todo.noteTitle.trim().slice(0, VAULT_LIMITS.TITLE_MAX);
  if (todo.startTime?.trim()) payload.startTime = todo.startTime.trim().slice(0, 16);
  if (typeof todo.completedAtMs === 'number') {
    payload.completedAtMs = Math.max(0, Math.round(todo.completedAtMs));
  }

  try {
    await setDoc(doc(requireFirestoreDb(), 'users', safeUid, 'todos', safeId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function toggleCloudTodo(
  ownerId: string,
  todoId: string,
  completed: boolean
): Promise<void> {
  const safeUid = sanitizeId(ownerId);
  const safeId = sanitizeId(todoId);
  const path = `users/${safeUid}/todos/${safeId}`;
  try {
    await updateDoc(doc(requireFirestoreDb(), 'users', safeUid, 'todos', safeId), {
      completed,
      completedAtMs: completed ? Date.now() : 0,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteCloudTodo(ownerId: string, todoId: string): Promise<void> {
  const safeUid = sanitizeId(ownerId);
  const safeId = sanitizeId(todoId);
  const path = `users/${safeUid}/todos/${safeId}`;
  try {
    await deleteDoc(doc(requireFirestoreDb(), 'users', safeUid, 'todos', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function createCloudFlashcard(ownerId: string, card: Flashcard): Promise<void> {
  const safeUid = sanitizeId(ownerId);
  const safeId = sanitizeId(card.id);
  const path = `users/${safeUid}/flashcards/${safeId}`;
  const payload: Record<string, unknown> = {
    ownerId: safeUid,
    courseCode: normalizeCourseCode(card.courseCode),
    front: card.front.trim().slice(0, VAULT_LIMITS.FLASHCARD_FRONT_MAX) || 'Question',
    back: card.back.trim().slice(0, VAULT_LIMITS.FLASHCARD_BACK_MAX) || 'Answer',
    intervalDays: Math.max(0, Math.min(3650, Math.round(card.intervalDays || 0))),
    repetitions: Math.max(0, Math.min(1000, Math.round(card.repetitions || 0))),
    easeFactor: Math.max(1.3, Math.min(5.0, Number(card.easeFactor || 2.5))),
    nextReviewAtMs: Math.max(0, Math.round(card.nextReviewAtMs || Date.now())),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (card.noteId?.trim()) payload.noteId = sanitizeId(card.noteId);
  if (card.noteTitle?.trim()) payload.noteTitle = card.noteTitle.trim().slice(0, VAULT_LIMITS.TITLE_MAX);
  if (typeof card.lastReviewedAtMs === 'number' && card.lastReviewedAtMs >= 0) {
    payload.lastReviewedAtMs = Math.round(card.lastReviewedAtMs);
  }

  try {
    await setDoc(doc(requireFirestoreDb(), 'users', safeUid, 'flashcards', safeId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function reviewCloudFlashcard(
  ownerId: string,
  cardId: string,
  patch: {
    intervalDays: number;
    repetitions: number;
    easeFactor: number;
    nextReviewAtMs: number;
    lastReviewedAtMs: number;
  }
): Promise<void> {
  const safeUid = sanitizeId(ownerId);
  const safeId = sanitizeId(cardId);
  const path = `users/${safeUid}/flashcards/${safeId}`;
  try {
    await updateDoc(doc(requireFirestoreDb(), 'users', safeUid, 'flashcards', safeId), {
      intervalDays: Math.max(0, Math.min(3650, Math.round(patch.intervalDays))),
      repetitions: Math.max(0, Math.min(1000, Math.round(patch.repetitions))),
      easeFactor: Math.max(1.3, Math.min(5.0, Number(patch.easeFactor))),
      nextReviewAtMs: Math.max(0, Math.round(patch.nextReviewAtMs)),
      lastReviewedAtMs: Math.max(0, Math.round(patch.lastReviewedAtMs)),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteCloudFlashcard(ownerId: string, cardId: string): Promise<void> {
  const safeUid = sanitizeId(ownerId);
  const safeId = sanitizeId(cardId);
  const path = `users/${safeUid}/flashcards/${safeId}`;
  try {
    await deleteDoc(doc(requireFirestoreDb(), 'users', safeUid, 'flashcards', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function createCloudAssessment(
  ownerId: string,
  assessment: CourseAssessment
): Promise<void> {
  const safeUid = sanitizeId(ownerId);
  const safeId = sanitizeId(assessment.id);
  const path = `users/${safeUid}/assessments/${safeId}`;
  const payload: Record<string, unknown> = {
    ownerId: safeUid,
    courseCode: normalizeCourseCode(assessment.courseCode),
    title: assessment.title.trim().slice(0, VAULT_LIMITS.ASSESSMENT_TITLE_MAX) || 'Assessment',
    category: assessment.category,
    weightPercent: Math.max(0.5, Math.min(100, Number(assessment.weightPercent || 10))),
    completed: Boolean(assessment.completed),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (typeof assessment.scorePercent === 'number' && Number.isFinite(assessment.scorePercent)) {
    payload.scorePercent = Math.max(0, Math.min(100, Number(assessment.scorePercent)));
  }
  if (assessment.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(assessment.dueDate)) {
    payload.dueDate = assessment.dueDate;
  }

  try {
    await setDoc(doc(requireFirestoreDb(), 'users', safeUid, 'assessments', safeId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateCloudAssessment(
  ownerId: string,
  assessment: CourseAssessment
): Promise<void> {
  const safeUid = sanitizeId(ownerId);
  const safeId = sanitizeId(assessment.id);
  const path = `users/${safeUid}/assessments/${safeId}`;
  const payload: Record<string, unknown> = {
    courseCode: normalizeCourseCode(assessment.courseCode),
    title: assessment.title.trim().slice(0, VAULT_LIMITS.ASSESSMENT_TITLE_MAX) || 'Assessment',
    category: assessment.category,
    weightPercent: Math.max(0.5, Math.min(100, Number(assessment.weightPercent || 10))),
    completed: Boolean(assessment.completed),
    scorePercent:
      typeof assessment.scorePercent === 'number' && Number.isFinite(assessment.scorePercent)
        ? Math.max(0, Math.min(100, Number(assessment.scorePercent)))
        : deleteField(),
    dueDate:
      assessment.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(assessment.dueDate)
        ? assessment.dueDate
        : deleteField(),
    updatedAt: serverTimestamp(),
  };
  try {
    await updateDoc(doc(requireFirestoreDb(), 'users', safeUid, 'assessments', safeId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteCloudAssessment(ownerId: string, assessmentId: string): Promise<void> {
  const safeUid = sanitizeId(ownerId);
  const safeId = sanitizeId(assessmentId);
  const path = `users/${safeUid}/assessments/${safeId}`;
  try {
    await deleteDoc(doc(requireFirestoreDb(), 'users', safeUid, 'assessments', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

const API_TIMEOUT_MS = 55_000;

async function buildApiHeaders(
  extraHeaders: Record<string, string> = {}
): Promise<Record<string, string>> {
  const headers: Record<string, string> = { ...extraHeaders };
  const token = await getCurrentIdToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  } else {
    headers['X-KlasVault-Guest'] = '1';
  }
  return headers;
}

async function fetchJsonPost<T>(
  url: string,
  payload: unknown,
  fallbackError: string,
  externalSignal?: AbortSignal
): Promise<T> {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), API_TIMEOUT_MS);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  try {
    const headers = await buildApiHeaders({ 'Content-Type': 'application/json' });
    const response = await fetch(url, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify(payload),
    });

    const rawText = await response.text();
    let data: (T & { error?: string }) | null = null;
    if (rawText) {
      try {
        data = JSON.parse(rawText) as T & { error?: string };
      } catch {
        data = null;
      }
    }

    if (!response.ok) {
      if (response.status === 413) {
        throw new Error(
          data?.error || 'The attached file or request is too large. Try a smaller file.'
        );
      }
      throw new Error(data?.error || `${fallbackError} (${response.status}).`);
    }

    if (!data) {
      throw new Error(`${fallbackError}: server returned an unexpected non-JSON response.`);
    }

    return data;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error('Request timed out after 55 seconds. Please check your connection and try again.');
    }
    throw error;
  } finally {
    window.clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function extractNoteViaApi(
  payload: {
    fileName: string;
    mimeType: string;
    title?: string;
    contentText?: string;
    base64Data?: string;
  },
  signal?: AbortSignal
): Promise<ExtractResponse> {
  return fetchJsonPost<ExtractResponse>(
    '/api/extract',
    payload,
    'Failed to process note',
    signal
  );
}

export async function generateStudyPackViaApi(
  payload: {
    noteId?: string;
    courseCode?: string;
    fileName: string;
    mimeType: string;
    title?: string;
    contentText?: string;
    base64Data?: string;
  },
  signal?: AbortSignal
): Promise<StudyPackResponse> {
  return fetchJsonPost<StudyPackResponse>(
    '/api/study-pack',
    payload,
    'Failed to generate study breakdown and quiz',
    signal
  );
}

export async function generateQuizViaApi(payload: {
  noteId?: string;
  title: string;
  courseCode: string;
  fileName: string;
  mimeType: string;
  contentText?: string;
  base64Data?: string;
}): Promise<QuizResponse> {
  return fetchJsonPost<QuizResponse>('/api/quiz', payload, 'Failed to generate quiz');
}

export async function submitQuizAttemptViaApi(
  payload: SubmissionRequest
): Promise<SubmissionReceipt> {
  return fetchJsonPost<SubmissionReceipt>(
    '/api/submissions',
    payload,
    'Failed to submit quiz answers'
  );
}

function isNonRetryableTokenRejection(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
  return (
    msg.includes('quiz token') ||
    msg.includes('quiz session expired') ||
    msg.includes('signature verification failed') ||
    msg.includes('invalid attemptid')
  );
}

export async function syncQuizAttemptSubmission(
  ownerId: string,
  isCloudConnected: boolean,
  pending: PendingSubmissionRecord
): Promise<QuizResultRecord> {
  let finalScore = pending.localScore;
  let finalTotal = pending.localTotal;
  let passed = finalTotal > 0 && finalScore / finalTotal >= 0.6;
  let verified = false;
  let receiptSignature: string | undefined;

  if (pending.quizToken) {
    try {
      const receipt = await submitQuizAttemptViaApi({
        attemptId: pending.attemptId,
        noteId: pending.noteId,
        courseCode: pending.courseCode,
        quizToken: pending.quizToken,
        answers: pending.answers,
      });
      finalScore = receipt.score;
      finalTotal = receipt.total;
      passed = receipt.passed;
      verified = receipt.verified;
      receiptSignature = receipt.receiptSignature;
    } catch (err) {
      if (!isNonRetryableTokenRejection(err)) {
        throw err;
      }
      // Server restarted with a new ephemeral signing key or 6h token expired while offline:
      // keep the student's saved local score and continue persisting to their vault.
    }
  }

  const record: QuizResultRecord = {
    id: pending.attemptId,
    ownerId,
    noteId: pending.noteId,
    courseCode: pending.courseCode,
    score: finalScore,
    total: finalTotal,
    completedAtMs: pending.createdAtMs,
    answers: pending.answers,
    passed,
    verified,
    receiptSignature,
    syncStatus: 'synced',
  };

  if (isCloudConnected) {
    const createdAttempt = await saveCloudQuizAttempt(ownerId, record);
    if (createdAttempt) {
      await incrementUserQuizCount(ownerId);
    }
    if (passed) {
      await markCloudNoteMastered(ownerId, pending.noteId, finalScore, finalTotal).catch(() => {
        // Non-fatal if the source note was deleted before the offline quiz flushed
      });
    }
  }

  await removePendingSubmission(ownerId, pending.attemptId);
  return record;
}

export async function flushPendingSubmissions(
  ownerId: string,
  isCloudConnected: boolean,
  onSynced?: (record: QuizResultRecord) => void
): Promise<{ syncedCount: number; pendingCount: number }> {
  const queue = await listPendingSubmissions(ownerId);
  let syncedCount = 0;
  let remaining = 0;

  for (const item of queue) {
    try {
      const synced = await syncQuizAttemptSubmission(ownerId, isCloudConnected, item);
      syncedCount++;
      onSynced?.(synced);
    } catch (err) {
      remaining++;
      const msg = err instanceof Error ? err.message : 'Network error';
      await updatePendingSubmissionError(ownerId, item.attemptId, msg);
    }
  }

  return { syncedCount, pendingCount: remaining };
}

export async function generateQuantLabViaApi(payload: {
  title: string;
  courseCode: string;
  fileName: string;
  mimeType: string;
  contentText?: string;
  base64Data?: string;
  focusFormula?: string;
  previousPrompt?: string;
}): Promise<QuantLabResponse> {
  return fetchJsonPost<QuantLabResponse>(
    '/api/quant-lab',
    payload,
    'Failed to generate Quant Lab problem'
  );
}

export async function solveMathViaApi(
  payload: {
    expressionText?: string;
    imageBase64?: string;
    mimeType?: string;
  },
  signal?: AbortSignal
): Promise<MathSolverResponse> {
  return fetchJsonPost<MathSolverResponse>(
    '/api/solve-math',
    payload,
    'Failed to solve math problem',
    signal
  );
}

export async function generateStudyPlanViaApi(payload: {
  examDate: string;
  todayDate: string;
  courseCode?: string;
  hoursPerDay?: number;
  notes: Array<{
    id: string;
    title: string;
    courseCode: string;
    mastered?: boolean;
    topics?: string[];
  }>;
}): Promise<StudyPlanResponse> {
  return fetchJsonPost<StudyPlanResponse>(
    '/api/study-plan',
    payload,
    'Failed to build study plan'
  );
}

export interface ChatSessionCache {
  sessionId: string;
  cachedSignatures: Map<string, string>;
}

function getAttachmentSignature(a: ChatAttachment): string {
  return `${a.id}:${a.fileName}:${a.fileSize}:${a.contentText?.length || 0}:${a.base64Data?.length || 0}`;
}

export async function streamStudyChat(
  messages: ChatMessage[],
  attachments: ChatAttachment[],
  onDelta: (chunk: string) => void,
  signal?: AbortSignal,
  onStatus?: (status: string) => void,
  examCramMode?: boolean,
  sessionCache?: ChatSessionCache,
  strictNoteMode?: boolean
): Promise<void> {
  const sigById = new Map<string, string>();
  for (const att of attachments) {
    sigById.set(att.id, getAttachmentSignature(att));
  }

  const watchdogController = new AbortController();
  let timedOut = false;
  const resetWatchdog = () => {
    window.clearTimeout(watchdogTimer);
    watchdogTimer = window.setTimeout(() => {
      timedOut = true;
      watchdogController.abort();
    }, API_TIMEOUT_MS);
  };
  let watchdogTimer = window.setTimeout(() => {
    timedOut = true;
    watchdogController.abort();
  }, API_TIMEOUT_MS);

  const onExternalAbort = () => watchdogController.abort();
  if (signal) {
    if (signal.aborted) {
      window.clearTimeout(watchdogTimer);
      throw new DOMException('Operation aborted', 'AbortError');
    }
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const executeChatRequest = async (allowCached: boolean): Promise<globalThis.Response> => {
      const headers = await buildApiHeaders({ 'Content-Type': 'application/json' });
      return fetch('/api/chat', {
        method: 'POST',
        headers,
        signal: watchdogController.signal,
        body: JSON.stringify({
          sessionId: sessionCache?.sessionId,
          examCramMode: Boolean(examCramMode),
          strictNoteMode: Boolean(strictNoteMode),
          messages: messages.map((m) => ({ role: m.role, text: m.text })),
          attachments: attachments.map((a) => {
            const sig = sigById.get(a.id) || getAttachmentSignature(a);
            const isCachedHit =
              allowCached &&
              Boolean(sessionCache) &&
              sessionCache?.cachedSignatures.get(a.id) === sig;

            if (isCachedHit) {
              return {
                id: a.id,
                title: a.title,
                courseCode: a.courseCode,
                fileName: a.fileName,
                mimeType: a.mimeType,
                cached: true,
                signature: sig,
              };
            }

            const useInlinePayload = Boolean(a.base64Data && a.base64Data.trim());
            return {
              id: a.id,
              title: a.title,
              courseCode: a.courseCode,
              fileName: a.fileName,
              mimeType: a.mimeType,
              signature: sig,
              contentText: useInlinePayload ? undefined : a.contentText,
              base64Data: useInlinePayload ? a.base64Data : undefined,
            };
          }),
        }),
      });
    };

    let response = await executeChatRequest(true);

    if (response.status === 409 && sessionCache) {
      try {
        const errData = (await response.json()) as { code?: string; missingIds?: string[] };
        if (errData.code === 'CONTEXT_CACHE_MISS') {
          if (Array.isArray(errData.missingIds) && errData.missingIds.length > 0) {
            for (const missingId of errData.missingIds) {
              sessionCache.cachedSignatures.delete(missingId);
            }
          } else {
            sessionCache.cachedSignatures.clear();
          }
          resetWatchdog();
          response = await executeChatRequest(false);
        }
      } catch {
        sessionCache.cachedSignatures.clear();
        resetWatchdog();
        response = await executeChatRequest(false);
      }
    }

    if (!response.ok) {
      let message =
        response.status === 413
          ? 'Attached files are too large for one chat message. Try removing one or more large files.'
          : `Chat request failed (${response.status}).`;
      try {
        const rawText = await response.text();
        const errData = JSON.parse(rawText) as { error?: string };
        if (errData.error) message = errData.error;
      } catch {
        // Keep friendly status fallback
      }
      throw new Error(message);
    }

    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error('Streaming response body is unavailable.');
    }

    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      resetWatchdog();
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const jsonStr = trimmed.slice(5).trim();
        if (!jsonStr) continue;
        try {
          const parsed = JSON.parse(jsonStr) as {
            text?: string;
            status?: string;
            cachedAttachmentIds?: string[];
            done?: boolean;
            error?: string;
          };
          if (parsed.error) {
            throw new Error(parsed.error);
          }
          if (Array.isArray(parsed.cachedAttachmentIds) && sessionCache) {
            for (const id of parsed.cachedAttachmentIds) {
              const sig = sigById.get(id);
              if (sig) {
                sessionCache.cachedSignatures.set(id, sig);
              }
            }
          }
          if (parsed.status) {
            onStatus?.(parsed.status);
          }
          if (parsed.text) {
            onDelta(parsed.text);
          }
        } catch (err) {
          if (err instanceof Error && err.message !== 'Unexpected end of JSON input') {
            throw err;
          }
        }
      }
    }
  } catch (err) {
    if (timedOut && err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Response timed out after 55 seconds. Please check your connection and try again.');
    }
    throw err;
  } finally {
    window.clearTimeout(watchdogTimer);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

export type FeedbackCategory = 'Bug Report' | 'Feature Request' | 'Study Content' | 'General';

export interface SubmitFeedbackInput {
  uid: string;
  email?: string | null;
  category: FeedbackCategory;
  message: string;
  courseDepartment?: string;
  userAgent: string;
  currentRoute: string;
}

export async function submitCloudFeedback(input: SubmitFeedbackInput): Promise<string> {
  const safeUid = sanitizeId(input.uid);
  const cleanMessage = input.message.trim().slice(0, 1000);
  if (!cleanMessage) {
    throw new Error('Please enter a feedback message before submitting.');
  }

  const feedbackId = sanitizeId(
    `fb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  );
  const path = `feedback/${feedbackId}`;
  const docPayload: Record<string, unknown> = {
    uid: safeUid,
    category: input.category,
    message: cleanMessage,
    userAgent: (input.userAgent || 'unknown').slice(0, 500),
    currentRoute: (input.currentRoute || '/').slice(0, 200),
    clientTimestampMs: Date.now(),
    createdAt: serverTimestamp(),
  };

  const cleanEmail = input.email?.trim();
  if (cleanEmail) {
    docPayload.email = cleanEmail.slice(0, 320);
  }

  const cleanCourseDept = input.courseDepartment?.trim();
  if (cleanCourseDept) {
    docPayload.courseDepartment = cleanCourseDept.slice(0, 120);
  }

  try {
    await withUploadTimeout(
      setDoc(doc(requireFirestoreDb(), 'feedback', feedbackId), docPayload),
      15_000,
      'Submitting feedback'
    );
    return feedbackId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export interface SubmitFeedbackApiResponse {
  ok: boolean;
  id: string;
  savedToFirestore: boolean;
}

export async function submitFeedbackViaApi(payload: {
  category: FeedbackCategory;
  message: string;
  courseDepartment?: string;
  email?: string | null;
  userAgent?: string;
  currentRoute?: string;
  feedbackId?: string;
  clientTimestampMs?: number;
}): Promise<SubmitFeedbackApiResponse> {
  return fetchJsonPost<SubmitFeedbackApiResponse>(
    '/api/feedback',
    payload,
    'Failed to save feedback'
  );
}

export interface FeedbackInboxItem {
  id: string;
  uid: string;
  email?: string;
  category: FeedbackCategory;
  message: string;
  courseDepartment?: string;
  currentRoute?: string;
  userAgent?: string;
  clientTimestampMs?: number;
}

export async function listAdminFeedback(): Promise<FeedbackInboxItem[]> {
  try {
    const snap = await getDocs(
      query(
        collection(requireFirestoreDb(), 'feedback'),
        orderBy('createdAt', 'desc'),
        limit(50)
      )
    );
    return snap.docs.map((d) => {
      const data = d.data() as Record<string, unknown>;
      return {
        id: d.id,
        uid: String(data.uid || ''),
        email: typeof data.email === 'string' ? data.email : undefined,
        category: (typeof data.category === 'string'
          ? data.category
          : 'General') as FeedbackCategory,
        message: String(data.message || ''),
        courseDepartment:
          typeof data.courseDepartment === 'string' ? data.courseDepartment : undefined,
        currentRoute:
          typeof data.currentRoute === 'string' ? data.currentRoute : undefined,
        userAgent: typeof data.userAgent === 'string' ? data.userAgent : undefined,
        clientTimestampMs:
          typeof data.clientTimestampMs === 'number' ? data.clientTimestampMs : undefined,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'feedback');
  }
}

export async function deleteAdminFeedback(feedbackId: string): Promise<void> {
  const safeId = sanitizeId(feedbackId);
  try {
    await deleteDoc(doc(requireFirestoreDb(), 'feedback', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `feedback/${safeId}`);
  }
}

export interface AdminUserSummary {
  uid: string;
  displayName: string;
  email?: string;
  totalUploads: number;
  quizzesCompleted: number;
  lastActiveAtMs?: number;
  createdAtMs?: number;
}

function extractTimestampMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (
    value &&
    typeof value === 'object' &&
    'toMillis' in value &&
    typeof (value as { toMillis?: unknown }).toMillis === 'function'
  ) {
    const ms = (value as { toMillis: () => number }).toMillis();
    return Number.isFinite(ms) ? ms : undefined;
  }
  if (
    value &&
    typeof value === 'object' &&
    'seconds' in value &&
    typeof (value as { seconds?: unknown }).seconds === 'number'
  ) {
    return (value as { seconds: number }).seconds * 1000;
  }
  return undefined;
}

export async function listAdminUsers(): Promise<AdminUserSummary[]> {
  try {
    const snap = await getDocs(
      query(collection(requireFirestoreDb(), 'users'), limit(200))
    );
    const items = snap.docs.map((d) => {
      const data = d.data() as Record<string, unknown>;
      const lastActiveAtMs =
        extractTimestampMs(data.lastActiveAt) ?? extractTimestampMs(data.updatedAt);
      const createdAtMs = extractTimestampMs(data.createdAt);
      return {
        uid: String(data.uid || d.id),
        displayName:
          typeof data.displayName === 'string' && data.displayName.trim()
            ? data.displayName.trim()
            : 'Student',
        email: typeof data.email === 'string' && data.email.trim() ? data.email.trim() : undefined,
        totalUploads:
          typeof data.totalUploads === 'number' && Number.isFinite(data.totalUploads)
            ? data.totalUploads
            : 0,
        quizzesCompleted:
          typeof data.quizzesCompleted === 'number' && Number.isFinite(data.quizzesCompleted)
            ? data.quizzesCompleted
            : 0,
        lastActiveAtMs,
        createdAtMs,
      };
    });

    items.sort((a, b) => {
      const aTime = a.lastActiveAtMs ?? a.createdAtMs ?? 0;
      const bTime = b.lastActiveAtMs ?? b.createdAtMs ?? 0;
      return bTime - aTime;
    });

    return items;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'users');
  }
}

export type { CourseFolder };

