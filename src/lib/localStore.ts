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

function todosKey(userId: string): string {
  return `${getPrefix(userId)}_todos`;
}

function flashcardsKey(userId: string): string {
  return `${getPrefix(userId)}_flashcards`;
}

function assessmentsKey(userId: string): string {
  return `${getPrefix(userId)}_assessments`;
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
