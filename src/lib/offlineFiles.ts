import {
  sanitizeId,
  type ChatMessage,
  type QuantLabResponse,
  type QuizResponse,
  type StudyPackFlashcard,
  type StudyPackPlanTask,
} from '../types/vault';

export const OFFLINE_IDB_NAME = 'klasvault_user_blobs_db';
export const OFFLINE_IDB_VERSION = 3;
export const OFFLINE_FILES_STORE = 'files';
export const OFFLINE_OUTBOX_STORE = 'pending_submissions';
export const OFFLINE_STUDY_PACKS_STORE = 'study_packs';

export function ensureOfflineStores(db: IDBDatabase): void {
  if (!db.objectStoreNames.contains(OFFLINE_FILES_STORE)) {
    db.createObjectStore(OFFLINE_FILES_STORE, { keyPath: 'id' });
  }
  if (!db.objectStoreNames.contains(OFFLINE_OUTBOX_STORE)) {
    const outbox = db.createObjectStore(OFFLINE_OUTBOX_STORE, { keyPath: 'id' });
    outbox.createIndex('ownerId', 'ownerId', { unique: false });
  }
  if (!db.objectStoreNames.contains(OFFLINE_STUDY_PACKS_STORE)) {
    const packs = db.createObjectStore(OFFLINE_STUDY_PACKS_STORE, { keyPath: 'id' });
    packs.createIndex('ownerId', 'ownerId', { unique: false });
  }
}

export interface OfflineFileRecord {
  id: string;
  ownerId: string;
  noteId?: string;
  blob: Blob;
  contentText?: string;
  fileName?: string;
  mimeType?: string;
  fileSize?: number;
  savedAtMs?: number;
}

export interface OfflineCacheStats {
  fileCount: number;
  totalBytes: number;
  noteIds: string[];
}

export interface CachedQuizEntry extends QuizResponse {
  noteId: string;
  cachedAtMs: number;
}

export interface CachedQuantEntry extends QuantLabResponse {
  noteId: string;
  cachedAtMs: number;
}

export interface CachedStudyPack {
  noteId: string;
  title: string;
  courseCode: string;
  examBreakdown: string;
  topics: string[];
  flashcards: StudyPackFlashcard[];
  quiz: QuizResponse;
  studyPlan?: StudyPackPlanTask[];
  cachedAtMs: number;
}

// In-memory fallback when IndexedDB or localStorage is unavailable (e.g. unit tests / restricted storage)
const memoryFilesFallback = new Map<string, OfflineFileRecord>();
const memoryQuizFallback = new Map<string, Record<string, CachedQuizEntry>>();
const memoryQuantFallback = new Map<string, Record<string, CachedQuantEntry>>();
const memoryStudyPackFallback = new Map<string, Record<string, CachedStudyPack>>();
const memoryNoteChatFallback = new Map<string, Record<string, ChatMessage[]>>();

const cacheListeners = new Set<(userId?: string) => void>();

function notifyOfflineCacheChange(userId?: string): void {
  for (const listener of cacheListeners) {
    try {
      listener(userId);
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function subscribeOfflineCacheChanges(
  listener: (userId?: string) => void
): () => void {
  cacheListeners.add(listener);
  return () => {
    cacheListeners.delete(listener);
  };
}

function getSafeOwner(userId: string): string {
  return sanitizeId(userId || 'guest', 'guest');
}

function getSafeNoteId(noteId: string): string {
  return sanitizeId(noteId, 'note');
}

export function buildOfflineBlobKey(userId: string, noteId: string): string {
  return `${getSafeOwner(userId)}::${getSafeNoteId(noteId)}`;
}

function extractNoteIdFromRecord(ownerId: string, record: OfflineFileRecord): string {
  if (record.noteId && record.noteId.trim()) return record.noteId;
  const prefix = `${getSafeOwner(ownerId)}::`;
  return record.id.startsWith(prefix) ? record.id.slice(prefix.length) : record.id;
}

function openOfflineDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable.'));
      return;
    }
    const request = indexedDB.open(OFFLINE_IDB_NAME, OFFLINE_IDB_VERSION);
    request.onupgradeneeded = () => {
      ensureOfflineStores(request.result);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Unable to open IndexedDB.'));
  });
}

