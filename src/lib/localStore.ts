import {
  sanitizeId,
  type ChatSession,
  type CourseFolder,
  type LectureNote,
  type QuizResultRecord,
} from '../types/vault';

const IDB_NAME = 'klasvault_user_blobs_db';
const IDB_VERSION = 1;
const STORE_NAME = 'files';

const LEGACY_KEYS = [
  'docvault_library_courses_v3',
  'docvault_library_notes_v3',
  'docvault_library_seeded_v3',
];

export interface StoredFileBlob {
  id: string;
  ownerId: string;
  blob: Blob;
  contentText?: string;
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

function blobRecordKey(userId: string, noteId: string): string {
  return `${sanitizeId(userId || 'guest', 'guest')}::${sanitizeId(noteId, 'note')}`;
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
    const request = indexedDB.open(IDB_NAME, IDB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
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
  contentText?: string
): Promise<void> {
  try {
    const db = await openFilesDb();
    const scopedId = blobRecordKey(userId, noteId);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put({
        id: scopedId,
        ownerId: sanitizeId(userId || 'guest', 'guest'),
        blob,
        contentText,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch (err) {
    console.warn('IndexedDB save warning:', err);
  }
}

export async function getFileBlob(
  userId: string,
  noteId: string
): Promise<StoredFileBlob | null> {
  try {
    const db = await openFilesDb();
    const scopedId = blobRecordKey(userId, noteId);
    const record = await new Promise<StoredFileBlob | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(scopedId);
      req.onsuccess = () => resolve((req.result as StoredFileBlob | undefined) || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return record;
  } catch {
    return null;
  }
}

export async function deleteFileBlob(userId: string, noteId: string): Promise<void> {
  try {
    const db = await openFilesDb();
    const scopedId = blobRecordKey(userId, noteId);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(scopedId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore missing entry
  }
}

export function loadUserScopedLibrary(userId: string): {
  courses: CourseFolder[];
  notes: LectureNote[];
  chats: ChatSession[];
  quizResults: QuizResultRecord[];
} {
  try {
    const rawCourses = window.localStorage.getItem(coursesKey(userId));
    const rawNotes = window.localStorage.getItem(notesKey(userId));
    const rawChats = window.localStorage.getItem(chatsKey(userId));
    const rawQuizResults = window.localStorage.getItem(quizResultsKey(userId));

    const courses = rawCourses ? (JSON.parse(rawCourses) as CourseFolder[]) : [];
    const notes = rawNotes ? (JSON.parse(rawNotes) as LectureNote[]) : [];
    const chats = rawChats ? (JSON.parse(rawChats) as ChatSession[]) : [];
    const quizResults = rawQuizResults ? (JSON.parse(rawQuizResults) as QuizResultRecord[]) : [];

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
    };
  } catch {
    return { courses: [], notes: [], chats: [], quizResults: [] };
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
    // Ignore storage quota issues
  }
}

export function saveUserChats(userId: string, chats: ChatSession[]): void {
  try {
    window.localStorage.setItem(chatsKey(userId), JSON.stringify(chats));
  } catch {
    // Ignore storage quota issues
  }
}

export function saveUserQuizResults(userId: string, results: QuizResultRecord[]): void {
  try {
    window.localStorage.setItem(quizResultsKey(userId), JSON.stringify(results));
  } catch {
    // Ignore storage quota issues
  }
}
