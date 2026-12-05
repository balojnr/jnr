import {
  sanitizeId,
  type ChatSession,
  type CourseAssessment,
  type CourseFolder,
  type Flashcard,
  type LectureNote,
  type QuizResultRecord,
  type StudyTodoItem,
} from '../types/vault';
import {
  deleteOfflineFile,
  getOfflineFile,
  OFFLINE_FILES_STORE,
  OFFLINE_IDB_NAME,
  OFFLINE_IDB_VERSION,
  OFFLINE_OUTBOX_STORE,
  saveOfflineFile,
  type OfflineFileRecord,
} from './offlineFiles';

const LEGACY_KEYS = [
  'docvault_library_courses_v3',
  'docvault_library_notes_v3',
  'docvault_library_seeded_v3',
];

export type StoredFileBlob = OfflineFileRecord;

export interface PendingSubmissionRecord {
  id: string;
  attemptId: string;
  ownerId: string;
  noteId: string;
  courseCode: string;
  quizToken?: string;
  answers: Array<number | null>;
  localScore: number;
  localTotal: number;
  createdAtMs: number;
  retryCount: number;
  lastAttemptAtMs?: number;
  lastError?: string;
}

function getPrefix(userId: string): string {
  return `klasvault_${sanitizeId(userId || 'guest', 'guest')}`;
}

function coursesKey(userId: string): string {
  return `${getPrefix(userId)}_courses`;
}

function notesKey(userId: string): string {
  return `${getPrefix(userId)}_notes`;
}

function chatsKey(userId: string): string {
  return `${getPrefix(userId)}_chats`;
}

function quizResultsKey(userId: string): string {
  return `${getPrefix(userId)}_quiz_results`;
}

function todosKey(userId: string): string {
  return `${getPrefix(userId)}_todos`;
}

function flashcardsKey(userId: string): string {
  return `${getPrefix(userId)}_flashcards`;
}

function assessmentsKey(userId: string): string {
  return `${getPrefix(userId)}_assessments`;
}

/**
 * Purges any legacy global trial/sample keys so zero un-scoped data can leak across accounts.
 */
export function purgeLegacyGlobalStorage(): void {
  try {
    for (const key of LEGACY_KEYS) {
      window.localStorage.removeItem(key);
    }
    if (typeof indexedDB !== 'undefined' && typeof indexedDB.deleteDatabase === 'function') {
      indexedDB.deleteDatabase('docvault_library_blobs_db');
    }
  } catch {
    // Ignore storage cleanup errors
  }
}

function openFilesDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(OFFLINE_IDB_NAME, OFFLINE_IDB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(OFFLINE_FILES_STORE)) {
        db.createObjectStore(OFFLINE_FILES_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(OFFLINE_OUTBOX_STORE)) {
        const outbox = db.createObjectStore(OFFLINE_OUTBOX_STORE, { keyPath: 'id' });
        outbox.createIndex('ownerId', 'ownerId', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Unable to open IndexedDB.'));
  });
}

export async function saveFileBlob(
  userId: string,
  noteId: string,
  blob: Blob,
  contentText?: string,
  meta?: { fileName?: string; mimeType?: string }
): Promise<void> {
  await saveOfflineFile(userId, noteId, blob, contentText, meta);
}

export async function getFileBlob(
  userId: string,
  noteId: string
): Promise<StoredFileBlob | null> {
  return getOfflineFile(userId, noteId);
}

export async function deleteFileBlob(userId: string, noteId: string): Promise<void> {
  await deleteOfflineFile(userId, noteId);
}

function outboxStorageKey(userId: string): string {
  return `${getPrefix(userId)}_pending_submissions_fallback`;
}

