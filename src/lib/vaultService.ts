import type { User } from 'firebase/auth';
import {
  deleteDoc,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  type ChatAttachment,
  type ChatMessage,
  type ChatSession,
  type CourseFolder,
  type ExtractResponse,
  type LectureNote,
  type QuantLabResponse,
  type QuizResponse,
  VAULT_LIMITS,
  normalizeCourseCode,
  sanitizeId,
  sanitizeTopics,
} from '../types/vault';

export async function ensureUserProfile(user: User): Promise<void> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  const displayName = (user.displayName || user.email?.split('@')[0] || 'Student').slice(
    0,
    VAULT_LIMITS.DISPLAY_NAME_MAX
  );
  const email = (user.email || '').slice(0, VAULT_LIMITS.EMAIL_MAX);
  const photoURL = (user.photoURL || '').slice(0, VAULT_LIMITS.PHOTO_URL_MAX);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        email,
        displayName,
        photoURL,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const existing = snap.data();
      if (
        existing.email !== email ||
        existing.displayName !== displayName ||
        (existing.photoURL || '') !== photoURL
      ) {
        await updateDoc(ref, {
          email,
          displayName,
          photoURL,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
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
    await setDoc(doc(db, 'users', safeUid, 'courses', safeId), {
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
  try {
    await setDoc(doc(db, 'users', safeUid, 'notes', safeId), {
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
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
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
    await updateDoc(doc(db, 'users', safeUid, 'notes', safeId), {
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

export async function deleteCloudNote(ownerId: string, noteId: string): Promise<void> {
  const safeUid = sanitizeId(ownerId);
  const safeId = sanitizeId(noteId);
  const path = `users/${safeUid}/notes/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', safeUid, 'notes', safeId));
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
  const ref = doc(db, 'users', safeUid, 'chats', safeId);

  const sanitizedMessages = session.messages
    .slice(-VAULT_LIMITS.CHAT_MESSAGES_MAX)
    .map((m) => ({
      id: sanitizeId(m.id, `m_${Date.now()}`),
      role: m.role === 'assistant' ? 'assistant' : 'user',
      text: (m.text || '').slice(0, 30000),
      createdAtMs: Math.round(m.createdAtMs || Date.now()),
    }));

  const sanitizedAttachmentIds = session.attachmentNoteIds
    .slice(0, 30)
    .map((id) => sanitizeId(id));

  const title = (session.title.trim() || 'Study Chat').slice(0, VAULT_LIMITS.TITLE_MAX);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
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
    } else {
      await updateDoc(ref, {
        title,
        examCramMode: Boolean(session.examCramMode),
        attachmentNoteIds: sanitizedAttachmentIds,
        messages: sanitizedMessages,
        visibility: session.visibility || 'private',
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteCloudChatSession(ownerId: string, chatId: string): Promise<void> {
  const safeUid = sanitizeId(ownerId);
  const safeId = sanitizeId(chatId);
  const path = `users/${safeUid}/chats/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', safeUid, 'chats', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function extractNoteViaApi(payload: {
  fileName: string;
  mimeType: string;
  title?: string;
  contentText?: string;
  base64Data?: string;
}): Promise<ExtractResponse> {
  const response = await fetch('/api/extract', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = (await response.json()) as ExtractResponse & { error?: string };
  if (!response.ok) {
    throw new Error(data.error || `Failed to process note (${response.status}).`);
  }
  return data;
}

export async function generateQuizViaApi(payload: {
  title: string;
  courseCode: string;
  fileName: string;
  mimeType: string;
  contentText?: string;
  base64Data?: string;
}): Promise<QuizResponse> {
  const response = await fetch('/api/quiz', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = (await response.json()) as QuizResponse & { error?: string };
  if (!response.ok) {
    throw new Error(data.error || `Failed to generate quiz (${response.status}).`);
  }
  return data;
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
  const response = await fetch('/api/quant-lab', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = (await response.json()) as QuantLabResponse & { error?: string };
  if (!response.ok) {
    throw new Error(data.error || `Failed to generate Quant Lab problem (${response.status}).`);
  }
  return data;
}

export async function streamStudyChat(
  messages: ChatMessage[],
  attachments: ChatAttachment[],
  onDelta: (chunk: string) => void,
  signal?: AbortSignal,
  onStatus?: (status: string) => void,
  examCramMode?: boolean
): Promise<void> {
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      examCramMode: Boolean(examCramMode),
      messages: messages.map((m) => ({ role: m.role, text: m.text })),
      attachments: attachments.map((a) => ({
        id: a.id,
        title: a.title,
        courseCode: a.courseCode,
        fileName: a.fileName,
        mimeType: a.mimeType,
        contentText: a.contentText,
        base64Data: a.base64Data,
      })),
    }),
  });

  if (!response.ok) {
    let message = `Chat request failed (${response.status}).`;
    try {
      const errData = (await response.json()) as { error?: string };
      if (errData.error) message = errData.error;
    } catch {
      // Ignore parse error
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
          done?: boolean;
          error?: string;
        };
        if (parsed.error) {
          throw new Error(parsed.error);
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
}

export type { CourseFolder };
