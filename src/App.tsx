import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import {
  BookOpen,
  Calculator,
  CalendarClock,
  CheckCircle2,
  Cloud,
  CloudOff,
  LogOut,
  MessageSquareText,
  Moon,
  Sun,
  X,
} from 'lucide-react';
import { auth, db, googleProvider, handleFirestoreError, OperationType } from './lib/firebase';
import {
  deleteFileBlob,
  getFileBlob,
  loadUserScopedLibrary,
  purgeLegacyGlobalStorage,
  saveFileBlob,
  saveUserAssessments,
  saveUserChats,
  saveUserCourses,
  saveUserFlashcards,
  saveUserNotes,
  saveUserQuizResults,
  saveUserTodos,
} from './lib/localStore';
import { decodeCourseShareToken } from './lib/shareCourse';
import {
  createCloudAssessment,
  createCloudCourse,
  createCloudFlashcard,
  createCloudNote,
  createCloudTodo,
  deleteCloudAssessment,
  deleteCloudChatSession,
  deleteCloudFlashcard,
  deleteCloudNote,
  deleteCloudTodo,
  ensureUserProfile,
  markCloudNoteMastered,
  resolveNoteBlob,
  reviewCloudFlashcard,
  saveCloudChatSession,
  toggleCloudTodo,
  updateCloudAssessment,
  updateCloudNote,
  uploadCloudNoteFile,
} from './lib/vaultService';
import {
  computeNextSm2Schedule,
  getTodayDateKey,
  normalizeCourseCode,
  pickCourseColor,
  sanitizeId,
  sanitizeTopics,
  VAULT_LIMITS,
  type AssessmentCategory,
  type ChatAttachment,
  type ChatMessage,
  type ChatSession,
  type CourseAssessment,
  type CourseFolder,
  type Flashcard,
  type FlashcardRating,
  type LectureNote,
  type QuizResultRecord,
  type StudyTodoItem,
  type TodoPriority,
  type TodoTimeSlot,
} from './types/vault';
import { CalculatorDrawer } from './components/CalculatorDrawer';
import { CourseGradebookModal } from './components/CourseGradebookModal';
import { DocumentReaderModal } from './components/DocumentReaderModal';
import { FlashcardsModal } from './components/FlashcardsModal';
import { LibraryView, type LibraryFilter } from './components/LibraryView';
import { PracticeModal, type PracticeMode } from './components/PracticeModal';
import { StudyChatView } from './components/StudyChatView';
import { StudyPlannerView } from './components/StudyPlannerView';
import { UploadNoteModal } from './components/UploadNoteModal';

type ActiveTab = 'library' | 'chat' | 'planner';

const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'csv', 'json', 'log']);

function isPlainTextFile(file: File): boolean {
  if (file.type.startsWith('text/') || file.type === 'application/json') return true;
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  return TEXT_EXTENSIONS.has(ext);
}

function readBlobAsBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Unable to read file bytes.'));
    reader.readAsDataURL(blob);
  });
}

function generateId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return sanitizeId(`${prefix}_${Date.now()}_${rand}`);
}

function hydrateSessionMessages(
  session: ChatSession,
  noteList: LectureNote[]
): ChatMessage[] {
  const labels = session.attachmentNoteIds
    .map((id) => noteList.find((n) => n.id === id))
    .filter((n): n is LectureNote => Boolean(n))
    .map((n) => `${n.courseCode} · ${n.title}`);

  if (labels.length === 0) return session.messages;

  let attachedApplied = false;
  return session.messages.map((m) => {
    if (!attachedApplied && m.role === 'user') {
      attachedApplied = true;
      return {
        ...m,
        attachmentLabels:
          m.attachmentLabels && m.attachmentLabels.length > 0 ? m.attachmentLabels : labels,
      };
    }
    return m;
  });
}