function readOutboxFallback(userId: string): PendingSubmissionRecord[] {
  try {
    const raw = window.localStorage.getItem(outboxStorageKey(userId));
    const parsed = raw ? (JSON.parse(raw) as PendingSubmissionRecord[]) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeOutboxFallback(userId: string, records: PendingSubmissionRecord[]): void {
  try {
    window.localStorage.setItem(outboxStorageKey(userId), JSON.stringify(records.slice(0, 50)));
  } catch {
    // Ignore quota failure
  }
}

export async function enqueuePendingSubmission(
  input: Omit<PendingSubmissionRecord, 'id' | 'retryCount'> & { retryCount?: number }
): Promise<PendingSubmissionRecord> {
  const safeOwner = sanitizeId(input.ownerId || 'guest', 'guest');
  const safeAttemptId = sanitizeId(input.attemptId, `quiz_${Date.now()}`);
  const record: PendingSubmissionRecord = {
    ...input,
    id: `${safeOwner}::${safeAttemptId}`,
    attemptId: safeAttemptId,
    ownerId: safeOwner,
    retryCount: input.retryCount ?? 0,
  };

  try {
    const db = await openFilesDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(OFFLINE_OUTBOX_STORE, 'readwrite');
      tx.objectStore(OFFLINE_OUTBOX_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return record;
  } catch {
    const existing = readOutboxFallback(safeOwner).filter((r) => r.id !== record.id);
    writeOutboxFallback(safeOwner, [record, ...existing]);
    return record;
  }
}

export async function listPendingSubmissions(userId: string): Promise<PendingSubmissionRecord[]> {
  const safeOwner = sanitizeId(userId || 'guest', 'guest');
  const fallback = readOutboxFallback(safeOwner);
  try {
    const db = await openFilesDb();
    const rows = await new Promise<PendingSubmissionRecord[]>((resolve, reject) => {
      const tx = db.transaction(OFFLINE_OUTBOX_STORE, 'readonly');
      const store = tx.objectStore(OFFLINE_OUTBOX_STORE);
      const idx = store.index('ownerId');
      const req = idx.getAll(safeOwner);
      req.onsuccess = () => resolve((req.result as PendingSubmissionRecord[]) || []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    const byId = new Map<string, PendingSubmissionRecord>();
    for (const r of fallback) byId.set(r.id, r);
    for (const r of rows) byId.set(r.id, r);
    return Array.from(byId.values()).sort((a, b) => a.createdAtMs - b.createdAtMs);
  } catch {
    return fallback.sort((a, b) => a.createdAtMs - b.createdAtMs);
  }
}

export async function removePendingSubmission(userId: string, attemptId: string): Promise<void> {
  const safeOwner = sanitizeId(userId || 'guest', 'guest');
  const safeAttemptId = sanitizeId(attemptId, '');
  const scopedId = `${safeOwner}::${safeAttemptId}`;

  const fallback = readOutboxFallback(safeOwner);
  if (fallback.some((r) => r.id === scopedId)) {
    writeOutboxFallback(
      safeOwner,
      fallback.filter((r) => r.id !== scopedId)
    );
  }

  try {
    const db = await openFilesDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(OFFLINE_OUTBOX_STORE, 'readwrite');
      tx.objectStore(OFFLINE_OUTBOX_STORE).delete(scopedId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore missing entry
  }
}

export async function updatePendingSubmissionError(
  userId: string,
  attemptId: string,
  errorMsg: string
): Promise<void> {
  const safeOwner = sanitizeId(userId || 'guest', 'guest');
  const safeAttemptId = sanitizeId(attemptId, '');
  const scopedId = `${safeOwner}::${safeAttemptId}`;
  const now = Date.now();

  try {
    const db = await openFilesDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(OFFLINE_OUTBOX_STORE, 'readwrite');
      const store = tx.objectStore(OFFLINE_OUTBOX_STORE);
      const getReq = store.get(scopedId);
      getReq.onsuccess = () => {
        const existing = getReq.result as PendingSubmissionRecord | undefined;
        if (existing) {
          store.put({
            ...existing,
            retryCount: (existing.retryCount || 0) + 1,
            lastAttemptAtMs: now,
            lastError: errorMsg.slice(0, 300),
          });
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    const fallback = readOutboxFallback(safeOwner);
    const updated = fallback.map((r) =>
      r.id === scopedId
        ? {
            ...r,
            retryCount: (r.retryCount || 0) + 1,
            lastAttemptAtMs: now,
            lastError: errorMsg.slice(0, 300),
          }
        : r
    );
    writeOutboxFallback(safeOwner, updated);
  }
}

export function loadUserScopedLibrary(userId: string): {
  courses: CourseFolder[];
  notes: LectureNote[];
  chats: ChatSession[];
  quizResults: QuizResultRecord[];
  todos: StudyTodoItem[];
  flashcards: Flashcard[];
  assessments: CourseAssessment[];
} {
  try {
    const rawCourses = window.localStorage.getItem(coursesKey(userId));
    const rawNotes = window.localStorage.getItem(notesKey(userId));
    const rawChats = window.localStorage.getItem(chatsKey(userId));
    const rawQuizResults = window.localStorage.getItem(quizResultsKey(userId));
    const rawTodos = window.localStorage.getItem(todosKey(userId));
    const rawFlashcards = window.localStorage.getItem(flashcardsKey(userId));
    const rawAssessments = window.localStorage.getItem(assessmentsKey(userId));

    const courses = rawCourses ? (JSON.parse(rawCourses) as CourseFolder[]) : [];
    const notes = rawNotes ? (JSON.parse(rawNotes) as LectureNote[]) : [];
    const chats = rawChats ? (JSON.parse(rawChats) as ChatSession[]) : [];
    const quizResults = rawQuizResults ? (JSON.parse(rawQuizResults) as QuizResultRecord[]) : [];
    const todos = rawTodos ? (JSON.parse(rawTodos) as StudyTodoItem[]) : [];
    const flashcards = rawFlashcards ? (JSON.parse(rawFlashcards) as Flashcard[]) : [];
    const assessments = rawAssessments ? (JSON.parse(rawAssessments) as CourseAssessment[]) : [];

    return {
      courses: Array.isArray(courses)
        ? courses.filter((c) => !c.ownerId || c.ownerId === userId)
        : [],
      notes: Array.isArray(notes)
        ? notes.filter((n) => !n.ownerId || n.ownerId === userId)
        : [],
      chats: Array.isArray(chats)
        ? chats.filter((s) => !s.ownerId || s.ownerId === userId)
        : [],
      quizResults: Array.isArray(quizResults)
        ? quizResults.filter((q) => !q.ownerId || q.ownerId === userId)
        : [],
      todos: Array.isArray(todos)
        ? todos.filter((t) => !t.ownerId || t.ownerId === userId)
        : [],
      flashcards: Array.isArray(flashcards)
        ? flashcards.filter((f) => !f.ownerId || f.ownerId === userId)
        : [],
      assessments: Array.isArray(assessments)
        ? assessments.filter((a) => !a.ownerId || a.ownerId === userId)
        : [],
    };
  } catch {
    return { courses: [], notes: [], chats: [], quizResults: [], todos: [], flashcards: [], assessments: [] };
  }
}

export function saveUserCourses(userId: string, courses: CourseFolder[]): void {
  try {
    window.localStorage.setItem(coursesKey(userId), JSON.stringify(courses));
  } catch {
    // Ignore storage quota issues
  }
}

export function saveUserNotes(userId: string, notes: LectureNote[]): void {
  try {
    window.localStorage.setItem(notesKey(userId), JSON.stringify(notes));
  } catch {
    try {
      const compacted = notes.slice(0, 60).map((n) => ({
        ...n,
        contentText: (n.contentText || '').slice(0, 4000),
      }));
      window.localStorage.setItem(notesKey(userId), JSON.stringify(compacted));
    } catch {
      // Ignore unrecoverable browser storage limits
    }
  }
}

export function saveUserChats(userId: string, chats: ChatSession[]): void {
  try {
    window.localStorage.setItem(chatsKey(userId), JSON.stringify(chats));
  } catch {
    try {
      const compacted = chats.slice(0, 25).map((s) => ({
        ...s,
        messages: s.messages.slice(-20).map((m) => ({
          ...m,
          text: (m.text || '').slice(0, 6000),
        })),
      }));
      window.localStorage.setItem(chatsKey(userId), JSON.stringify(compacted));
    } catch {
      // Ignore unrecoverable browser storage limits
    }
  }
}

export function saveUserQuizResults(userId: string, results: QuizResultRecord[]): void {
  try {
    window.localStorage.setItem(quizResultsKey(userId), JSON.stringify(results));
  } catch {
    // Ignore storage quota issues
  }
}

export function saveUserTodos(userId: string, todos: StudyTodoItem[]): void {
  try {
    window.localStorage.setItem(todosKey(userId), JSON.stringify(todos));
  } catch {
    // Ignore storage quota issues
  }
}

export function saveUserFlashcards(userId: string, flashcards: Flashcard[]): void {
  try {
    window.localStorage.setItem(flashcardsKey(userId), JSON.stringify(flashcards));
  } catch {
    // Ignore storage quota issues
  }
}

export function saveUserAssessments(userId: string, assessments: CourseAssessment[]): void {
  try {
    window.localStorage.setItem(assessmentsKey(userId), JSON.stringify(assessments));
  } catch {
    // Ignore storage quota issues
  }
}