export async function saveOfflineFile(
  userId: string,
  noteId: string,
  blob: Blob,
  contentText?: string,
  meta?: { fileName?: string; mimeType?: string }
): Promise<void> {
  const safeOwner = getSafeOwner(userId);
  const safeNote = getSafeNoteId(noteId);
  const scopedId = buildOfflineBlobKey(safeOwner, safeNote);
  const record: OfflineFileRecord = {
    id: scopedId,
    ownerId: safeOwner,
    noteId: noteId || safeNote,
    blob,
    contentText,
    fileName: meta?.fileName,
    mimeType: meta?.mimeType || blob.type || undefined,
    fileSize: blob.size,
    savedAtMs: Date.now(),
  };

  if (typeof indexedDB === 'undefined') {
    memoryFilesFallback.set(scopedId, record);
    notifyOfflineCacheChange(userId);
    return;
  }

  try {
    const db = await openOfflineDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(OFFLINE_FILES_STORE, 'readwrite');
      tx.objectStore(OFFLINE_FILES_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch (err) {
    console.warn('IndexedDB saveOfflineFile warning:', err);
    memoryFilesFallback.set(scopedId, record);
  }
  notifyOfflineCacheChange(userId);
}

export async function getOfflineFile(
  userId: string,
  noteId: string
): Promise<OfflineFileRecord | null> {
  const scopedId = buildOfflineBlobKey(userId, noteId);
  if (typeof indexedDB === 'undefined') {
    return memoryFilesFallback.get(scopedId) || null;
  }

  try {
    const db = await openOfflineDb();
    const record = await new Promise<OfflineFileRecord | null>((resolve, reject) => {
      const tx = db.transaction(OFFLINE_FILES_STORE, 'readonly');
      const req = tx.objectStore(OFFLINE_FILES_STORE).get(scopedId);
      req.onsuccess = () => resolve((req.result as OfflineFileRecord | undefined) || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return record || memoryFilesFallback.get(scopedId) || null;
  } catch {
    return memoryFilesFallback.get(scopedId) || null;
  }
}

export async function hasOfflineFile(userId: string, noteId: string): Promise<boolean> {
  const record = await getOfflineFile(userId, noteId);
  return Boolean(record?.blob);
}

export async function deleteOfflineFile(userId: string, noteId: string): Promise<void> {
  const scopedId = buildOfflineBlobKey(userId, noteId);
  memoryFilesFallback.delete(scopedId);

  if (typeof indexedDB !== 'undefined') {
    try {
      const db = await openOfflineDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([OFFLINE_FILES_STORE, OFFLINE_STUDY_PACKS_STORE], 'readwrite');
        tx.objectStore(OFFLINE_FILES_STORE).delete(scopedId);
        if (db.objectStoreNames.contains(OFFLINE_STUDY_PACKS_STORE)) {
          tx.objectStore(OFFLINE_STUDY_PACKS_STORE).delete(scopedId);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {
      // Ignore missing entry
    }
  }
  const studyPackKey = cachedStudyPacksStorageKey(userId);
  const studyPacks = readLocalJsonMap<CachedStudyPack>(studyPackKey, memoryStudyPackFallback);
  if (studyPacks[noteId]) {
    delete studyPacks[noteId];
    writeLocalJsonMap(studyPackKey, studyPacks, memoryStudyPackFallback);
  }
  const quizKey = cachedQuizzesStorageKey(userId);
  const quizzes = readLocalJsonMap<CachedQuizEntry>(quizKey, memoryQuizFallback);
  if (quizzes[noteId]) {
    delete quizzes[noteId];
    writeLocalJsonMap(quizKey, quizzes, memoryQuizFallback);
  }
  const quantKey = cachedQuantStorageKey(userId);
  const quants = readLocalJsonMap<CachedQuantEntry>(quantKey, memoryQuantFallback);
  if (quants[noteId]) {
    delete quants[noteId];
    writeLocalJsonMap(quantKey, quants, memoryQuantFallback);
  }
  const chatKey = cachedNoteChatsStorageKey(userId);
  const noteChats = readLocalJsonMap<ChatMessage[]>(chatKey, memoryNoteChatFallback);
  if (noteChats[noteId]) {
    delete noteChats[noteId];
    writeLocalJsonMap(chatKey, noteChats, memoryNoteChatFallback);
  }

  notifyOfflineCacheChange(userId);
}

async function readUserOfflineFileRecords(userId: string): Promise<OfflineFileRecord[]> {
  const safeOwner = getSafeOwner(userId);
  const prefix = `${safeOwner}::`;

  if (typeof indexedDB === 'undefined') {
    return Array.from(memoryFilesFallback.values()).filter(
      (r) => r.ownerId === safeOwner || r.id.startsWith(prefix)
    );
  }

  try {
    const db = await openOfflineDb();
    const allRows = await new Promise<OfflineFileRecord[]>((resolve, reject) => {
      const tx = db.transaction(OFFLINE_FILES_STORE, 'readonly');
      const req = tx.objectStore(OFFLINE_FILES_STORE).getAll();
      req.onsuccess = () => resolve((req.result as OfflineFileRecord[]) || []);
      req.onerror = () => reject(req.error);
    });
    db.close();

    const byId = new Map<string, OfflineFileRecord>();
    for (const row of allRows) {
      if (row.ownerId === safeOwner || row.id.startsWith(prefix)) {
        byId.set(row.id, row);
      }
    }
    for (const row of memoryFilesFallback.values()) {
      if (row.ownerId === safeOwner || row.id.startsWith(prefix)) {
        if (!byId.has(row.id)) byId.set(row.id, row);
      }
    }
    return Array.from(byId.values());
  } catch {
    return Array.from(memoryFilesFallback.values()).filter(
      (r) => r.ownerId === safeOwner || r.id.startsWith(prefix)
    );
  }
}

export async function listOfflineNoteIds(userId: string): Promise<string[]> {
  const records = await readUserOfflineFileRecords(userId);
  const ids = new Set<string>();
  for (const r of records) {
    if (r.blob) {
      ids.add(extractNoteIdFromRecord(userId, r));
    }
  }
  return Array.from(ids);
}

export async function getOfflineCacheStats(userId: string): Promise<OfflineCacheStats> {
  const records = await readUserOfflineFileRecords(userId);
  let totalBytes = 0;
  const noteIds = new Set<string>();
  for (const r of records) {
    const size = r.blob?.size ?? r.fileSize ?? 0;
    totalBytes += Math.max(0, size);
    noteIds.add(extractNoteIdFromRecord(userId, r));
  }
  return {
    fileCount: records.length,
    totalBytes,
    noteIds: Array.from(noteIds),
  };
}

export async function clearOfflineFileCache(userId: string): Promise<number> {
  const safeOwner = getSafeOwner(userId);
  const prefix = `${safeOwner}::`;

  let removed = 0;
  for (const [key, row] of memoryFilesFallback.entries()) {
    if (row.ownerId === safeOwner || key.startsWith(prefix)) {
      memoryFilesFallback.delete(key);
      removed++;
    }
  }

  if (typeof indexedDB !== 'undefined') {
    try {
      const records = await readUserOfflineFileRecords(userId);
      if (records.length > 0) {
        const db = await openOfflineDb();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(OFFLINE_FILES_STORE, 'readwrite');
          const store = tx.objectStore(OFFLINE_FILES_STORE);
          for (const rec of records) {
            store.delete(rec.id);
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
        db.close();
        removed = Math.max(removed, records.length);
      }
    } catch (err) {
      console.warn('IndexedDB clearOfflineFileCache warning:', err);
    }
  }

  notifyOfflineCacheChange(userId);
  return removed;
}

export function formatOfflineSizeMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb < 0.05) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${mb.toFixed(1)} MB`;
}

// --- Cached 5-Q Quizzes & Quant Lab Problems (per user, per note) ---

function cachedQuizzesStorageKey(userId: string): string {
  return `klasvault_${getSafeOwner(userId)}_cached_quizzes`;
}

function cachedQuantStorageKey(userId: string): string {
  return `klasvault_${getSafeOwner(userId)}_cached_quant`;
}

function readLocalJsonMap<T>(key: string, memMap: Map<string, Record<string, T>>): Record<string, T> {
  if (typeof window === 'undefined' || !window.localStorage) {
    return memMap.get(key) || {};
  }
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return memMap.get(key) || {};
    const parsed = JSON.parse(raw) as Record<string, T>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return memMap.get(key) || {};
  }
}

function writeLocalJsonMap<T>(
  key: string,
  map: Record<string, T>,
  memMap: Map<string, Record<string, T>>
): void {
  memMap.set(key, map);
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(key, JSON.stringify(map));
  } catch {
    // Prune oldest cached entries if quota is tight
    const entries = Object.entries(map).slice(-20);
    try {
      window.localStorage.setItem(key, JSON.stringify(Object.fromEntries(entries)));
    } catch {
      // Keep in memory fallback
    }
  }
}

export function saveCachedQuiz(userId: string, noteId: string, quiz: QuizResponse): void {
  if (!noteId || !Array.isArray(quiz.questions) || quiz.questions.length === 0) return;
  const key = cachedQuizzesStorageKey(userId);
  const current = readLocalJsonMap<CachedQuizEntry>(key, memoryQuizFallback);
  current[noteId] = {
    ...quiz,
    noteId,
    cachedAtMs: Date.now(),
  };
  writeLocalJsonMap(key, current, memoryQuizFallback);
  notifyOfflineCacheChange(userId);
}

export function getCachedQuiz(userId: string, noteId: string): CachedQuizEntry | null {
  if (!noteId) return null;
  const key = cachedQuizzesStorageKey(userId);
  const map = readLocalJsonMap<CachedQuizEntry>(key, memoryQuizFallback);
  const entry = map[noteId];
  return entry && Array.isArray(entry.questions) && entry.questions.length > 0 ? entry : null;
}

export function listCachedQuizNoteIds(userId: string): string[] {
  const key = cachedQuizzesStorageKey(userId);
  const map = readLocalJsonMap<CachedQuizEntry>(key, memoryQuizFallback);
  return Object.keys(map).filter((id) => Boolean(map[id]?.questions?.length));
}

function cachedStudyPacksStorageKey(userId: string): string {
  return `klasvault_${getSafeOwner(userId)}_study_packs`;
}

interface IndexedDbStudyPackRecord extends CachedStudyPack {
  id: string;
  ownerId: string;
}

export function saveCachedStudyPack(
  userId: string,
  noteId: string,
  pack: Omit<CachedStudyPack, 'noteId' | 'cachedAtMs'>
): void {
  if (!noteId) return;
  const cachedAtMs = Date.now();
  const key = cachedStudyPacksStorageKey(userId);
  const current = readLocalJsonMap<CachedStudyPack>(key, memoryStudyPackFallback);
  const existingStudyPlan = current[noteId]?.studyPlan;
  const entry: CachedStudyPack = {
    noteId,
    title: pack.title,
    courseCode: pack.courseCode,
    examBreakdown: pack.examBreakdown || '',
    topics: Array.isArray(pack.topics) ? pack.topics : [],
    flashcards: Array.isArray(pack.flashcards) ? pack.flashcards : [],
    quiz: pack.quiz || { questions: [] },
    ...(Array.isArray(pack.studyPlan)
      ? { studyPlan: pack.studyPlan }
      : existingStudyPlan
      ? { studyPlan: existingStudyPlan }
      : {}),
    cachedAtMs,
  };

  current[noteId] = entry;
  writeLocalJsonMap(key, current, memoryStudyPackFallback);

  if (pack.quiz?.questions?.length) {
    const qKey = cachedQuizzesStorageKey(userId);
    const quizzes = readLocalJsonMap<CachedQuizEntry>(qKey, memoryQuizFallback);
    quizzes[noteId] = {
      ...pack.quiz,
      noteId,
      cachedAtMs,
    };
    writeLocalJsonMap(qKey, quizzes, memoryQuizFallback);
  }

  if (typeof indexedDB !== 'undefined') {
    const safeOwner = getSafeOwner(userId);
    const idbRecord: IndexedDbStudyPackRecord = {
      ...entry,
      id: buildOfflineBlobKey(safeOwner, noteId),
      ownerId: safeOwner,
    };
    void openOfflineDb()
      .then((db) =>
        new Promise<void>((resolve, reject) => {
          const tx = db.transaction(OFFLINE_STUDY_PACKS_STORE, 'readwrite');
          tx.objectStore(OFFLINE_STUDY_PACKS_STORE).put(idbRecord);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        }).finally(() => db.close())
      )
      .catch(() => {
        // Fallback already stored in localStorage / memory cache
      });
  }

  notifyOfflineCacheChange(userId);
}

export function updateCachedStudyPackPlan(
  userId: string,
  noteId: string,
  studyPlan: StudyPackPlanTask[],
  meta?: { title?: string; courseCode?: string }
): void {
  if (!noteId) return;
  const key = cachedStudyPacksStorageKey(userId);
  const current = readLocalJsonMap<CachedStudyPack>(key, memoryStudyPackFallback);
  const existing = current[noteId];
  const nextPack: Omit<CachedStudyPack, 'noteId' | 'cachedAtMs'> = {
    title: existing?.title || meta?.title || 'Lecture Handout',
    courseCode: existing?.courseCode || meta?.courseCode || 'GENERAL',
    examBreakdown: existing?.examBreakdown || '',
    topics: existing?.topics || [],
    flashcards: existing?.flashcards || [],
    quiz: existing?.quiz || { questions: [] },
    studyPlan,
  };
  saveCachedStudyPack(userId, noteId, nextPack);
}

export async function hydrateOfflineStudyPacks(userId: string): Promise<string[]> {
  if (!userId || typeof indexedDB === 'undefined') {
    return listCachedStudyPackNoteIds(userId);
  }
  const safeOwner = getSafeOwner(userId);
  try {
    const db = await openOfflineDb();
    const rows = await new Promise<IndexedDbStudyPackRecord[]>((resolve, reject) => {
      const tx = db.transaction(OFFLINE_STUDY_PACKS_STORE, 'readonly');
      const store = tx.objectStore(OFFLINE_STUDY_PACKS_STORE);
      const idx = store.index('ownerId');
      const req = idx.getAll(safeOwner);
      req.onsuccess = () => resolve((req.result as IndexedDbStudyPackRecord[]) || []);
      req.onerror = () => reject(req.error);
    });
    db.close();

    if (rows.length > 0) {
      const key = cachedStudyPacksStorageKey(userId);
      const current = readLocalJsonMap<CachedStudyPack>(key, memoryStudyPackFallback);
      const qKey = cachedQuizzesStorageKey(userId);
      const quizzes = readLocalJsonMap<CachedQuizEntry>(qKey, memoryQuizFallback);
      let packsChanged = false;
      let quizzesChanged = false;

      for (const row of rows) {
        if (!row.noteId) continue;
        const existing = current[row.noteId];
        if (!existing || (row.cachedAtMs || 0) >= (existing.cachedAtMs || 0)) {
          current[row.noteId] = {
            noteId: row.noteId,
            title: row.title,
            courseCode: row.courseCode,
            examBreakdown: row.examBreakdown || '',
            topics: Array.isArray(row.topics) ? row.topics : [],
            flashcards: Array.isArray(row.flashcards) ? row.flashcards : [],
            quiz: row.quiz || { questions: [] },
            ...(Array.isArray(row.studyPlan)
              ? { studyPlan: row.studyPlan }
              : existing?.studyPlan
              ? { studyPlan: existing.studyPlan }
              : {}),
            cachedAtMs: row.cachedAtMs || Date.now(),
          };
          packsChanged = true;
        }
        if (row.quiz?.questions?.length && !quizzes[row.noteId]) {
          quizzes[row.noteId] = {
            ...row.quiz,
            noteId: row.noteId,
            cachedAtMs: row.cachedAtMs || Date.now(),
          };
          quizzesChanged = true;
        }
      }

      if (packsChanged) {
        writeLocalJsonMap(key, current, memoryStudyPackFallback);
      }
      if (quizzesChanged) {
        writeLocalJsonMap(qKey, quizzes, memoryQuizFallback);
      }
    }
  } catch {
    // Keep existing localStorage/memory entries
  }

  return listCachedStudyPackNoteIds(userId);
}

export function getCachedStudyPack(userId: string, noteId: string): CachedStudyPack | null {
  if (!noteId) return null;
  const key = cachedStudyPacksStorageKey(userId);
  const map = readLocalJsonMap<CachedStudyPack>(key, memoryStudyPackFallback);
  return map[noteId] || null;
}

export function listCachedStudyPackNoteIds(userId: string): string[] {
  const key = cachedStudyPacksStorageKey(userId);
  const map = readLocalJsonMap<CachedStudyPack>(key, memoryStudyPackFallback);
  return Object.keys(map).filter((id) => {
    const entry = map[id];
    return Boolean(
      entry &&
        (entry.examBreakdown ||
          entry.flashcards?.length ||
          entry.quiz?.questions?.length ||
          entry.studyPlan?.length)
    );
  });
}

function cachedNoteChatsStorageKey(userId: string): string {
  return `klasvault_${getSafeOwner(userId)}_note_chats`;
}

export function getNoteChatHistory(userId: string, noteId: string): ChatMessage[] {
  if (!noteId) return [];
  const key = cachedNoteChatsStorageKey(userId);
  const map = readLocalJsonMap<ChatMessage[]>(key, memoryNoteChatFallback);
  const list = map[noteId];
  return Array.isArray(list) ? list : [];
}

export function saveNoteChatHistory(
  userId: string,
  noteId: string,
  messages: ChatMessage[]
): void {
  if (!noteId) return;
  const key = cachedNoteChatsStorageKey(userId);
  const map = readLocalJsonMap<ChatMessage[]>(key, memoryNoteChatFallback);
  if (messages.length === 0) {
    if (map[noteId]) {
      delete map[noteId];
      writeLocalJsonMap(key, map, memoryNoteChatFallback);
    }
    return;
  }
  map[noteId] = messages.slice(-40);
  writeLocalJsonMap(key, map, memoryNoteChatFallback);
}

export function saveCachedQuantLab(userId: string, noteId: string, quant: QuantLabResponse): void {
  if (!noteId || !quant?.problem?.prompt) return;
  const key = cachedQuantStorageKey(userId);
  const current = readLocalJsonMap<CachedQuantEntry>(key, memoryQuantFallback);
  current[noteId] = {
    ...quant,
    noteId,
    cachedAtMs: Date.now(),
  };
  writeLocalJsonMap(key, current, memoryQuantFallback);
  notifyOfflineCacheChange(userId);
}

export function getCachedQuantLab(userId: string, noteId: string): CachedQuantEntry | null {
  if (!noteId) return null;
  const key = cachedQuantStorageKey(userId);
  const map = readLocalJsonMap<CachedQuantEntry>(key, memoryQuantFallback);
  const entry = map[noteId];
  return entry?.problem?.prompt ? entry : null;
}

export function listCachedQuantNoteIds(userId: string): string[] {
  const key = cachedQuantStorageKey(userId);
  const map = readLocalJsonMap<CachedQuantEntry>(key, memoryQuantFallback);
  return Object.keys(map).filter((id) => Boolean(map[id]?.problem?.prompt));
}

export interface InProgressQuizSession {
  noteId: string;
  attemptId: string;
  currentIdx: number;
  answers: Record<number, number>;
  timedMode: boolean;
  elapsedSeconds: number;
  updatedAtMs: number;
}

const memoryInProgressQuizFallback = new Map<string, Record<string, InProgressQuizSession>>();

function inProgressQuizStorageKey(userId: string): string {
  return `klasvault_${getSafeOwner(userId)}_in_progress_quizzes`;
}

export function saveInProgressQuiz(
  userId: string,
  session: Omit<InProgressQuizSession, 'updatedAtMs'>
): void {
  if (!session.noteId) return;
  const key = inProgressQuizStorageKey(userId);
  const map = readLocalJsonMap<InProgressQuizSession>(key, memoryInProgressQuizFallback);
  map[session.noteId] = {
    ...session,
    updatedAtMs: Date.now(),
  };
  writeLocalJsonMap(key, map, memoryInProgressQuizFallback);
}

export function getInProgressQuiz(
  userId: string,
  noteId: string
): InProgressQuizSession | null {
  if (!noteId) return null;
  const key = inProgressQuizStorageKey(userId);
  const map = readLocalJsonMap<InProgressQuizSession>(key, memoryInProgressQuizFallback);
  const entry = map[noteId];
  if (!entry || typeof entry.currentIdx !== 'number') return null;
  return entry;
}

export function clearInProgressQuiz(userId: string, noteId: string): void {
  if (!noteId) return;
  const key = inProgressQuizStorageKey(userId);
  const map = readLocalJsonMap<InProgressQuizSession>(key, memoryInProgressQuizFallback);
  if (map[noteId]) {
    delete map[noteId];
    writeLocalJsonMap(key, map, memoryInProgressQuizFallback);
  }
}

export async function removeNotesOfflineCache(
  userId: string,
  noteIds: string[]
): Promise<number> {
  const uniqueIds = Array.from(new Set(noteIds.filter(Boolean)));
  for (const id of uniqueIds) {
    await deleteOfflineFile(userId, id);
  }
  return uniqueIds.length;
}