export default function App() {
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    const saved =
      window.localStorage.getItem('klasvault_theme') ||
      window.localStorage.getItem('docvault_theme');
    return saved ? saved === 'dark' : true;
  });

  const [activeTab, setActiveTab] = useState<ActiveTab>('library');
  const [libraryFilter, setLibraryFilter] = useState<LibraryFilter>('all');

  // Auth state
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [profileReadyUid, setProfileReadyUid] = useState<string | null>(null);
  const [syncingAuth, setSyncingAuth] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [avatarFailed, setAvatarFailed] = useState(false);

  const isCloudConnected = Boolean(user && user.emailVerified);
  const activeUserId = isCloudConnected && user ? user.uid : 'guest';
  const loadedForUidRef = useRef<string | null>(null);

  // Strict per-user scoped local state (starts 100% empty — zero trial/sample notes)
  const [localCourses, setLocalCourses] = useState<CourseFolder[]>([]);
  const [localNotes, setLocalNotes] = useState<LectureNote[]>([]);
  const [localChats, setLocalChats] = useState<ChatSession[]>([]);
  const [localQuizResults, setLocalQuizResults] = useState<QuizResultRecord[]>([]);
  const [localTodos, setLocalTodos] = useState<StudyTodoItem[]>([]);
  const [localFlashcards, setLocalFlashcards] = useState<Flashcard[]>([]);
  const [localAssessments, setLocalAssessments] = useState<CourseAssessment[]>([]);

  // Strict per-user Firestore state
  const [cloudCourses, setCloudCourses] = useState<CourseFolder[]>([]);
  const [cloudNotes, setCloudNotes] = useState<LectureNote[]>([]);
  const [cloudChats, setCloudChats] = useState<ChatSession[]>([]);
  const [cloudTodos, setCloudTodos] = useState<StudyTodoItem[]>([]);
  const [cloudFlashcards, setCloudFlashcards] = useState<Flashcard[]>([]);
  const [cloudAssessments, setCloudAssessments] = useState<CourseAssessment[]>([]);

  // Modals, Slide-Over Calculator & Shared Course Import
  const [calculatorOpen, setCalculatorOpen] = useState(false);
  const [chatDraftPrompt, setChatDraftPrompt] = useState<string | null>(null);
  const [guestPendingCounts, setGuestPendingCounts] = useState<{
    notes: number;
    todos: number;
    chats: number;
    flashcards: number;
    assessments: number;
  } | null>(null);
  const [importingGuest, setImportingGuest] = useState(false);
  const [uploadModalState, setUploadModalState] = useState<{
    open: boolean;
    defaultCourseCode?: string;
  }>({ open: false });
  const [readerNote, setReaderNote] = useState<LectureNote | null>(null);
  const [practiceState, setPracticeState] = useState<{
    note: LectureNote;
    mode: PracticeMode;
  } | null>(null);
  const [flashcardsModalState, setFlashcardsModalState] = useState<{
    open: boolean;
    courseCode?: string;
    note?: LectureNote | null;
  }>({ open: false });
  const [gradebookModalState, setGradebookModalState] = useState<{
    open: boolean;
    courseCode?: string;
  }>({ open: false });
  const [sharedImportBanner, setSharedImportBanner] = useState<string | null>(null);
  const [pendingShareToken, setPendingShareToken] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get('courseShare');
  });

  // Conversational AI Chat & Exam Cram state
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [chatAttachments, setChatAttachments] = useState<ChatAttachment[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [examCramMode, setExamCramMode] = useState(false);

  const courses = isCloudConnected ? cloudCourses : localCourses;
  const notes = isCloudConnected ? cloudNotes : localNotes;
  const chatSessions = useMemo(() => {
    if (!isCloudConnected) return localChats;
    const byId = new Map<string, ChatSession>();
    for (const c of localChats) byId.set(c.id, c);
    for (const c of cloudChats) {
      const existing = byId.get(c.id);
      if (
        !existing ||
        c.messages.length >= existing.messages.length ||
        c.updatedAtMs >= existing.updatedAtMs
      ) {
        byId.set(c.id, c);
      }
    }
    return Array.from(byId.values()).sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }, [isCloudConnected, cloudChats, localChats]);
  const todos = isCloudConnected ? cloudTodos : localTodos;
  const flashcards = isCloudConnected ? cloudFlashcards : localFlashcards;
  const assessments = isCloudConnected ? cloudAssessments : localAssessments;
  const autoSyncedLocalChatsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    purgeLegacyGlobalStorage();
  }, []);

  useEffect(() => {
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      console.error('Unhandled async rejection:', event.reason);
      event.preventDefault();
    };
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    return () => window.removeEventListener('unhandledrejection', onUnhandledRejection);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
      window.localStorage.setItem('klasvault_theme', 'dark');
    } else {
      root.classList.remove('dark');
      window.localStorage.setItem('klasvault_theme', 'light');
    }
  }, [darkMode]);

  // Persist scoped localStorage only when loadedForUidRef matches activeUserId
  useEffect(() => {
    if (loadedForUidRef.current !== activeUserId) return;
    saveUserCourses(activeUserId, localCourses);
  }, [activeUserId, localCourses]);

  useEffect(() => {
    if (loadedForUidRef.current !== activeUserId) return;
    saveUserNotes(activeUserId, localNotes);
  }, [activeUserId, localNotes]);

  useEffect(() => {
    if (loadedForUidRef.current !== activeUserId) return;
    saveUserChats(activeUserId, localChats);
  }, [activeUserId, localChats]);

  useEffect(() => {
    if (loadedForUidRef.current !== activeUserId) return;
    saveUserQuizResults(activeUserId, localQuizResults);
  }, [activeUserId, localQuizResults]);

  useEffect(() => {
    if (loadedForUidRef.current !== activeUserId) return;
    saveUserTodos(activeUserId, localTodos);
  }, [activeUserId, localTodos]);

  useEffect(() => {
    if (loadedForUidRef.current !== activeUserId) return;
    saveUserFlashcards(activeUserId, localFlashcards);
  }, [activeUserId, localFlashcards]);

  useEffect(() => {
    if (loadedForUidRef.current !== activeUserId) return;
    saveUserAssessments(activeUserId, localAssessments);
  }, [activeUserId, localAssessments]);

  // Immediately wipe all cached React state on sign-out or account switch
  const resetWorkspaceState = useCallback(() => {
    setLocalCourses([]);
    setLocalNotes([]);
    setLocalChats([]);
    setLocalQuizResults([]);
    setLocalTodos([]);
    setLocalFlashcards([]);
    setLocalAssessments([]);
    setCloudCourses([]);
    setCloudNotes([]);
    setCloudChats([]);
    setCloudTodos([]);
    setCloudFlashcards([]);
    setCloudAssessments([]);
    setChatMessages([]);
    setChatAttachments([]);
    setActiveChatId(null);
    setChatDraftPrompt(null);
    setExamCramMode(false);
    setReaderNote(null);
    setPracticeState(null);
    setFlashcardsModalState({ open: false });
    setGradebookModalState({ open: false });
    setLibraryFilter('all');
    setSharedImportBanner(null);
    setGuestPendingCounts(null);
    setAuthError(null);
    setUploadModalState({ open: false });
    autoSyncedLocalChatsRef.current.clear();
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (currentUser) => {
      const nextUid = currentUser && currentUser.emailVerified ? currentUser.uid : 'guest';

      // Clear all in-memory state before loading the new user's scoped namespace
      loadedForUidRef.current = null;
      resetWorkspaceState();
      setAvatarFailed(false);
      setProfileReadyUid(null);
      setUser(currentUser);
      setAuthReady(true);

      const scoped = loadUserScopedLibrary(nextUid);
      loadedForUidRef.current = nextUid;
      setLocalCourses(scoped.courses);
      setLocalNotes(scoped.notes);
      setLocalChats(scoped.chats);
      setLocalQuizResults(scoped.quizResults);
      setLocalTodos(scoped.todos);
      setLocalFlashcards(scoped.flashcards);
      setLocalAssessments(scoped.assessments);

      if (currentUser && currentUser.emailVerified) {
        const guestScoped = loadUserScopedLibrary('guest');
        if (
          guestScoped.notes.length > 0 ||
          guestScoped.todos.length > 0 ||
          guestScoped.chats.length > 0 ||
          guestScoped.flashcards.length > 0 ||
          guestScoped.assessments.length > 0
        ) {
          setGuestPendingCounts({
            notes: guestScoped.notes.length,
            todos: guestScoped.todos.length,
            chats: guestScoped.chats.length,
            flashcards: guestScoped.flashcards.length,
            assessments: guestScoped.assessments.length,
          });
        }
        void ensureUserProfile(currentUser)
          .then(() => {
            setProfileReadyUid(currentUser.uid);
          })
          .catch((err) => {
            console.warn('Cloud profile sync warning:', err);
            setAuthError(
              'Unable to finish connecting your cloud profile. Check your connection and try again.'
            );
          });
      }
    });
    return () => unsub();
  }, [resetWorkspaceState]);

  // Strict per-user Firestore listeners under users/{userId}/courses, notes, and chats
  useEffect(() => {
    if (!authReady || !user || !user.emailVerified) return;

    const uid = user.uid;
    const coursesQuery = query(
      collection(db, 'users', uid, 'courses'),
      where('ownerId', '==', uid)
    );
    const notesQuery = query(
      collection(db, 'users', uid, 'notes'),
      where('ownerId', '==', uid)
    );
    const chatsQuery = query(
      collection(db, 'users', uid, 'chats'),
      where('ownerId', '==', uid)
    );
    const todosQuery = query(
      collection(db, 'users', uid, 'todos'),
      where('ownerId', '==', uid)
    );
    const flashcardsQuery = query(
      collection(db, 'users', uid, 'flashcards'),
      where('ownerId', '==', uid)
    );
    const assessmentsQuery = query(
      collection(db, 'users', uid, 'assessments'),
      where('ownerId', '==', uid)
    );

    const unsubCourses = onSnapshot(
      coursesQuery,
      (snapshot) => {
        const list: CourseFolder[] = snapshot.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            ownerId: String(data.ownerId || uid),
            visibility: data.visibility === 'study_group' ? 'study_group' : 'private',
            studyGroupId: typeof data.studyGroupId === 'string' ? data.studyGroupId : undefined,
            code: String(data.code || 'GENERAL'),
            name: String(data.name || ''),
            color: String(data.color || '#2563EB'),
            createdAtMs: data.createdAt?.toMillis ? data.createdAt.toMillis() : Date.now(),
            updatedAtMs: data.updatedAt?.toMillis ? data.updatedAt.toMillis() : Date.now(),
          };
        });
        list.sort((a, b) => a.code.localeCompare(b.code));
        setCloudCourses(list);
      },
      (error) => handleFirestoreError(error, OperationType.LIST, `users/${uid}/courses`)
    );

    const unsubNotes = onSnapshot(
      notesQuery,
      (snapshot) => {
        const list: LectureNote[] = snapshot.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            ownerId: String(data.ownerId || uid),
            visibility: data.visibility === 'study_group' ? 'study_group' : 'private',
            studyGroupId: typeof data.studyGroupId === 'string' ? data.studyGroupId : undefined,
            courseCode: String(data.courseCode || 'GENERAL'),
            title: String(data.title || 'Lecture Note'),
            fileName: String(data.fileName || 'note.txt'),
            mimeType: String(data.mimeType || 'text/plain'),
            fileSize: Number(data.fileSize || 0),
            contentText: String(data.contentText || ''),
            personalNotes: typeof data.personalNotes === 'string' ? data.personalNotes : undefined,
            topics: Array.isArray(data.topics) ? data.topics.map(String) : [],
            mastered: typeof data.mastered === 'boolean' ? data.mastered : undefined,
            masteredAtMs: typeof data.masteredAtMs === 'number' ? data.masteredAtMs : undefined,
            lastQuizScore: typeof data.lastQuizScore === 'number' ? data.lastQuizScore : undefined,
            lastQuizTotal: typeof data.lastQuizTotal === 'number' ? data.lastQuizTotal : undefined,
            storagePath: typeof data.storagePath === 'string' ? data.storagePath : undefined,
            fileChunkCount: typeof data.fileChunkCount === 'number' ? data.fileChunkCount : undefined,
            createdAtMs: data.createdAt?.toMillis ? data.createdAt.toMillis() : Date.now(),
            updatedAtMs: data.updatedAt?.toMillis ? data.updatedAt.toMillis() : Date.now(),
          };
        });
        list.sort((a, b) => b.createdAtMs - a.createdAtMs);
        setCloudNotes(list);
      },
      (error) => handleFirestoreError(error, OperationType.LIST, `users/${uid}/notes`)
    );

    const unsubChats = onSnapshot(
      chatsQuery,
      (snapshot) => {
        const list: ChatSession[] = snapshot.docs.map((d) => {
          const data = d.data();
          const msgs: ChatMessage[] = Array.isArray(data.messages)
            ? data.messages.map((m: Record<string, unknown>, idx: number) => ({
                id: typeof m.id === 'string' ? m.id : `m_${idx}`,
                role: m.role === 'assistant' ? 'assistant' : 'user',
                text: String(m.text || ''),
                createdAtMs:
                  typeof m.createdAtMs === 'number' ? m.createdAtMs : Date.now(),
              }))
            : [];
          return {
            id: d.id,
            ownerId: String(data.ownerId || uid),
            visibility: data.visibility === 'study_group' ? 'study_group' : 'private',
            title: String(data.title || 'Study Chat'),
            examCramMode: Boolean(data.examCramMode),
            attachmentNoteIds: Array.isArray(data.attachmentNoteIds)
              ? data.attachmentNoteIds.map(String)
              : [],
            messages: msgs,
            createdAtMs: data.createdAt?.toMillis ? data.createdAt.toMillis() : Date.now(),
            updatedAtMs: data.updatedAt?.toMillis ? data.updatedAt.toMillis() : Date.now(),
          };
        });
        list.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
        setCloudChats(list);
      },
      (error) => handleFirestoreError(error, OperationType.LIST, `users/${uid}/chats`)
    );

    const unsubTodos = onSnapshot(
      todosQuery,
      (snapshot) => {
        const list: StudyTodoItem[] = snapshot.docs.map((d) => {
          const data = d.data();
          const slot = data.timeSlot;
          const timeSlot: TodoTimeSlot =
            slot === 'morning' || slot === 'afternoon' || slot === 'evening' || slot === 'anytime'
              ? slot
              : 'anytime';
          const prio = data.priority;
          const priority: TodoPriority =
            prio === 'high' || prio === 'medium' || prio === 'low' ? prio : 'medium';

          return {
            id: d.id,
            ownerId: String(data.ownerId || uid),
            visibility: data.visibility === 'study_group' ? 'study_group' : 'private',
            studyGroupId: typeof data.studyGroupId === 'string' ? data.studyGroupId : undefined,
            title: String(data.title || 'Study task'),
            notes: typeof data.notes === 'string' ? data.notes : undefined,
            courseCode: typeof data.courseCode === 'string' ? data.courseCode : undefined,
            noteId: typeof data.noteId === 'string' ? data.noteId : undefined,
            noteTitle: typeof data.noteTitle === 'string' ? data.noteTitle : undefined,
            scheduledDate:
              typeof data.scheduledDate === 'string' ? data.scheduledDate : getTodayDateKey(),
            timeSlot,
            startTime: typeof data.startTime === 'string' ? data.startTime : undefined,
            durationMinutes: Number(data.durationMinutes || 30),
            priority,
            completed: Boolean(data.completed),
            completedAtMs:
              typeof data.completedAtMs === 'number' && data.completedAtMs > 0
                ? data.completedAtMs
                : undefined,
            createdAtMs: data.createdAt?.toMillis ? data.createdAt.toMillis() : Date.now(),
            updatedAtMs: data.updatedAt?.toMillis ? data.updatedAt.toMillis() : Date.now(),
          };
        });
        list.sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || a.createdAtMs - b.createdAtMs);
        setCloudTodos(list);
      },
      (error) => handleFirestoreError(error, OperationType.LIST, `users/${uid}/todos`)
    );

    const unsubFlashcards = onSnapshot(
      flashcardsQuery,
      (snapshot) => {
        const list: Flashcard[] = snapshot.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            ownerId: String(data.ownerId || uid),
            courseCode: String(data.courseCode || 'GENERAL'),
            noteId: typeof data.noteId === 'string' ? data.noteId : undefined,
            noteTitle: typeof data.noteTitle === 'string' ? data.noteTitle : undefined,
            front: String(data.front || ''),
            back: String(data.back || ''),
            intervalDays: Number(data.intervalDays || 0),
            repetitions: Number(data.repetitions || 0),
            easeFactor: Number(data.easeFactor || 2.5),
            nextReviewAtMs: Number(data.nextReviewAtMs || Date.now()),
            lastReviewedAtMs:
              typeof data.lastReviewedAtMs === 'number' ? data.lastReviewedAtMs : undefined,
            createdAtMs: data.createdAt?.toMillis ? data.createdAt.toMillis() : Date.now(),
            updatedAtMs: data.updatedAt?.toMillis ? data.updatedAt.toMillis() : Date.now(),
          };
        });
        list.sort((a, b) => a.nextReviewAtMs - b.nextReviewAtMs);
        setCloudFlashcards(list);
      },
      (error) => handleFirestoreError(error, OperationType.LIST, `users/${uid}/flashcards`)
    );

    const unsubAssessments = onSnapshot(
      assessmentsQuery,
      (snapshot) => {
        const list: CourseAssessment[] = snapshot.docs.map((d) => {
          const data = d.data();
          const cat = data.category;
          const category: AssessmentCategory =
            cat === 'assignment' ||
            cat === 'quiz' ||
            cat === 'midterm' ||
            cat === 'final' ||
            cat === 'lab' ||
            cat === 'project'
              ? cat
              : 'assignment';
          return {
            id: d.id,
            ownerId: String(data.ownerId || uid),
            courseCode: String(data.courseCode || 'GENERAL'),
            title: String(data.title || 'Assessment'),
            category,
            weightPercent: Number(data.weightPercent || 10),
            scorePercent:
              typeof data.scorePercent === 'number' ? data.scorePercent : undefined,
            completed: Boolean(data.completed),
            dueDate: typeof data.dueDate === 'string' ? data.dueDate : undefined,
            createdAtMs: data.createdAt?.toMillis ? data.createdAt.toMillis() : Date.now(),
            updatedAtMs: data.updatedAt?.toMillis ? data.updatedAt.toMillis() : Date.now(),
          };
        });
        list.sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999'));
        setCloudAssessments(list);
      },
      (error) => handleFirestoreError(error, OperationType.LIST, `users/${uid}/assessments`)
    );

    return () => {
      unsubCourses();
      unsubNotes();
      unsubChats();
      unsubTodos();
      unsubFlashcards();
      unsubAssessments();
    };
  }, [authReady, user]);

  // Auto-sync any local chats saved under this signed-in account that aren't in Firestore yet
  useEffect(() => {
    if (!isCloudConnected || !user || profileReadyUid !== user.uid) return;
    const cloudById = new Map(cloudChats.map((c) => [c.id, c]));
    for (const localChat of localChats) {
      if (localChat.messages.length === 0) continue;
      if (autoSyncedLocalChatsRef.current.has(localChat.id)) continue;
      const remote = cloudById.get(localChat.id);
      if (!remote || remote.messages.length < localChat.messages.length) {
        autoSyncedLocalChatsRef.current.add(localChat.id);
        void saveCloudChatSession(user.uid, localChat).catch((err) => {
          console.warn('Auto-sync chat warning:', err);
        });
      }
    }
  }, [isCloudConnected, user, profileReadyUid, localChats, cloudChats]);

  // Live-sync active Study Chat conversation when updated from another device
  useEffect(() => {
    if (!isCloudConnected || !activeChatId) return;
    const isStreamingLocally = chatMessages.some(
      (m) => m.role === 'assistant' && m.text === ''
    );
    if (isStreamingLocally) return;

    const remote = cloudChats.find((s) => s.id === activeChatId);
    if (!remote || remote.messages.length === 0) return;

    const localLast = chatMessages[chatMessages.length - 1];
    const remoteLast = remote.messages[remote.messages.length - 1];
    if (
      remote.messages.length !== chatMessages.length ||
      remoteLast?.text !== localLast?.text
    ) {
      setChatMessages(hydrateSessionMessages(remote, notes));
      setExamCramMode(remote.examCramMode);
    }
  }, [isCloudConnected, activeChatId, cloudChats, chatMessages, notes]);

  // Explicit Course Rep 1-Link Share import scoped strictly to the active user
  useEffect(() => {
    if (!authReady || !pendingShareToken) return;
    if (isCloudConnected && user && profileReadyUid !== user.uid) return;

    const token = pendingShareToken;
    setPendingShareToken(null);

    void (async () => {
      try {
        const bundle = await decodeCourseShareToken(token);
        if (!bundle) {
          setAuthError('That shared course link was invalid or incomplete.');
          return;
        }

        const cleanCode = normalizeCourseCode(bundle.code);
        const now = Date.now();
        const ownerId = activeUserId;

        if (!courses.some((c) => c.code.toUpperCase() === cleanCode.toUpperCase())) {
          const courseId = generateId('course');
          const newCourse: CourseFolder = {
            id: courseId,
            ownerId,
            visibility: 'private',
            code: cleanCode,
            name: bundle.name || cleanCode,
            color: bundle.color || pickCourseColor(cleanCode),
            createdAtMs: now,
            updatedAtMs: now,
          };
          if (isCloudConnected && user) {
            await createCloudCourse(
              user.uid,
              newCourse.id,
              newCourse.code,
              newCourse.name,
              newCourse.color
            );
          } else {
            setLocalCourses((prev) =>
              [...prev, newCourse].sort((a, b) => a.code.localeCompare(b.code))
            );
          }
        }

        const existingKeys = new Set(
          notes
            .filter((n) => n.courseCode.toUpperCase() === cleanCode.toUpperCase())
            .map((n) => `${n.title.toLowerCase()}::${n.fileName.toLowerCase()}`)
        );

        let importedCount = 0;
        const notesToAdd: LectureNote[] = [];

        for (let i = 0; i < bundle.notes.length; i++) {
          const item = bundle.notes[i];
          const key = `${item.title.toLowerCase()}::${item.fileName.toLowerCase()}`;
          if (existingKeys.has(key)) continue;
          existingKeys.add(key);

          const noteId = generateId(`shared_${i}`);
          const newNote: LectureNote = {
            id: noteId,
            ownerId,
            visibility: 'private',
            courseCode: cleanCode,
            title: item.title,
            fileName: item.fileName,
            mimeType: item.mimeType || 'text/markdown',
            fileSize: item.fileSize,
            contentText: item.contentText,
            topics: sanitizeTopics(item.topics),
            createdAtMs: now - i * 1000,
            updatedAtMs: now - i * 1000,
          };

          await saveFileBlob(
            ownerId,
            noteId,
            new Blob([item.contentText || item.title], { type: 'text/markdown;charset=utf-8' }),
            item.contentText
          );

          if (isCloudConnected && user) {
            await createCloudNote(newNote, user.uid);
          } else {
            notesToAdd.push(newNote);
          }
          importedCount++;
        }

        if (notesToAdd.length > 0 && !isCloudConnected) {
          setLocalNotes((prev) => [...notesToAdd, ...prev]);
        }

        setActiveTab('library');
        setLibraryFilter(cleanCode);
        setSharedImportBanner(
          importedCount > 0
            ? `Imported ${cleanCode} (${importedCount} ${importedCount === 1 ? 'note' : 'notes'}) into your private vault.`
            : `Opened ${cleanCode} course folder.`
        );
      } catch (err) {
        console.warn('Shared course import error:', err);
        setAuthError(
          err instanceof Error
            ? err.message
            : 'Unable to import this shared course right now. Please try again.'
        );
      } finally {
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete('courseShare');
        window.history.replaceState({}, '', cleanUrl.toString());
      }
    })();
  }, [authReady, pendingShareToken, isCloudConnected, user, profileReadyUid, activeUserId, courses, notes]);

  const handlePublishNote = async (payload: {
    file: File;
    courseCode: string;
    title: string;
    topics: string[];
    contentText: string;
  }) => {
    const cleanCode = normalizeCourseCode(payload.courseCode);
    const now = Date.now();
    const noteId = generateId('note');
    const ownerId = activeUserId;

    if (isCloudConnected && user && profileReadyUid !== user.uid) {
      await ensureUserProfile(user);
      setProfileReadyUid(user.uid);
    }

    await saveFileBlob(ownerId, noteId, payload.file, payload.contentText);

    const existingCourse = courses.find(
      (c) => c.code.toUpperCase() === cleanCode.toUpperCase()
    );

    if (!existingCourse) {
      const courseId = generateId('course');
      const color = pickCourseColor(cleanCode);
      const newCourse: CourseFolder = {
        id: courseId,
        ownerId,
        visibility: 'private',
        code: cleanCode,
        name: cleanCode,
        color,
        createdAtMs: now,
        updatedAtMs: now,
      };
      if (isCloudConnected && user) {
        await createCloudCourse(user.uid, courseId, cleanCode, cleanCode, color);
      } else {
        setLocalCourses((prev) => [...prev, newCourse].sort((a, b) => a.code.localeCompare(b.code)));
      }
    }

    const newNote: LectureNote = {
      id: noteId,
      ownerId,
      visibility: 'private',
      courseCode: cleanCode,
      title: payload.title,
      fileName: payload.file.name,
      mimeType: payload.file.type || 'application/octet-stream',
      fileSize: payload.file.size,
      contentText: payload.contentText,
      topics: sanitizeTopics(payload.topics),
      createdAtMs: now,
      updatedAtMs: now,
    };

    if (isCloudConnected && user) {
      await createCloudNote(newNote, user.uid);
      const syncResult = await uploadCloudNoteFile(user.uid, newNote, payload.file);
      if (syncResult === 'failed') {
        setSharedImportBanner(
          'Saved note text to your cloud account, but the original file exceeded cloud sync limits.'
        );
      }
    } else {
      setLocalNotes((prev) => [newNote, ...prev]);
    }
  };

  const handleUpdateNote = async (
    note: LectureNote,
    patch: {
      courseCode: string;
      title: string;
      contentText: string;
      personalNotes: string;
      topics: string[];
    }
  ) => {
    const cleanCode = normalizeCourseCode(patch.courseCode);
    const now = Date.now();

    if (isCloudConnected && user && profileReadyUid !== user.uid) {
      await ensureUserProfile(user);
      setProfileReadyUid(user.uid);
    }

    const existingCourse = courses.find(
      (c) => c.code.toUpperCase() === cleanCode.toUpperCase()
    );
    if (!existingCourse) {
      const courseId = generateId('course');
      const color = pickCourseColor(cleanCode);
      const newCourse: CourseFolder = {
        id: courseId,
        ownerId: activeUserId,
        visibility: 'private',
        code: cleanCode,
        name: cleanCode,
        color,
        createdAtMs: now,
        updatedAtMs: now,
      };
      if (isCloudConnected && user) {
        await createCloudCourse(user.uid, courseId, cleanCode, cleanCode, color);
      } else {
        setLocalCourses((prev) =>
          [...prev, newCourse].sort((a, b) => a.code.localeCompare(b.code))
        );
      }
    }

    const updatedNote: LectureNote = {
      ...note,
      courseCode: cleanCode,
      title: patch.title.trim() || note.title,
      contentText: patch.contentText,
      personalNotes: patch.personalNotes,
      topics: sanitizeTopics(patch.topics),
      updatedAtMs: now,
    };

    if (isCloudConnected && user) {
      await updateCloudNote(user.uid, note.id, {
        ...patch,
        courseCode: cleanCode,
      });
    } else {
      setLocalNotes((prev) => prev.map((n) => (n.id === note.id ? updatedNote : n)));
    }

    setReaderNote((prev) => (prev && prev.id === note.id ? updatedNote : prev));
    setChatAttachments((prev) =>
      prev.map((att) =>
        att.id === note.id
          ? {
              ...att,
              courseCode: updatedNote.courseCode,
              title: updatedNote.title,
              contentText: updatedNote.contentText,
            }
          : att
      )
    );
  };

  const handleDeleteNote = async (note: LectureNote) => {
    try {
      if (isCloudConnected && user) {
        await deleteCloudNote(user.uid, note);
      } else {
        setLocalNotes((prev) => prev.filter((n) => n.id !== note.id));
      }
      await deleteFileBlob(activeUserId, note.id);
      setChatAttachments((prev) => prev.filter((a) => a.id !== note.id));
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Unable to delete this note right now.'
      );
      throw err;
    }
  };

  const handleMasterNote = useCallback(
    (note: LectureNote, score: number, total: number) => {
      const now = Date.now();
      const passed = total > 0 && score / total >= 0.6;
      const quizRecord: QuizResultRecord = {
        id: generateId('quiz'),
        ownerId: activeUserId,
        noteId: note.id,
        courseCode: note.courseCode,
        score,
        total,
        completedAtMs: now,
      };
      setLocalQuizResults((prev) => [quizRecord, ...prev]);

      setLocalNotes((prev) =>
        prev.map((n) =>
          n.id === note.id
            ? {
                ...n,
                mastered: n.mastered || passed,
                masteredAtMs: passed ? now : n.masteredAtMs,
                lastQuizScore: score,
                lastQuizTotal: total,
                updatedAtMs: now,
              }
            : n
        )
      );
      setReaderNote((prev) =>
        prev && prev.id === note.id
          ? {
              ...prev,
              mastered: prev.mastered || passed,
              masteredAtMs: passed ? now : prev.masteredAtMs,
              lastQuizScore: score,
              lastQuizTotal: total,
            }
          : prev
      );
      setPracticeState((prev) =>
        prev && prev.note.id === note.id
          ? {
              ...prev,
              note: {
                ...prev.note,
                mastered: prev.note.mastered || passed,
                masteredAtMs: passed ? now : prev.note.masteredAtMs,
                lastQuizScore: score,
                lastQuizTotal: total,
              },
            }
          : prev
      );
      if (passed && isCloudConnected && user) {
        void markCloudNoteMastered(user.uid, note.id, score, total).catch((err) => {
          console.warn('Mastery sync warning:', err);
          setAuthError('Quiz saved on this device, but cloud mastery sync failed.');
        });
      }
    },
    [activeUserId, isCloudConnected, user]
  );

  const handlePersistChatTurn = useCallback(
    (nextMessages: ChatMessage[]) => {
      const now = Date.now();
      const sessionId = activeChatId || generateId('chat');
      if (!activeChatId) setActiveChatId(sessionId);

      const firstUserText = nextMessages.find((m) => m.role === 'user')?.text || 'Study Chat';
      const title = firstUserText.slice(0, 72) || 'Study Chat';
      const attachmentNoteIds = chatAttachments
        .filter((a) => a.source === 'library')
        .map((a) => a.id);

      const existing = chatSessions.find((s) => s.id === sessionId);
      const session: ChatSession = {
        id: sessionId,
        ownerId: activeUserId,
        visibility: 'private',
        title: existing?.title || title,
        examCramMode: examCramMode || chatAttachments.length > 1,
        attachmentNoteIds,
        messages: nextMessages,
        createdAtMs: existing?.createdAtMs || now,
        updatedAtMs: now,
      };

      setLocalChats((prev) => {
        const filtered = prev.filter((s) => s.id !== sessionId);
        return [session, ...filtered];
      });

      if (isCloudConnected && user) {
        void (async () => {
          try {
            if (profileReadyUid !== user.uid) {
              await ensureUserProfile(user);
              setProfileReadyUid(user.uid);
            }
            await saveCloudChatSession(user.uid, session);
          } catch (err) {
            console.warn('Cloud chat save error:', err);
            setAuthError(
              'Your chat was saved on this device, but cloud sync could not complete. Check your connection and try another message.'
            );
          }
        })();
      }
    },
    [
      activeChatId,
      activeUserId,
      chatAttachments,
      chatSessions,
      examCramMode,
      isCloudConnected,
      profileReadyUid,
      user,
    ]
  );

  const handleSelectChatSession = useCallback(
    (session: ChatSession) => {
      setActiveChatId(session.id);
      setChatMessages(hydrateSessionMessages(session, notes));
      setExamCramMode(session.examCramMode);
      const matchedAttachments: ChatAttachment[] = [];
      for (const noteId of session.attachmentNoteIds) {
        const found = notes.find((n) => n.id === noteId);
        if (found) {
          matchedAttachments.push({
            id: found.id,
            title: found.title,
            courseCode: found.courseCode,
            fileName: found.fileName,
            mimeType: found.mimeType,
            fileSize: found.fileSize,
            contentText: found.contentText,
            source: 'library',
          });
        }
      }
      setChatAttachments(matchedAttachments);
    },
    [notes]
  );

  const handleDeleteChatSession = useCallback(
    (chatId: string) => {
      if (activeChatId === chatId) {
        setActiveChatId(null);
        setChatMessages([]);
      }
      setLocalChats((prev) => prev.filter((s) => s.id !== chatId));
      if (isCloudConnected && user) {
        void deleteCloudChatSession(user.uid, chatId).catch((err) => {
          console.warn('Delete chat sync warning:', err);
          setAuthError('Removed chat on this device, but cloud deletion could not complete.');
        });
      }
    },
    [activeChatId, isCloudConnected, user]
  );

  const handleNewChatSession = useCallback(() => {
    setActiveChatId(null);
    setChatMessages([]);
  }, []);

  const handleAttachLibraryNote = useCallback(
    async (note: LectureNote) => {
      let base64Data: string | undefined;
      if (!note.contentText || note.contentText.trim().length < 20) {
        try {
          const blob = await resolveNoteBlob(activeUserId, isCloudConnected, note);
          if (blob) {
            base64Data = await readBlobAsBase64(blob);
          }
        } catch (err) {
          console.warn('Attach library note warning:', err);
          setAuthError('Unable to read the original file for this note. Attaching its text summary instead.');
        }
      }

      setChatAttachments((prev) => {
        if (prev.some((a) => a.id === note.id)) return prev;
        return [
          ...prev,
          {
            id: note.id,
            title: note.title,
            courseCode: note.courseCode,
            fileName: note.fileName,
            mimeType: note.mimeType,
            fileSize: note.fileSize,
            contentText: note.contentText,
            base64Data,
            source: 'library',
          },
        ];
      });
    },
    [activeUserId, isCloudConnected]
  );

  const handleAttachCourseFolder = useCallback(
    async (courseCode: string) => {
      const matching = notes.filter(
        (n) => n.courseCode.toUpperCase() === courseCode.toUpperCase()
      );
      for (const note of matching) {
        await handleAttachLibraryNote(note);
      }
      setExamCramMode(true);
    },
    [notes, handleAttachLibraryNote]
  );

  const handleExamCramCourse = useCallback(
    async (courseCode: string) => {
      await handleAttachCourseFolder(courseCode);
      setActiveTab('chat');
    },
    [handleAttachCourseFolder]
  );

  const handleAskAIWithNote = useCallback(
    async (note: LectureNote) => {
      await handleAttachLibraryNote(note);
      setActiveTab('chat');
    },
    [handleAttachLibraryNote]
  );

  const handleAttachDeviceFiles = useCallback(async (files: FileList | File[]) => {
    const fileArray = Array.from(files);
    for (const file of fileArray) {
      try {
        const attId = generateId('device');
        let contentText: string | undefined;
        let base64Data: string | undefined;

        if (isPlainTextFile(file)) {
          contentText = await file.text();
        } else {
          base64Data = await readBlobAsBase64(file);
        }

        setChatAttachments((prev) => [
          ...prev,
          {
            id: attId,
            title: file.name.replace(/\.[^/.]+$/, '') || file.name,
            courseCode: 'Uploaded',
            fileName: file.name,
            mimeType: file.type || 'application/octet-stream',
            fileSize: file.size,
            contentText,
            base64Data,
            source: 'device',
          },
        ]);
      } catch (err) {
        console.warn('Attach device file warning:', err);
        setAuthError(`Could not read "${file.name}". Please check the file and try again.`);
      }
    }
  }, []);

  const handleAddTodo = useCallback(
    async (payload: {
      title: string;
      notes?: string;
      courseCode?: string;
      noteId?: string;
      noteTitle?: string;
      scheduledDate: string;
      timeSlot: TodoTimeSlot;
      startTime?: string;
      durationMinutes: number;
      priority: TodoPriority;
    }) => {
      const now = Date.now();
      const newTodo: StudyTodoItem = {
        id: generateId('todo'),
        ownerId: activeUserId,
        visibility: 'private',
        title: payload.title.trim() || 'Study task',
        notes: payload.notes?.trim() || undefined,
        courseCode: payload.courseCode ? normalizeCourseCode(payload.courseCode) : undefined,
        noteId: payload.noteId || undefined,
        noteTitle: payload.noteTitle || undefined,
        scheduledDate: payload.scheduledDate || getTodayDateKey(),
        timeSlot: payload.timeSlot || 'anytime',
        startTime: payload.startTime?.trim() || undefined,
        durationMinutes: Math.max(5, Math.min(480, Math.round(payload.durationMinutes || 30))),
        priority: payload.priority || 'medium',
        completed: false,
        createdAtMs: now,
        updatedAtMs: now,
      };

      if (isCloudConnected && user) {
        if (profileReadyUid !== user.uid) {
          await ensureUserProfile(user);
          setProfileReadyUid(user.uid);
        }
        await createCloudTodo(user.uid, newTodo);
      } else {
        setLocalTodos((prev) => [...prev, newTodo]);
      }
    },
    [activeUserId, isCloudConnected, profileReadyUid, user]
  );

  const handleAddMultipleTodos = useCallback(
    async (
      items: Array<{
        title: string;
        notes?: string;
        courseCode?: string;
        noteId?: string;
        noteTitle?: string;
        scheduledDate: string;
        timeSlot: TodoTimeSlot;
        durationMinutes: number;
        priority: TodoPriority;
      }>
    ) => {
      if (items.length === 0) return;
      const now = Date.now();

      if (isCloudConnected && user) {
        if (profileReadyUid !== user.uid) {
          await ensureUserProfile(user);
          setProfileReadyUid(user.uid);
        }
        await Promise.all(
          items.map((payload, idx) =>
            createCloudTodo(user.uid, {
              id: generateId(`plan_${idx}`),
              ownerId: user.uid,
              visibility: 'private',
              title: payload.title.trim() || 'Study task',
              notes: payload.notes?.trim() || undefined,
              courseCode: payload.courseCode ? normalizeCourseCode(payload.courseCode) : undefined,
              noteId: payload.noteId || undefined,
              noteTitle: payload.noteTitle || undefined,
              scheduledDate: payload.scheduledDate || getTodayDateKey(),
              timeSlot: payload.timeSlot || 'anytime',
              durationMinutes: Math.max(5, Math.min(480, Math.round(payload.durationMinutes || 30))),
              priority: payload.priority || 'medium',
              completed: false,
              createdAtMs: now + idx,
              updatedAtMs: now + idx,
            })
          )
        );
      } else {
        const created: StudyTodoItem[] = items.map((payload, idx) => ({
          id: generateId(`plan_${idx}`),
          ownerId: activeUserId,
          visibility: 'private',
          title: payload.title.trim() || 'Study task',
          notes: payload.notes?.trim() || undefined,
          courseCode: payload.courseCode ? normalizeCourseCode(payload.courseCode) : undefined,
          noteId: payload.noteId || undefined,
          noteTitle: payload.noteTitle || undefined,
          scheduledDate: payload.scheduledDate || getTodayDateKey(),
          timeSlot: payload.timeSlot || 'anytime',
          durationMinutes: Math.max(5, Math.min(480, Math.round(payload.durationMinutes || 30))),
          priority: payload.priority || 'medium',
          completed: false,
          createdAtMs: now + idx,
          updatedAtMs: now + idx,
        }));
        setLocalTodos((prev) => [...prev, ...created]);
      }
    },
    [activeUserId, isCloudConnected, profileReadyUid, user]
  );

  const handleToggleTodo = useCallback(
    async (todo: StudyTodoItem) => {
      const nextCompleted = !todo.completed;
      const now = Date.now();
      if (isCloudConnected && user) {
        await toggleCloudTodo(user.uid, todo.id, nextCompleted);
      } else {
        setLocalTodos((prev) =>
          prev.map((t) =>
            t.id === todo.id
              ? {
                  ...t,
                  completed: nextCompleted,
                  completedAtMs: nextCompleted ? now : undefined,
                  updatedAtMs: now,
                }
              : t
          )
        );
      }
    },
    [isCloudConnected, user]
  );

  const handleDeleteTodo = useCallback(
    async (todo: StudyTodoItem) => {
      if (isCloudConnected && user) {
        await deleteCloudTodo(user.uid, todo.id);
      } else {
        setLocalTodos((prev) => prev.filter((t) => t.id !== todo.id));
      }
    },
    [isCloudConnected, user]
  );

  const handleCreateFlashcard = useCallback(
    async (payload: {
      courseCode: string;
      noteId?: string;
      noteTitle?: string;
      front: string;
      back: string;
    }) => {
      const now = Date.now();
      const card: Flashcard = {
        id: generateId('card'),
        ownerId: activeUserId,
        courseCode: normalizeCourseCode(payload.courseCode),
        noteId: payload.noteId || undefined,
        noteTitle: payload.noteTitle || undefined,
        front: payload.front.trim().slice(0, VAULT_LIMITS.FLASHCARD_FRONT_MAX) || 'Question',
        back: payload.back.trim().slice(0, VAULT_LIMITS.FLASHCARD_BACK_MAX) || 'Answer',
        intervalDays: 0,
        repetitions: 0,
        easeFactor: 2.5,
        nextReviewAtMs: now,
        createdAtMs: now,
        updatedAtMs: now,
      };
      if (isCloudConnected && user) {
        if (profileReadyUid !== user.uid) {
          await ensureUserProfile(user);
          setProfileReadyUid(user.uid);
        }
        await createCloudFlashcard(user.uid, card);
      } else {
        setLocalFlashcards((prev) => [card, ...prev]);
      }
    },
    [activeUserId, isCloudConnected, profileReadyUid, user]
  );

  const handleReviewFlashcard = useCallback(
    async (card: Flashcard, rating: FlashcardRating) => {
      const next = computeNextSm2Schedule(card, rating);
      if (isCloudConnected && user) {
        await reviewCloudFlashcard(user.uid, card.id, next);
      } else {
        setLocalFlashcards((prev) =>
          prev.map((c) =>
            c.id === card.id
              ? {
                  ...c,
                  ...next,
                  updatedAtMs: Date.now(),
                }
              : c
          )
        );
      }
    },
    [isCloudConnected, user]
  );

  const handleDeleteFlashcard = useCallback(
    async (card: Flashcard) => {
      if (isCloudConnected && user) {
        await deleteCloudFlashcard(user.uid, card.id);
      } else {
        setLocalFlashcards((prev) => prev.filter((c) => c.id !== card.id));
      }
    },
    [isCloudConnected, user]
  );

  const handleAddAssessment = useCallback(
    async (payload: {
      courseCode: string;
      title: string;
      category: AssessmentCategory;
      weightPercent: number;
      scorePercent?: number;
      completed: boolean;
      dueDate?: string;
    }) => {
      const now = Date.now();
      const item: CourseAssessment = {
        id: generateId('assess'),
        ownerId: activeUserId,
        courseCode: normalizeCourseCode(payload.courseCode),
        title: payload.title.trim().slice(0, VAULT_LIMITS.ASSESSMENT_TITLE_MAX) || 'Assessment',
        category: payload.category,
        weightPercent: Math.max(0.5, Math.min(100, Number(payload.weightPercent || 10))),
        scorePercent:
          typeof payload.scorePercent === 'number' && Number.isFinite(payload.scorePercent)
            ? Math.max(0, Math.min(100, payload.scorePercent))
            : undefined,
        completed: Boolean(payload.completed),
        dueDate: payload.dueDate || undefined,
        createdAtMs: now,
        updatedAtMs: now,
      };
      if (isCloudConnected && user) {
        if (profileReadyUid !== user.uid) {
          await ensureUserProfile(user);
          setProfileReadyUid(user.uid);
        }
        await createCloudAssessment(user.uid, item);
      } else {
        setLocalAssessments((prev) => [...prev, item]);
      }
    },
    [activeUserId, isCloudConnected, profileReadyUid, user]
  );

  const handleUpdateAssessment = useCallback(
    async (assessment: CourseAssessment) => {
      const updated: CourseAssessment = {
        ...assessment,
        updatedAtMs: Date.now(),
      };
      if (isCloudConnected && user) {
        await updateCloudAssessment(user.uid, updated);
      } else {
        setLocalAssessments((prev) =>
          prev.map((a) => (a.id === updated.id ? updated : a))
        );
      }
    },
    [isCloudConnected, user]
  );

  const handleDeleteAssessment = useCallback(
    async (assessment: CourseAssessment) => {
      if (isCloudConnected && user) {
        await deleteCloudAssessment(user.uid, assessment.id);
      } else {
        setLocalAssessments((prev) => prev.filter((a) => a.id !== assessment.id));
      }
    },
    [isCloudConnected, user]
  );

  const handleSaveAiResponseAsNote = useCallback(
    async (assistantText: string, attachments: ChatAttachment[]) => {
      const firstCourse = attachments.find(
        (a) => a.courseCode && a.courseCode !== 'Uploaded'
      )?.courseCode;
      const courseCode = normalizeCourseCode(firstCourse || 'STUDY');
      const firstHeadingLine =
        assistantText
          .split('\n')
          .map((l) => l.replace(/^#+\s*/, '').replace(/\*\*/g, '').trim())
          .find((l) => l.length > 3) || 'Saved AI Study Note';
      const title = firstHeadingLine.slice(0, 72);
      const safeFileBase =
        title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 48) || 'study-note';
      const file = new File([assistantText], `${safeFileBase}.md`, {
        type: 'text/markdown;charset=utf-8',
      });

      await handlePublishNote({
        file,
        courseCode,
        title,
        topics: ['Study Note'],
        contentText: assistantText,
      });
    },
    [handlePublishNote]
  );

  const handleCreateFlashcardFromResponse = useCallback(
    async (questionText: string, answerText: string, attachments: ChatAttachment[]) => {
      const firstLib = attachments.find((a) => a.source === 'library');
      const courseCode = normalizeCourseCode(
        firstLib?.courseCode ||
          attachments.find((a) => a.courseCode && a.courseCode !== 'Uploaded')?.courseCode ||
          'STUDY'
      );
      const cleanFront = (questionText || 'Key concept from Study Chat')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, VAULT_LIMITS.FLASHCARD_FRONT_MAX);
      const cleanBack = answerText
        .replace(/^#+\s*/gm, '')
        .trim()
        .slice(0, VAULT_LIMITS.FLASHCARD_BACK_MAX);

      await handleCreateFlashcard({
        courseCode,
        noteId: firstLib?.id,
        noteTitle: firstLib?.title,
        front: cleanFront,
        back: cleanBack,
      });
    },
    [handleCreateFlashcard]
  );

  const handleAskTutorFromCalculator = useCallback((questionText: string) => {
    setChatDraftPrompt(questionText);
    setCalculatorOpen(false);
    setActiveTab('chat');
  }, []);

  const handleImportGuestToCloud = useCallback(async () => {
    if (!isCloudConnected || !user || importingGuest) return;
    setImportingGuest(true);
    try {
      if (profileReadyUid !== user.uid) {
        await ensureUserProfile(user);
        setProfileReadyUid(user.uid);
      }
      const guestScoped = loadUserScopedLibrary('guest');
      const noteIdMap = new Map<string, string>();

      for (const course of guestScoped.courses) {
        const cleanCode = normalizeCourseCode(course.code);
        if (!courses.some((c) => c.code.toUpperCase() === cleanCode.toUpperCase())) {
          await createCloudCourse(
            user.uid,
            generateId('course'),
            cleanCode,
            course.name || cleanCode,
            course.color || pickCourseColor(cleanCode)
          );
        }
      }
      for (const note of guestScoped.notes) {
        const migratedId = generateId('note');
        noteIdMap.set(note.id, migratedId);
        const migratedNote: LectureNote = {
          ...note,
          id: migratedId,
          ownerId: user.uid,
          visibility: 'private',
        };
        const stored = await getFileBlob('guest', note.id);
        if (stored?.blob) {
          await saveFileBlob(user.uid, migratedId, stored.blob, note.contentText);
        }
        await createCloudNote(migratedNote, user.uid);
        if (stored?.blob) {
          await uploadCloudNoteFile(user.uid, migratedNote, stored.blob);
        }
        await deleteFileBlob('guest', note.id);
      }
      for (const chat of guestScoped.chats) {
        await saveCloudChatSession(user.uid, {
          ...chat,
          id: generateId('chat'),
          ownerId: user.uid,
          visibility: 'private',
          attachmentNoteIds: chat.attachmentNoteIds.map((id) => noteIdMap.get(id) || id),
        });
      }
      for (const card of guestScoped.flashcards) {
        await createCloudFlashcard(user.uid, {
          ...card,
          id: generateId('card'),
          ownerId: user.uid,
          noteId: card.noteId ? noteIdMap.get(card.noteId) || card.noteId : undefined,
        });
      }
      for (const assessment of guestScoped.assessments) {
        await createCloudAssessment(user.uid, {
          ...assessment,
          id: generateId('assess'),
          ownerId: user.uid,
        });
      }
      for (const todo of guestScoped.todos) {
        await createCloudTodo(user.uid, {
          ...todo,
          id: generateId('todo'),
          ownerId: user.uid,
          visibility: 'private',
          noteId: todo.noteId ? noteIdMap.get(todo.noteId) || todo.noteId : undefined,
        });
      }
      saveUserCourses('guest', []);
      saveUserNotes('guest', []);
      saveUserChats('guest', []);
      saveUserFlashcards('guest', []);
      saveUserAssessments('guest', []);
      saveUserTodos('guest', []);
      setGuestPendingCounts(null);
      setSharedImportBanner(
        'Moved your guest notes, AI chats, flashcards, grades, and tasks into your Google account.'
      );
    } catch (err) {
      console.warn('Guest import error:', err);
      setAuthError(
        err instanceof Error
          ? err.message
          : 'Unable to move all guest items to your Google account right now. Your guest items remain saved on this device.'
      );
    } finally {
      setImportingGuest(false);
    }
  }, [courses, importingGuest, isCloudConnected, profileReadyUid, user]);

  const handleDiscardGuestItems = useCallback(async () => {
    const guestScoped = loadUserScopedLibrary('guest');
    for (const note of guestScoped.notes) {
      await deleteFileBlob('guest', note.id);
    }
    saveUserCourses('guest', []);
    saveUserNotes('guest', []);
    saveUserChats('guest', []);
    saveUserFlashcards('guest', []);
    saveUserAssessments('guest', []);
    saveUserTodos('guest', []);
    setGuestPendingCounts(null);
  }, []);

  const handleConnectCloud = async () => {
    if (syncingAuth) return;
    setSyncingAuth(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code || '')
          : '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        // User intentionally closed or dismissed the sign-in window; no error needed.
        return;
      }
      if (code === 'auth/popup-blocked') {
        setAuthError(
          'Your browser blocked the Google sign-in window. Please allow pop-ups for this site and tap Sign In again.'
        );
      } else if (code === 'auth/unauthorized-domain') {
        setAuthError(
          'This site domain is not yet authorized for Google Sign-In in Firebase Authentication settings.'
        );
      } else {
        setAuthError('Unable to sign in with Google right now. Please try again in a moment.');
      }
    } finally {
      setSyncingAuth(false);
    }
  };

  const handleSignOut = async () => {
    loadedForUidRef.current = null;
    resetWorkspaceState();
    try {
      await signOut(auth);
    } catch {
      // Ignore transient sign-out errors after local state reset
    }
  };

  const courseColorMap = useMemo(
    () => new Map(courses.map((c) => [c.code.toUpperCase(), c.color])),
    [courses]
  );

  const todayPendingCount = useMemo(() => {
    const today = getTodayDateKey();
    return todos.filter((t) => !t.completed && t.scheduledDate <= today).length;
  }, [todos]);

  const userInitials = user
    ? (user.displayName || user.email || 'S')
        .split(/\s+/)
        .slice(0, 2)
        .map((s) => s[0]?.toUpperCase() || '')
        .join('')
    : '';

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-40 h-14 sm:h-16 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6">
        <div className="max-w-7xl mx-auto h-full flex items-center justify-between gap-6">
          {/* Zone 1: Brand */}
          <span className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 font-[family-name:var(--font-display)] whitespace-nowrap shrink-0">
            KlasVault
          </span>

          {/* Zone 2: Clean Single-Line Navigation (Desktop) */}
          <nav
            aria-label="Primary workspace tabs"
            className="hidden md:flex items-center h-full gap-6"
          >
            <button
              type="button"
              onClick={() => setActiveTab('library')}
              className={`inline-flex items-center gap-2 h-full border-b-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'library'
                  ? 'border-blue-600 text-slate-900 dark:text-slate-100'
                  : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <BookOpen className="w-4 h-4 shrink-0" />
              <span>Library</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('chat')}
              className={`inline-flex items-center gap-2 h-full border-b-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'chat'
                  ? 'border-blue-600 text-slate-900 dark:text-slate-100'
                  : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <MessageSquareText className="w-4 h-4 shrink-0" />
              <span>Study Chat</span>
              {chatAttachments.length > 0 && (
                <span className="text-xs font-mono tabular-nums text-blue-600 dark:text-blue-400">
                  ({chatAttachments.length})
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('planner')}
              className={`inline-flex items-center gap-2 h-full border-b-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'planner'
                  ? 'border-blue-600 text-slate-900 dark:text-slate-100'
                  : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <CalendarClock className="w-4 h-4 shrink-0" />
              <span>Study Planner</span>
              {todayPendingCount > 0 && (
                <span className="text-xs font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                  ({todayPendingCount})
                </span>
              )}
            </button>
          </nav>

          {/* Zone 3: Compact Tools & Account */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setCalculatorOpen((open) => !open)}
              aria-label="Open scientific calculator and math solver"
              title="Calculator & Math Solver"
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                calculatorOpen
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Calculator className="w-4 h-4 shrink-0" />
              <span>Calculator</span>
            </button>

            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              title={darkMode ? 'Light mode' : 'Dark mode'}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            {isCloudConnected && user ? (
              <div className="inline-flex items-center gap-1.5 pl-1.5 border-l border-slate-200 dark:border-slate-800">
                <span title={`Signed in as ${user.email}`} className="text-emerald-500">
                  <Cloud className="w-4 h-4" />
                </span>
                {user.photoURL && !avatarFailed ? (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || 'Profile'}
                    referrerPolicy="no-referrer"
                    onError={() => setAvatarFailed(true)}
                    className="w-7 h-7 rounded-full object-cover border border-slate-200 dark:border-slate-700"
                  />
                ) : (
                  <div className="w-7 h-7 rounded-full bg-slate-200 dark:bg-slate-800 text-[11px] font-semibold flex items-center justify-center">
                    {userInitials}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  aria-label="Sign out"
                  title="Sign out"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void handleConnectCloud()}
                disabled={syncingAuth}
                title="Sign in with Google to access your notes on any device"
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer shrink-0"
              >
                <CloudOff className="w-3.5 h-3.5 text-slate-400" />
                <span>{syncingAuth ? 'Signing in...' : 'Sign In'}</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Auth Notice Banner (only for actionable sign-in issues) */}
      {authError && (
        <div
          role="alert"
          className="bg-amber-500/10 border-b border-amber-500/20 px-4 sm:px-6 py-2.5"
        >
          <div className="max-w-7xl mx-auto flex items-center justify-between gap-3 text-xs font-medium text-amber-900 dark:text-amber-200">
            <span>{authError}</span>
            <button
              type="button"
              onClick={() => setAuthError(null)}
              aria-label="Dismiss sign-in notice"
              className="p-1 rounded hover:bg-amber-500/20 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Shared Course Import Confirmation Banner */}
      {sharedImportBanner && (
        <div className="bg-emerald-500/10 border-b border-emerald-500/20 px-4 sm:px-6 py-2.5">
          <div className="max-w-7xl mx-auto flex items-center justify-between gap-3 text-xs font-medium text-emerald-800 dark:text-emerald-200">
            <span className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>{sharedImportBanner}</span>
            </span>
            <button
              type="button"
              onClick={() => setSharedImportBanner(null)}
              aria-label="Dismiss import banner"
              className="p-1 rounded hover:bg-emerald-500/20 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Optional Guest-to-Cloud Migration Banner */}
      {guestPendingCounts && isCloudConnected && (
        <div className="bg-blue-500/10 border-b border-blue-500/20 px-4 sm:px-6 py-2.5">
          <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3 text-xs font-medium text-blue-900 dark:text-blue-200">
            <span>
              You have unsaved guest items (
              {[
                guestPendingCounts.notes > 0
                  ? `${guestPendingCounts.notes} ${guestPendingCounts.notes === 1 ? 'note' : 'notes'}`
                  : null,
                guestPendingCounts.chats > 0
                  ? `${guestPendingCounts.chats} ${guestPendingCounts.chats === 1 ? 'AI chat' : 'AI chats'}`
                  : null,
                guestPendingCounts.flashcards > 0
                  ? `${guestPendingCounts.flashcards} ${guestPendingCounts.flashcards === 1 ? 'card' : 'cards'}`
                  : null,
                guestPendingCounts.assessments > 0
                  ? `${guestPendingCounts.assessments} ${guestPendingCounts.assessments === 1 ? 'grade' : 'grades'}`
                  : null,
                guestPendingCounts.todos > 0
                  ? `${guestPendingCounts.todos} ${guestPendingCounts.todos === 1 ? 'task' : 'tasks'}`
                  : null,
              ]
                .filter(Boolean)
                .join(', ')}
              ) from before signing in. Move them to your account?
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={importingGuest}
                onClick={() => void handleImportGuestToCloud()}
                className="px-3 py-1 rounded-md text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
              >
                {importingGuest ? 'Moving...' : 'Move to My Account'}
              </button>
              <button
                type="button"
                disabled={importingGuest}
                onClick={() => void handleDiscardGuestItems()}
                className="px-2.5 py-1 rounded-md text-xs border border-blue-500/30 hover:bg-blue-500/15 cursor-pointer"
              >
                Discard
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 pb-16 md:pb-0">
        {activeTab === 'library' ? (
          <LibraryView
            storageUserId={activeUserId}
            isCloudConnected={isCloudConnected}
            onConnectCloud={() => void handleConnectCloud()}
            courses={courses}
            notes={notes}
            flashcards={flashcards}
            assessments={assessments}
            filter={libraryFilter}
            onFilterChange={setLibraryFilter}
            onOpenUpload={(defaultCourseCode) =>
              setUploadModalState({ open: true, defaultCourseCode })
            }
            onOpenReader={(note) => setReaderNote(note)}
            onAskAIWithNote={(note) => void handleAskAIWithNote(note)}
            onOpenPractice={(note, mode) => setPracticeState({ note, mode })}
            onExamCramCourse={(code) => void handleExamCramCourse(code)}
            onDeleteNote={handleDeleteNote}
            onOpenFlashcards={(courseCode) =>
              setFlashcardsModalState({ open: true, courseCode, note: null })
            }
            onOpenGradebook={(courseCode) =>
              setGradebookModalState({ open: true, courseCode })
            }
          />
        ) : activeTab === 'chat' ? (
          <StudyChatView
            courses={courses}
            libraryNotes={notes}
            attachedNotes={chatAttachments}
            onAttachLibraryNote={(note) => void handleAttachLibraryNote(note)}
            onAttachCourseFolder={(code) => void handleAttachCourseFolder(code)}
            onAttachDeviceFiles={(files) => void handleAttachDeviceFiles(files)}
            onRemoveAttachment={(id) =>
              setChatAttachments((prev) => prev.filter((a) => a.id !== id))
            }
            onClearAttachments={() => {
              setChatAttachments([]);
              setExamCramMode(false);
            }}
            examCramMode={examCramMode}
            onToggleExamCramMode={setExamCramMode}
            messages={chatMessages}
            onMessagesChange={setChatMessages}
            onPersistChatTurn={handlePersistChatTurn}
            chatSessions={chatSessions}
            activeChatId={activeChatId}
            onSelectChatSession={handleSelectChatSession}
            onDeleteChatSession={handleDeleteChatSession}
            onNewChatSession={handleNewChatSession}
            draftPrompt={chatDraftPrompt}
            onConsumeDraftPrompt={() => setChatDraftPrompt(null)}
            isCloudConnected={isCloudConnected}
            onSaveResponseAsNote={handleSaveAiResponseAsNote}
            onCreateFlashcardFromResponse={handleCreateFlashcardFromResponse}
          />
        ) : (
          <StudyPlannerView
            courses={courses}
            notes={notes}
            todos={todos}
            onAddTodo={handleAddTodo}
            onAddMultipleTodos={handleAddMultipleTodos}
            onToggleTodo={handleToggleTodo}
            onDeleteTodo={handleDeleteTodo}
            onOpenNote={(note) => setReaderNote(note)}
          />
        )}
      </main>

      {/* Mobile Bottom Workspace Bar */}
      <nav
        aria-label="Mobile workspace tabs"
        className="md:hidden fixed bottom-0 inset-x-0 z-40 h-14 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 grid grid-cols-3"
      >
        <button
          type="button"
          onClick={() => setActiveTab('library')}
          className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
            activeTab === 'library'
              ? 'text-blue-600 dark:text-blue-400'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <BookOpen className="w-4 h-4" />
          <span>Library</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('chat')}
          className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
            activeTab === 'chat'
              ? 'text-blue-600 dark:text-blue-400'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <MessageSquareText className="w-4 h-4" />
          <span>
            Study Chat{chatAttachments.length > 0 ? ` (${chatAttachments.length})` : ''}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('planner')}
          className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
            activeTab === 'planner'
              ? 'text-blue-600 dark:text-blue-400'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <CalendarClock className="w-4 h-4" />
          <span>Planner{todayPendingCount > 0 ? ` (${todayPendingCount})` : ''}</span>
        </button>
      </nav>

      <CalculatorDrawer
        open={calculatorOpen}
        onClose={() => setCalculatorOpen(false)}
        onAskTutor={handleAskTutorFromCalculator}
      />

      <UploadNoteModal
        open={uploadModalState.open}
        courses={courses}
        defaultCourseCode={uploadModalState.defaultCourseCode}
        isCloudConnected={isCloudConnected}
        onConnectCloud={() => void handleConnectCloud()}
        onClose={() => setUploadModalState({ open: false })}
        onPublish={handlePublishNote}
      />

      <DocumentReaderModal
        storageUserId={activeUserId}
        isCloudConnected={isCloudConnected}
        note={readerNote}
        courseColor={
          readerNote ? courseColorMap.get(readerNote.courseCode.toUpperCase()) : undefined
        }
        onClose={() => setReaderNote(null)}
        onAskAI={(note) => void handleAskAIWithNote(note)}
        onOpenPractice={(note, mode) => setPracticeState({ note, mode })}
        onUpdateNote={handleUpdateNote}
        onOpenFlashcardsForNote={(note) =>
          setFlashcardsModalState({ open: true, courseCode: note.courseCode, note })
        }
      />

      <PracticeModal
        storageUserId={activeUserId}
        isCloudConnected={isCloudConnected}
        note={practiceState?.note || null}
        initialMode={practiceState?.mode || 'quiz'}
        courseColor={
          practiceState?.note
            ? courseColorMap.get(practiceState.note.courseCode.toUpperCase())
            : undefined
        }
        onClose={() => setPracticeState(null)}
        onMasterNote={handleMasterNote}
        onAskAI={(note) => void handleAskAIWithNote(note)}
      />

      <FlashcardsModal
        open={flashcardsModalState.open}
        courses={courses}
        notes={notes}
        flashcards={flashcards}
        initialCourseCode={flashcardsModalState.courseCode}
        initialNote={flashcardsModalState.note}
        onClose={() => setFlashcardsModalState({ open: false })}
        onCreateFlashcard={handleCreateFlashcard}
        onReviewFlashcard={handleReviewFlashcard}
        onDeleteFlashcard={handleDeleteFlashcard}
      />

      <CourseGradebookModal
        open={gradebookModalState.open}
        courses={courses}
        assessments={assessments}
        initialCourseCode={gradebookModalState.courseCode}
        onClose={() => setGradebookModalState({ open: false })}
        onAddAssessment={handleAddAssessment}
        onUpdateAssessment={handleUpdateAssessment}
        onDeleteAssessment={handleDeleteAssessment}
        onAddToPlanner={handleAddTodo}
      />
    </div>
  );
}
