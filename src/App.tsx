import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { collection, limit, onSnapshot, query, where } from 'firebase/firestore';
import {
  BookOpen,
  Calculator,
  Calendar,
  CheckCircle2,
  CloudOff,
  GraduationCap,
  Layers,
  LogOut,
  Menu,
  MessageSquarePlus,
  MessageSquareText,
  Moon,
  Sparkles,
  Sun,
  WifiOff,
  X,
} from 'lucide-react';
import {
  auth,
  completeGoogleRedirectSignIn,
  db,
  diagnoseFirestoreSetupOnce,
  firebaseConfigStatus,
  formatExactError,
  handleFirestoreError,
  isFirestoreUnavailableError,
  OperationType,
  signOutCurrentUser,
  subscribeFirestoreSetupNotice,
} from './lib/firebase';
import {
  deleteFileBlob,
  enqueuePendingSubmission,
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
  updatePendingSubmissionError,
} from './lib/localStore';
import { processFileForUpload } from './lib/fileProcessor';
import { capCleanTextForAiPayload } from './lib/textNormalization';
import {
  getCachedQuantLab,
  getCachedQuiz,
  getCachedStudyPack,
  hydrateOfflineStudyPacks,
  listCachedQuizNoteIds,
  listCachedStudyPackNoteIds,
  listOfflineNoteIds,
  saveCachedQuantLab,
  saveCachedQuiz,
  saveCachedStudyPack,
  subscribeOfflineCacheChanges,
} from './lib/offlineFiles';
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
  flushPendingSubmissions,
  generateStudyPackViaApi,
  incrementUserUploadCount,
  recordUserActive,
  reviewCloudFlashcard,
  saveCloudChatSession,
  syncQuizAttemptSubmission,
  toggleCloudTodo,
  updateCloudAssessment,
  updateCloudNote,
  uploadCloudNoteFile,
  withUploadTimeout,
} from './lib/vaultService';
import {
  composeNoteContentWithBreakdown,
  computeNextSm2Schedule,
  inferMimeType,
  normalizeCourseCode,
  pickCourseColor,
  sanitizeId,
  sanitizeTopics,
  splitNoteBreakdownAndText,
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
  type QuizResponse,
  type QuizResultRecord,
  type StudyPackFlashcard,
  type StudyTodoItem,
  type TodoPriority,
  type TodoTimeSlot,
} from './types/vault';
import { AuthModal } from './components/AuthModal';
import type { StudyViewerTab } from './components/DocumentReaderModal';
import {
  LibraryView,
  type DropProcessingProgress,
  type LibraryFilter,
} from './components/LibraryView';
import type { QuizCompletionMeta, QuizSubmissionStatus } from './components/PracticeModal';
import { ToastContainer, type ToastItem } from './components/ToastContainer';

const DocumentReaderModal = lazy(() =>
  import('./components/DocumentReaderModal').then((m) => ({ default: m.DocumentReaderModal }))
);
const FlashcardsModal = lazy(() =>
  import('./components/FlashcardsModal').then((m) => ({ default: m.FlashcardsModal }))
);
const FeedbackContactModal = lazy(() =>
  import('./components/FeedbackContactModal').then((m) => ({ default: m.FeedbackContactModal }))
);
const StudyChatView = lazy(() =>
  import('./components/StudyChatView').then((m) => ({ default: m.StudyChatView }))
);
const StudyPlannerView = lazy(() =>
  import('./components/StudyPlannerView').then((m) => ({ default: m.StudyPlannerView }))
);
const CourseGradebookModal = lazy(() =>
  import('./components/CourseGradebookModal').then((m) => ({ default: m.CourseGradebookModal }))
);
const CalculatorDrawer = lazy(() =>
  import('./components/CalculatorDrawer').then((m) => ({ default: m.CalculatorDrawer }))
);

function generateId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return sanitizeId(`${prefix}_${Date.now()}_${rand}`);
}

function safeStorageGet(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key: string, value: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage access errors in restricted contexts
  }
}

function mergeById<T extends { id: string }>(primary: T[], fallback: T[]): T[] {
  const map = new Map<string, T>();
  for (const item of fallback) map.set(item.id, item);
  for (const item of primary) map.set(item.id, item);
  return Array.from(map.values());
}

function noteToChatAttachment(note: LectureNote): ChatAttachment {
  const { handoutText } = splitNoteBreakdownAndText(note.contentText || '');
  const rawText = (handoutText || note.contentText || '').trim();
  return {
    id: note.id,
    source: 'library',
    courseCode: note.courseCode,
    title: note.title,
    fileName: note.fileName,
    mimeType: note.mimeType,
    fileSize: note.fileSize,
    contentText: capCleanTextForAiPayload(rawText, 50_000),
  };
}

export default function App() {
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    const saved = safeStorageGet('klasvault_theme') || safeStorageGet('docvault_theme');
    return saved ? saved === 'dark' : true;
  });

  const [activeWorkspaceView, setActiveWorkspaceView] = useState<'library' | 'chat' | 'planner'>(
    'library'
  );
  const [libraryFilter, setLibraryFilter] = useState<LibraryFilter>('all');

  // Auth & isolated demo session state
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [profileReadyUid, setProfileReadyUid] = useState<string | null>(null);
  const profileReadyUidRef = useRef<string | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [firestoreSetupNotice, setFirestoreSetupNotice] = useState<string | null>(null);
  const [dismissedSetupNotice, setDismissedSetupNotice] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [demoSessionId, setDemoSessionId] = useState<string | null>(() => {
    const saved = safeStorageGet('klasvault_demo_session_id');
    return saved && saved.startsWith('demo_user_') ? saved : null;
  });
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const isCloudConnected = Boolean(user);
  const isDemoSession = !user && Boolean(demoSessionId);
  const activeUserId = user ? user.uid : demoSessionId || 'guest';
  const loadedForUidRef = useRef<string | null>(null);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (message: string, variant: ToastItem['variant'] = 'success', durationMs = 4000) => {
      const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev.slice(-3), { id, variant, message }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, durationMs);
    },
    []
  );

  // Per-user scoped local state (powers instant offline startup & guest/demo mode)
  const [localCourses, setLocalCourses] = useState<CourseFolder[]>([]);
  const [localNotes, setLocalNotes] = useState<LectureNote[]>([]);
  const [localChats, setLocalChats] = useState<ChatSession[]>([]);
  const [localQuizResults, setLocalQuizResults] = useState<QuizResultRecord[]>([]);
  const [localFlashcards, setLocalFlashcards] = useState<Flashcard[]>([]);
  const [localTodos, setLocalTodos] = useState<StudyTodoItem[]>([]);
  const [localAssessments, setLocalAssessments] = useState<CourseAssessment[]>([]);

  // Per-user Firestore state
  const [cloudCourses, setCloudCourses] = useState<CourseFolder[]>([]);
  const [cloudNotes, setCloudNotes] = useState<LectureNote[]>([]);
  const [cloudChats, setCloudChats] = useState<ChatSession[]>([]);
  const [cloudQuizAttempts, setCloudQuizAttempts] = useState<QuizResultRecord[]>([]);
  const [cloudFlashcards, setCloudFlashcards] = useState<Flashcard[]>([]);
  const [cloudTodos, setCloudTodos] = useState<StudyTodoItem[]>([]);
  const [cloudAssessments, setCloudAssessments] = useState<CourseAssessment[]>([]);
  const [cloudNotesServerReady, setCloudNotesServerReady] = useState(false);

  // Ask AI Chat state
  const [attachedNotes, setAttachedNotes] = useState<ChatAttachment[]>([]);
  const [examCramMode, setExamCramMode] = useState(false);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [draftPrompt, setDraftPrompt] = useState<string | null>(null);

  // Drop-to-Quiz Processing State
  const [processingProgress, setProcessingProgress] =
    useState<DropProcessingProgress | null>(null);
  const [dropError, setDropError] = useState<string | null>(null);

  // Focused Modals & Tools
  const [readerState, setReaderState] = useState<{
    note: LectureNote;
    initialTab: StudyViewerTab;
  } | null>(null);
  const [flashcardsModalState, setFlashcardsModalState] = useState<{
    open: boolean;
    courseCode?: string;
    note?: LectureNote | null;
  }>({ open: false });
  const [gradebookState, setGradebookState] = useState<{
    open: boolean;
    courseCode?: string;
  }>({ open: false });
  const [calculatorOpen, setCalculatorOpen] = useState(false);
  const [mobileToolsOpen, setMobileToolsOpen] = useState(false);
  const [feedbackModalState, setFeedbackModalState] = useState<{
    open: boolean;
    initialTab: 'feedback' | 'contact';
  }>({ open: false, initialTab: 'feedback' });
  const [guestPendingNotesCount, setGuestPendingNotesCount] = useState(0);
  const [importingGuest, setImportingGuest] = useState(false);

  // Network & Offline Cache state
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [offlineNoteIds, setOfflineNoteIds] = useState<Set<string>>(() => new Set());
  const [cachedQuizNoteIds, setCachedQuizNoteIds] = useState<Set<string>>(() => new Set());

  const courses = useMemo(() => {
    if (!isCloudConnected) return localCourses;
    return mergeById(cloudCourses, localCourses).sort((a, b) => a.code.localeCompare(b.code));
  }, [isCloudConnected, cloudCourses, localCourses]);

  const notes = useMemo(() => {
    if (!isCloudConnected) return localNotes;
    if (cloudNotesServerReady && isOnline) return cloudNotes;
    return mergeById(cloudNotes, localNotes).sort((a, b) => b.createdAtMs - a.createdAtMs);
  }, [isCloudConnected, cloudNotesServerReady, isOnline, cloudNotes, localNotes]);

  const chatSessions = useMemo(() => {
    const merged = isCloudConnected ? mergeById(cloudChats, localChats) : localChats;
    return [...merged].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }, [isCloudConnected, cloudChats, localChats]);

  const flashcards = useMemo(() => {
    if (!isCloudConnected) return localFlashcards;
    return mergeById(cloudFlashcards, localFlashcards).sort(
      (a, b) => a.nextReviewAtMs - b.nextReviewAtMs
    );
  }, [isCloudConnected, cloudFlashcards, localFlashcards]);

  const todos = useMemo(() => {
    const merged = isCloudConnected ? mergeById(cloudTodos, localTodos) : localTodos;
    return [...merged].sort((a, b) => {
      if (a.completed !== b.completed) return a.completed ? 1 : -1;
      const dateCmp = a.scheduledDate.localeCompare(b.scheduledDate);
      return dateCmp !== 0 ? dateCmp : b.createdAtMs - a.createdAtMs;
    });
  }, [isCloudConnected, cloudTodos, localTodos]);

  const assessments = useMemo(() => {
    const merged = isCloudConnected
      ? mergeById(cloudAssessments, localAssessments)
      : localAssessments;
    return [...merged].sort((a, b) => b.createdAtMs - a.createdAtMs);
  }, [isCloudConnected, cloudAssessments, localAssessments]);

  useEffect(() => {
    purgeLegacyGlobalStorage();
    void completeGoogleRedirectSignIn();
  }, []);

  useEffect(() => {
    return subscribeFirestoreSetupNotice((notice) => {
      setFirestoreSetupNotice(notice);
      if (notice) setDismissedSetupNotice(false);
    });
  }, []);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const refreshOfflineCacheState = useCallback(async (targetUid: string) => {
    const readyIds = new Set<string>(listCachedStudyPackNoteIds(targetUid));
    try {
      const [hydratedPackIds, fileIds] = await Promise.all([
        hydrateOfflineStudyPacks(targetUid),
        listOfflineNoteIds(targetUid),
      ]);
      for (const id of hydratedPackIds) readyIds.add(id);
      for (const id of fileIds) readyIds.add(id);
    } catch {
      // Ignore IndexedDB inspection errors
    }
    setOfflineNoteIds(readyIds);
    setCachedQuizNoteIds(new Set(listCachedQuizNoteIds(targetUid)));
  }, []);

  useEffect(() => {
    void refreshOfflineCacheState(activeUserId);
    const unsub = subscribeOfflineCacheChanges(() => {
      void refreshOfflineCacheState(activeUserId);
    });
    return unsub;
  }, [activeUserId, notes.length, refreshOfflineCacheState]);

  useEffect(() => {
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      const msg = reason instanceof Error ? reason.message : String(reason || '');
      const stack = reason instanceof Error ? reason.stack || '' : '';
      if (msg.includes('WebSocket closed without opened') || stack.includes('@vite/client')) {
        event.preventDefault();
        return;
      }
      console.error('Unhandled async rejection:', reason);
      event.preventDefault();
    };
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    return () => window.removeEventListener('unhandledrejection', onUnhandledRejection);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
      safeStorageSet('klasvault_theme', 'dark');
    } else {
      root.classList.remove('dark');
      safeStorageSet('klasvault_theme', 'light');
    }
  }, [darkMode]);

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
    saveUserFlashcards(activeUserId, localFlashcards);
  }, [activeUserId, localFlashcards]);

  useEffect(() => {
    if (loadedForUidRef.current !== activeUserId) return;
    saveUserTodos(activeUserId, localTodos);
  }, [activeUserId, localTodos]);

  useEffect(() => {
    if (loadedForUidRef.current !== activeUserId) return;
    saveUserAssessments(activeUserId, localAssessments);
  }, [activeUserId, localAssessments]);

  const resetWorkspaceState = useCallback(() => {
    setLocalCourses([]);
    setLocalNotes([]);
    setLocalChats([]);
    setLocalQuizResults([]);
    setLocalFlashcards([]);
    setLocalTodos([]);
    setLocalAssessments([]);
    setCloudCourses([]);
    setCloudNotes([]);
    setCloudChats([]);
    setCloudQuizAttempts([]);
    setCloudFlashcards([]);
    setCloudTodos([]);
    setCloudAssessments([]);
    setCloudNotesServerReady(false);
    setAttachedNotes([]);
    setExamCramMode(false);
    setChatMessages([]);
    setActiveChatId(null);
    setDraftPrompt(null);
    setActiveWorkspaceView('library');
    setReaderState(null);
    setFlashcardsModalState({ open: false });
    setGradebookState({ open: false });
    setCalculatorOpen(false);
    setMobileToolsOpen(false);
    setLibraryFilter('all');
    setGuestPendingNotesCount(0);
    setAuthError(null);
    setDropError(null);
    setProcessingProgress(null);
  }, []);

  useEffect(() => {
    if (!auth || !firebaseConfigStatus.isValid) {
      const savedDemo = safeStorageGet('klasvault_demo_session_id');
      const activeDemo = savedDemo && savedDemo.startsWith('demo_user_') ? savedDemo : null;
      const nextUid = activeDemo || 'guest';

      loadedForUidRef.current = null;
      resetWorkspaceState();
      setAvatarFailed(false);
      profileReadyUidRef.current = null;
      setProfileReadyUid(null);
      setUser(null);
      setDemoSessionId(activeDemo);
      setAuthReady(true);

      const scoped = loadUserScopedLibrary(nextUid);
      loadedForUidRef.current = nextUid;
      setLocalCourses(scoped.courses);
      setLocalNotes(scoped.notes);
      setLocalChats(scoped.chats);
      setLocalQuizResults(scoped.quizResults);
      setLocalFlashcards(scoped.flashcards);
      setLocalTodos(scoped.todos);
      setLocalAssessments(scoped.assessments);

      const missingText =
        firebaseConfigStatus.missingKeys.length > 0
          ? `Missing ${firebaseConfigStatus.missingKeys.join(', ')}. `
          : '';
      setAuthError(
        `Cloud sync is disabled because Firebase configuration is incomplete. ${missingText}Local study vault and Demo Mode are ready.`
      );
      return;
    }

    const unsub = onAuthStateChanged(auth, (currentUser) => {
      const savedDemo = safeStorageGet('klasvault_demo_session_id');
      const activeDemo = savedDemo && savedDemo.startsWith('demo_user_') ? savedDemo : null;
      const nextUid = currentUser ? currentUser.uid : activeDemo || 'guest';

      loadedForUidRef.current = null;
      resetWorkspaceState();
      setAvatarFailed(false);
      profileReadyUidRef.current = null;
      setProfileReadyUid(null);
      setUser(currentUser);
      setDemoSessionId(currentUser ? null : activeDemo);
      setAuthReady(true);

      const scoped = loadUserScopedLibrary(nextUid);
      loadedForUidRef.current = nextUid;
      setLocalCourses(scoped.courses);
      setLocalNotes(scoped.notes);
      setLocalChats(scoped.chats);
      setLocalQuizResults(scoped.quizResults);
      setLocalFlashcards(scoped.flashcards);
      setLocalTodos(scoped.todos);
      setLocalAssessments(scoped.assessments);

      if (currentUser) {
        const guestScoped = loadUserScopedLibrary('guest');
        setGuestPendingNotesCount(guestScoped.notes.length);

        void ensureUserProfile(currentUser)
          .then(() => {
            profileReadyUidRef.current = currentUser.uid;
            setProfileReadyUid(currentUser.uid);
            void recordUserActive(currentUser.uid);
          })
          .catch((err) => {
            console.warn('Cloud profile sync warning:', err);
            if (isFirestoreUnavailableError(err)) {
              void diagnoseFirestoreSetupOnce();
              return;
            }
            const detail = formatExactError(err);
            const isPermDenied =
              detail.toLowerCase().includes('permission denied') ||
              detail.toLowerCase().includes('missing or insufficient permissions');
            const friendly = isPermDenied
              ? `Permission denied on Firebase project "${firebaseConfigStatus.projectId || 'your project'}" (database "${firebaseConfigStatus.databaseId}"). Publish the updated firestore.rules.`
              : detail;
            pushToast(friendly, 'error');
            setAuthError(friendly);
          });
      }
    });
    return () => unsub();
  }, [resetWorkspaceState, pushToast]);

  // Firestore listeners scoped to the signed-in user + mirrored to localStorage for instant offline resilience
  useEffect(() => {
    if (!authReady || !user || !db) return;

    const uid = user.uid;
    const coursesQuery = query(
      collection(db, 'users', uid, 'courses'),
      where('ownerId', '==', uid),
      limit(100)
    );
    const notesQuery = query(
      collection(db, 'users', uid, 'notes'),
      where('ownerId', '==', uid),
      limit(200)
    );
    const flashcardsQuery = query(
      collection(db, 'users', uid, 'flashcards'),
      where('ownerId', '==', uid),
      limit(400)
    );
    const attemptsQuery = query(
      collection(db, 'users', uid, 'attempts'),
      where('ownerId', '==', uid),
      limit(100)
    );
    const chatsQuery = query(
      collection(db, 'users', uid, 'chats'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const todosQuery = query(
      collection(db, 'users', uid, 'todos'),
      where('ownerId', '==', uid),
      limit(200)
    );
    const assessmentsQuery = query(
      collection(db, 'users', uid, 'assessments'),
      where('ownerId', '==', uid),
      limit(150)
    );

    const handleListenerError = (error: unknown, path: string) => {
      if (isFirestoreUnavailableError(error)) {
        void diagnoseFirestoreSetupOnce();
        return;
      }
      const msg = error instanceof Error ? error.message : String(error || '');
      if (msg.toLowerCase().includes('missing or insufficient permissions')) {
        setAuthError(
          `Permission denied on Firebase project "${firebaseConfigStatus.projectId || 'your project'}". Publish the updated firestore.rules.`
        );
      }
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // Structured diagnostic already logged
      }
    };

    const unsubCourses = onSnapshot(
      coursesQuery,
      { includeMetadataChanges: true },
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
        if (list.length > 0 || !snapshot.metadata.fromCache) {
          setLocalCourses(list);
          saveUserCourses(uid, list);
        }
      },
      (error) => handleListenerError(error, `users/${uid}/courses`)
    );

    const unsubNotes = onSnapshot(
      notesQuery,
      { includeMetadataChanges: true },
      (snapshot) => {
        const list: LectureNote[] = snapshot.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            ownerId: String(data.ownerId || uid),
            visibility: data.visibility === 'study_group' ? 'study_group' : 'private',
            studyGroupId: typeof data.studyGroupId === 'string' ? data.studyGroupId : undefined,
            courseCode: String(data.courseCode || 'GENERAL'),
            title: String(data.title || 'Lecture Handout'),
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
        if (!snapshot.metadata.fromCache) {
          setCloudNotesServerReady(true);
        }
        if (list.length > 0 || !snapshot.metadata.fromCache) {
          setLocalNotes(list);
          saveUserNotes(uid, list);
        }
      },
      (error) => handleListenerError(error, `users/${uid}/notes`)
    );

    const unsubFlashcards = onSnapshot(
      flashcardsQuery,
      { includeMetadataChanges: true },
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
        if (list.length > 0 || !snapshot.metadata.fromCache) {
          setLocalFlashcards(list);
          saveUserFlashcards(uid, list);
        }
      },
      (error) => handleListenerError(error, `users/${uid}/flashcards`)
    );

    const unsubAttempts = onSnapshot(
      attemptsQuery,
      { includeMetadataChanges: true },
      (snapshot) => {
        const list: QuizResultRecord[] = snapshot.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            ownerId: String(data.ownerId || uid),
            noteId: String(data.noteId || ''),
            courseCode: String(data.courseCode || 'GENERAL'),
            score: Number(data.score || 0),
            total: Number(data.total || 1),
            completedAtMs: Number(data.completedAtMs || Date.now()),
            passed: typeof data.passed === 'boolean' ? data.passed : undefined,
            verified: typeof data.verified === 'boolean' ? data.verified : undefined,
            receiptSignature:
              typeof data.receiptSignature === 'string' ? data.receiptSignature : undefined,
            answers: Array.isArray(data.answers)
              ? data.answers.map((v: unknown) =>
                  typeof v === 'number' && v >= 0 ? v : null
                )
              : undefined,
            syncStatus: 'synced',
          };
        });
        list.sort((a, b) => b.completedAtMs - a.completedAtMs);
        setCloudQuizAttempts(list);
      },
      (error) => {
        if (isFirestoreUnavailableError(error)) return;
        const msg = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
        if (msg.includes('missing or insufficient permissions')) return;
        handleListenerError(error, `users/${uid}/attempts`);
      }
    );

    const unsubChats = onSnapshot(
      chatsQuery,
      { includeMetadataChanges: true },
      (snapshot) => {
        const list: ChatSession[] = snapshot.docs.map((d) => {
          const data = d.data();
          const rawMessages = Array.isArray(data.messages) ? data.messages : [];
          return {
            id: d.id,
            ownerId: String(data.ownerId || uid),
            visibility: data.visibility === 'study_group' ? 'study_group' : 'private',
            title: String(data.title || 'Study Chat'),
            examCramMode: Boolean(data.examCramMode),
            attachmentNoteIds: Array.isArray(data.attachmentNoteIds)
              ? data.attachmentNoteIds.map(String)
              : [],
            messages: rawMessages.map((m: Record<string, unknown>, i: number) => ({
              id: typeof m?.id === 'string' && m.id ? m.id : `m_${i}`,
              role: m?.role === 'assistant' ? 'assistant' : 'user',
              text: typeof m?.text === 'string' ? m.text : '',
              attachmentLabels: Array.isArray(m?.attachmentLabels)
                ? m.attachmentLabels.map(String)
                : undefined,
              createdAtMs:
                typeof m?.createdAtMs === 'number' ? m.createdAtMs : Date.now(),
            })),
            createdAtMs: data.createdAt?.toMillis ? data.createdAt.toMillis() : Date.now(),
            updatedAtMs: data.updatedAt?.toMillis ? data.updatedAt.toMillis() : Date.now(),
          };
        });
        list.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
        setCloudChats(list);
        if (list.length > 0 || !snapshot.metadata.fromCache) {
          setLocalChats(list);
          saveUserChats(uid, list);
        }
      },
      (error) => {
        if (isFirestoreUnavailableError(error)) return;
        const msg = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
        if (msg.includes('missing or insufficient permissions')) return;
        handleListenerError(error, `users/${uid}/chats`);
      }
    );

    const unsubTodos = onSnapshot(
      todosQuery,
      { includeMetadataChanges: true },
      (snapshot) => {
        const list: StudyTodoItem[] = snapshot.docs.map((d) => {
          const data = d.data();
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
            scheduledDate: String(data.scheduledDate || new Date().toISOString().slice(0, 10)),
            timeSlot: (['morning', 'afternoon', 'evening', 'anytime'].includes(
              String(data.timeSlot)
            )
              ? data.timeSlot
              : 'anytime') as TodoTimeSlot,
            startTime: typeof data.startTime === 'string' ? data.startTime : undefined,
            durationMinutes: Number(data.durationMinutes || 30),
            priority: (['high', 'medium', 'low'].includes(String(data.priority))
              ? data.priority
              : 'medium') as TodoPriority,
            completed: Boolean(data.completed),
            completedAtMs:
              typeof data.completedAtMs === 'number' ? data.completedAtMs : undefined,
            createdAtMs: data.createdAt?.toMillis ? data.createdAt.toMillis() : Date.now(),
            updatedAtMs: data.updatedAt?.toMillis ? data.updatedAt.toMillis() : Date.now(),
          };
        });
        setCloudTodos(list);
        if (list.length > 0 || !snapshot.metadata.fromCache) {
          setLocalTodos(list);
          saveUserTodos(uid, list);
        }
      },
      (error) => {
        if (isFirestoreUnavailableError(error)) return;
        const msg = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
        if (msg.includes('missing or insufficient permissions')) return;
        handleListenerError(error, `users/${uid}/todos`);
      }
    );

    const unsubAssessments = onSnapshot(
      assessmentsQuery,
      { includeMetadataChanges: true },
      (snapshot) => {
        const list: CourseAssessment[] = snapshot.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            ownerId: String(data.ownerId || uid),
            courseCode: String(data.courseCode || 'GENERAL'),
            title: String(data.title || 'Assessment'),
            category: (['assignment', 'quiz', 'midterm', 'lab', 'project', 'final'].includes(
              String(data.category)
            )
              ? data.category
              : 'midterm') as AssessmentCategory,
            weightPercent: Number(data.weightPercent || 10),
            scorePercent:
              typeof data.scorePercent === 'number' ? data.scorePercent : undefined,
            completed: Boolean(data.completed),
            dueDate: typeof data.dueDate === 'string' ? data.dueDate : undefined,
            createdAtMs: data.createdAt?.toMillis ? data.createdAt.toMillis() : Date.now(),
            updatedAtMs: data.updatedAt?.toMillis ? data.updatedAt.toMillis() : Date.now(),
          };
        });
        setCloudAssessments(list);
        if (list.length > 0 || !snapshot.metadata.fromCache) {
          setLocalAssessments(list);
          saveUserAssessments(uid, list);
        }
      },
      (error) => {
        if (isFirestoreUnavailableError(error)) return;
        const msg = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
        if (msg.includes('missing or insufficient permissions')) return;
        handleListenerError(error, `users/${uid}/assessments`);
      }
    );

    return () => {
      unsubCourses();
      unsubNotes();
      unsubFlashcards();
      unsubAttempts();
      unsubChats();
      unsubTodos();
      unsubAssessments();
    };
  }, [authReady, user]);

  // Flush queued offline quiz submissions automatically on reconnect
  useEffect(() => {
    if (!authReady || !isOnline) return;
    if (isCloudConnected && (!user || profileReadyUid !== user.uid)) return;

    const ownerId = activeUserId;
    const cloudReady = Boolean(isCloudConnected && user);
    void flushPendingSubmissions(ownerId, cloudReady, (syncedRecord) => {
      setLocalQuizResults((prev) => [
        syncedRecord,
        ...prev.filter((r) => r.id !== syncedRecord.id),
      ]);
    }).then(({ syncedCount }) => {
      if (syncedCount > 0) {
        pushToast(
          `Synced ${syncedCount} offline quiz ${syncedCount === 1 ? 'attempt' : 'attempts'}.`,
          'success'
        );
      }
    });
  }, [
    authReady,
    isOnline,
    isCloudConnected,
    user,
    profileReadyUid,
    activeUserId,
    pushToast,
    cloudQuizAttempts.length,
  ]);

  const handlePublishNote = useCallback(
    async (payload: {
      noteId?: string;
      file: File;
      courseCode: string;
      title: string;
      topics: string[];
      contentText: string;
      slideCount?: number;
      signal?: AbortSignal;
    }): Promise<LectureNote> => {
      if (payload.signal?.aborted) {
        throw new DOMException('Upload aborted', 'AbortError');
      }

      const cleanCode = normalizeCourseCode(payload.courseCode);
      const now = Date.now();
      const noteId = sanitizeId(payload.noteId || generateId('note'));
      const ownerId = activeUserId;
      const resolvedMime = inferMimeType(payload.file.name, payload.file.type);

      await saveFileBlob(ownerId, noteId, payload.file, payload.contentText);

      const existingCourse = courses.find(
        (c) => c.code.toUpperCase() === cleanCode.toUpperCase()
      );

      const newCourse: CourseFolder | null = !existingCourse
        ? {
            id: generateId('course'),
            ownerId,
            visibility: 'private',
            code: cleanCode,
            name: cleanCode,
            color: pickCourseColor(cleanCode),
            createdAtMs: now,
            updatedAtMs: now,
          }
        : null;

      const newNote: LectureNote = {
        id: noteId,
        ownerId,
        visibility: 'private',
        courseCode: cleanCode,
        title: payload.title,
        fileName: payload.file.name,
        mimeType: resolvedMime,
        fileSize: payload.file.size,
        contentText: payload.contentText,
        topics: sanitizeTopics(payload.topics),
        ...(typeof payload.slideCount === 'number' && payload.slideCount > 0
          ? { slideCount: payload.slideCount }
          : {}),
        createdAtMs: now,
        updatedAtMs: now,
      };

      // Always mirror optimistically to local state so offline reload never loses it
      if (newCourse) {
        setLocalCourses((prev) =>
          [...prev.filter((c) => c.id !== newCourse.id), newCourse].sort((a, b) =>
            a.code.localeCompare(b.code)
          )
        );
      }
      setLocalNotes((prev) => [newNote, ...prev.filter((n) => n.id !== noteId)]);

      if (isCloudConnected && user) {
        const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
        if (onlineNow) {
          if (profileReadyUidRef.current !== user.uid) {
            await withUploadTimeout(
              ensureUserProfile(user),
              35_000,
              'Verifying user profile'
            );
            profileReadyUidRef.current = user.uid;
            setProfileReadyUid(user.uid);
          }

          if (newCourse) {
            await withUploadTimeout(
              createCloudCourse(
                user.uid,
                newCourse.id,
                newCourse.code,
                newCourse.name,
                newCourse.color
              ),
              35_000,
              'Creating course folder'
            );
          }

          await withUploadTimeout(
            createCloudNote(newNote, user.uid),
            35_000,
            'Saving handout to vault'
          );

          // Avoid burning mobile data with heavy PDF/DOCX/PPTX binary uploads; keep lightweight images synced and full binaries cached locally in IndexedDB
          if (payload.file.size <= 1.5 * 1024 * 1024 && resolvedMime.startsWith('image/')) {
            void uploadCloudNoteFile(user.uid, newNote, payload.file).catch(() => {});
          }
          await incrementUserUploadCount(user.uid);
        } else {
          if (newCourse) {
            void createCloudCourse(
              user.uid,
              newCourse.id,
              newCourse.code,
              newCourse.name,
              newCourse.color
            ).catch(() => {});
          }
          void createCloudNote(newNote, user.uid).catch(() => {});
        }
      }

      return newNote;
    },
    [activeUserId, courses, isCloudConnected, user]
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
      const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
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
      setLocalFlashcards((prev) => [card, ...prev]);

      if (isCloudConnected && user) {
        if (onlineNow) {
          if (profileReadyUidRef.current !== user.uid) {
            await ensureUserProfile(user);
            profileReadyUidRef.current = user.uid;
            setProfileReadyUid(user.uid);
          }
          await createCloudFlashcard(user.uid, card);
        } else {
          void createCloudFlashcard(user.uid, card).catch(() => {});
        }
      }
    },
    [activeUserId, isCloudConnected, user]
  );

  const handleDropHandout = useCallback(
    async (file: File, rawCourseCode: string) => {
      if (processingProgress) return;
      setDropError(null);
      setProcessingProgress({ stage: 1, fileName: file.name });

      const controller = new AbortController();
      const cleanCode = normalizeCourseCode(rawCourseCode || 'GENERAL');
      const noteId = generateId('note');
      let stage3Timer: number | null = null;

      try {
        const processed = await processFileForUpload(file, { signal: controller.signal });
        const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;

        let resolvedTitle =
          file.name.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ').trim() ||
          'Lecture Handout';
        let topics: string[] = [];
        let examBreakdown = '';
        let handoutText = processed.contentText || '';
        let studyFlashcards: StudyPackFlashcard[] = [];
        let studyQuiz: QuizResponse = { questions: [] };

        if (onlineNow) {
          setProcessingProgress({ stage: 2, fileName: file.name });
          stage3Timer = window.setTimeout(() => {
            setProcessingProgress((prev) =>
              prev ? { stage: 3, fileName: prev.fileName } : prev
            );
          }, 2200);

          const pack = await generateStudyPackViaApi(
            {
              noteId,
              courseCode: cleanCode,
              fileName: processed.file.name,
              mimeType: processed.mimeType,
              title: resolvedTitle,
              contentText: processed.aiPayloadText || processed.contentText,
              base64Data: processed.kind === 'image' ? processed.base64Data : undefined,
            },
            controller.signal
          );

          if (stage3Timer !== null) {
            window.clearTimeout(stage3Timer);
            stage3Timer = null;
          }
          setProcessingProgress({ stage: 3, fileName: file.name });

          resolvedTitle = pack.title || resolvedTitle;
          topics = sanitizeTopics(pack.topics || []);
          examBreakdown = pack.examBreakdown || '';
          handoutText = pack.contentText || handoutText;
          studyFlashcards = Array.isArray(pack.flashcards) ? pack.flashcards : [];
          studyQuiz = pack.quiz || { questions: [] };
        }

        const composedContent = composeNoteContentWithBreakdown(
          examBreakdown,
          handoutText ||
            `Handout "${processed.file.name}" saved on this device for offline study.`
        );

        const savedNote = await handlePublishNote({
          noteId,
          file: processed.file,
          courseCode: cleanCode,
          title: resolvedTitle,
          topics,
          contentText: composedContent,
          slideCount: processed.slideCount,
          signal: controller.signal,
        });

        saveCachedStudyPack(activeUserId, savedNote.id, {
          title: savedNote.title,
          courseCode: cleanCode,
          examBreakdown,
          topics,
          flashcards: studyFlashcards,
          quiz: studyQuiz,
        });

        if (studyFlashcards.length > 0) {
          await Promise.all(
            studyFlashcards.map((fc) =>
              handleCreateFlashcard({
                courseCode: cleanCode,
                noteId: savedNote.id,
                noteTitle: savedNote.title,
                front: fc.front,
                back: fc.back,
              }).catch(() => {})
            )
          );
        }

        await refreshOfflineCacheState(activeUserId);

        if (onlineNow) {
          pushToast('Exam breakdown, flashcards & 5-question quiz ready offline.', 'success');
        } else {
          pushToast(
            'Saved offline — connect once to generate flashcards & quiz.',
            'info'
          );
        }
        if (processed.warning) {
          pushToast(processed.warning, 'info', 7500);
        }

        setProcessingProgress(null);
        setReaderState({ note: savedNote, initialTab: 'breakdown' });
      } catch (err) {
        if (stage3Timer !== null) window.clearTimeout(stage3Timer);
        setProcessingProgress(null);
        const msg =
          formatExactError(err) || 'Could not process this handout. Please try again.';
        setDropError(msg);
        pushToast(msg, 'error');
      }
    },
    [
      processingProgress,
      handlePublishNote,
      activeUserId,
      handleCreateFlashcard,
      refreshOfflineCacheState,
      pushToast,
    ]
  );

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
    const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;

    if (isCloudConnected && user && onlineNow && profileReadyUidRef.current !== user.uid) {
      await ensureUserProfile(user);
      profileReadyUidRef.current = user.uid;
      setProfileReadyUid(user.uid);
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

    setLocalNotes((prev) => prev.map((n) => (n.id === note.id ? updatedNote : n)));

    if (isCloudConnected && user) {
      if (onlineNow) {
        await updateCloudNote(user.uid, note.id, {
          ...patch,
          courseCode: cleanCode,
        });
      } else {
        void updateCloudNote(user.uid, note.id, {
          ...patch,
          courseCode: cleanCode,
        }).catch(() => {});
      }
    }

    setReaderState((prev) =>
      prev && prev.note.id === note.id ? { ...prev, note: updatedNote } : prev
    );
  };

  const handleDeleteNote = async (note: LectureNote) => {
    const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
    setLocalNotes((prev) => prev.filter((n) => n.id !== note.id));
    if (isCloudConnected && user) {
      if (onlineNow) {
        await deleteCloudNote(user.uid, note);
      } else {
        void deleteCloudNote(user.uid, note).catch(() => {});
      }
    }
    await deleteFileBlob(activeUserId, note.id);
    await refreshOfflineCacheState(activeUserId);
  };

  const handleMasterNote = useCallback(
    async (
      note: LectureNote,
      score: number,
      total: number,
      meta?: QuizCompletionMeta
    ): Promise<QuizSubmissionStatus> => {
      const now = Date.now();
      const attemptId = sanitizeId(meta?.attemptId || generateId('quiz'));
      const answers = meta?.answers || [];
      const passedLocally = total > 0 && score / total >= 0.6;

      const pendingItem = await enqueuePendingSubmission({
        attemptId,
        ownerId: activeUserId,
        noteId: note.id,
        courseCode: note.courseCode,
        quizToken: meta?.quizToken,
        answers,
        localScore: score,
        localTotal: total,
        createdAtMs: now,
      });

      const optimisticRecord: QuizResultRecord = {
        id: attemptId,
        ownerId: activeUserId,
        noteId: note.id,
        courseCode: note.courseCode,
        score,
        total,
        completedAtMs: now,
        answers,
        passed: passedLocally,
        verified: false,
        syncStatus: 'pending',
      };

      setLocalQuizResults((prev) => [
        optimisticRecord,
        ...prev.filter((r) => r.id !== attemptId),
      ]);

      const applyNoteMasteryLocal = (finalScore: number, finalTotal: number, passed: boolean) => {
        setLocalNotes((prev) =>
          prev.map((n) =>
            n.id === note.id
              ? {
                  ...n,
                  mastered: n.mastered || passed,
                  masteredAtMs: passed ? now : n.masteredAtMs,
                  lastQuizScore: finalScore,
                  lastQuizTotal: finalTotal,
                  updatedAtMs: now,
                }
              : n
          )
        );
        setReaderState((prev) =>
          prev && prev.note.id === note.id
            ? {
                ...prev,
                note: {
                  ...prev.note,
                  mastered: prev.note.mastered || passed,
                  masteredAtMs: passed ? now : prev.note.masteredAtMs,
                  lastQuizScore: finalScore,
                  lastQuizTotal: finalTotal,
                },
              }
            : prev
        );
      };

      applyNoteMasteryLocal(score, total, passedLocally);

      const cloudReady = Boolean(isCloudConnected && user);
      try {
        if (cloudReady && user && profileReadyUidRef.current !== user.uid) {
          await ensureUserProfile(user);
          profileReadyUidRef.current = user.uid;
          setProfileReadyUid(user.uid);
        }
        const synced = await syncQuizAttemptSubmission(activeUserId, cloudReady, pendingItem);
        const finalPassed =
          typeof synced.passed === 'boolean'
            ? synced.passed
            : synced.total > 0 && synced.score / synced.total >= 0.6;
        applyNoteMasteryLocal(synced.score, synced.total, finalPassed);
        setLocalQuizResults((prev) => [synced, ...prev.filter((r) => r.id !== attemptId)]);
        return {
          syncStatus: 'synced',
          verified: Boolean(synced.verified),
          score: synced.score,
          total: synced.total,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Network error';
        await updatePendingSubmissionError(activeUserId, attemptId, msg);
        return {
          syncStatus: 'pending',
          verified: false,
          score,
          total,
        };
      }
    },
    [activeUserId, isCloudConnected, user]
  );

  const handleReviewFlashcard = useCallback(
    async (card: Flashcard, rating: FlashcardRating) => {
      const next = computeNextSm2Schedule(card, rating);
      const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
      setLocalFlashcards((prev) =>
        prev.map((c) => (c.id === card.id ? { ...c, ...next, updatedAtMs: Date.now() } : c))
      );
      if (isCloudConnected && user) {
        if (onlineNow) {
          await reviewCloudFlashcard(user.uid, card.id, next);
        } else {
          void reviewCloudFlashcard(user.uid, card.id, next).catch(() => {});
        }
      }
    },
    [isCloudConnected, user]
  );

  const handleDeleteFlashcard = useCallback(
    async (card: Flashcard) => {
      const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
      setLocalFlashcards((prev) => prev.filter((c) => c.id !== card.id));
      if (isCloudConnected && user) {
        if (onlineNow) {
          await deleteCloudFlashcard(user.uid, card.id);
        } else {
          void deleteCloudFlashcard(user.uid, card.id).catch(() => {});
        }
      }
    },
    [isCloudConnected, user]
  );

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
      const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
      const item: StudyTodoItem = {
        id: generateId('todo'),
        ownerId: activeUserId,
        visibility: 'private',
        title: (payload.title.trim() || 'Study session').slice(0, VAULT_LIMITS.TITLE_MAX),
        notes: payload.notes?.trim() ? payload.notes.trim().slice(0, VAULT_LIMITS.TODO_NOTES_MAX) : undefined,
        courseCode: payload.courseCode?.trim()
          ? normalizeCourseCode(payload.courseCode)
          : undefined,
        noteId: payload.noteId || undefined,
        noteTitle: payload.noteTitle || undefined,
        scheduledDate: payload.scheduledDate,
        timeSlot: payload.timeSlot,
        startTime: payload.startTime?.trim() || undefined,
        durationMinutes: Math.max(5, Math.min(480, Math.round(payload.durationMinutes || 30))),
        priority: payload.priority,
        completed: false,
        createdAtMs: now,
        updatedAtMs: now,
      };
      setLocalTodos((prev) => [item, ...prev]);

      if (isCloudConnected && user) {
        if (onlineNow) {
          if (profileReadyUidRef.current !== user.uid) {
            await ensureUserProfile(user);
            profileReadyUidRef.current = user.uid;
            setProfileReadyUid(user.uid);
          }
          await createCloudTodo(user.uid, item);
        } else {
          void createCloudTodo(user.uid, item).catch(() => {});
        }
      }
    },
    [activeUserId, isCloudConnected, user]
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
      const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
      const created: StudyTodoItem[] = items.map((payload, idx) => ({
        id: generateId(`todo_${idx}`),
        ownerId: activeUserId,
        visibility: 'private',
        title: (payload.title.trim() || 'Study session').slice(0, VAULT_LIMITS.TITLE_MAX),
        notes: payload.notes?.trim() ? payload.notes.trim().slice(0, VAULT_LIMITS.TODO_NOTES_MAX) : undefined,
        courseCode: payload.courseCode?.trim()
          ? normalizeCourseCode(payload.courseCode)
          : undefined,
        noteId: payload.noteId || undefined,
        noteTitle: payload.noteTitle || undefined,
        scheduledDate: payload.scheduledDate,
        timeSlot: payload.timeSlot,
        durationMinutes: Math.max(5, Math.min(480, Math.round(payload.durationMinutes || 30))),
        priority: payload.priority,
        completed: false,
        createdAtMs: now + idx,
        updatedAtMs: now + idx,
      }));
      setLocalTodos((prev) => [...created, ...prev]);

      if (isCloudConnected && user) {
        if (onlineNow) {
          if (profileReadyUidRef.current !== user.uid) {
            await ensureUserProfile(user);
            profileReadyUidRef.current = user.uid;
            setProfileReadyUid(user.uid);
          }
          await Promise.all(created.map((item) => createCloudTodo(user.uid, item)));
        } else {
          for (const item of created) {
            void createCloudTodo(user.uid, item).catch(() => {});
          }
        }
      }
    },
    [activeUserId, isCloudConnected, user]
  );

  const handleToggleTodo = useCallback(
    async (todo: StudyTodoItem) => {
      const nextCompleted = !todo.completed;
      const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
      setLocalTodos((prev) =>
        prev.map((t) =>
          t.id === todo.id
            ? {
                ...t,
                completed: nextCompleted,
                completedAtMs: nextCompleted ? Date.now() : undefined,
                updatedAtMs: Date.now(),
              }
            : t
        )
      );
      if (isCloudConnected && user) {
        if (onlineNow) {
          await toggleCloudTodo(user.uid, todo.id, nextCompleted);
        } else {
          void toggleCloudTodo(user.uid, todo.id, nextCompleted).catch(() => {});
        }
      }
    },
    [isCloudConnected, user]
  );

  const handleDeleteTodo = useCallback(
    async (todo: StudyTodoItem) => {
      const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
      setLocalTodos((prev) => prev.filter((t) => t.id !== todo.id));
      if (isCloudConnected && user) {
        if (onlineNow) {
          await deleteCloudTodo(user.uid, todo.id);
        } else {
          void deleteCloudTodo(user.uid, todo.id).catch(() => {});
        }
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
      const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
      const item: CourseAssessment = {
        id: generateId('assess'),
        ownerId: activeUserId,
        courseCode: normalizeCourseCode(payload.courseCode),
        title:
          payload.title.trim().slice(0, VAULT_LIMITS.ASSESSMENT_TITLE_MAX) || 'Assessment',
        category: payload.category,
        weightPercent: Math.max(0.5, Math.min(100, Number(payload.weightPercent || 10))),
        scorePercent:
          typeof payload.scorePercent === 'number' && Number.isFinite(payload.scorePercent)
            ? Math.max(0, Math.min(100, Number(payload.scorePercent)))
            : undefined,
        completed: Boolean(payload.completed),
        dueDate: payload.dueDate || undefined,
        createdAtMs: now,
        updatedAtMs: now,
      };
      setLocalAssessments((prev) => [item, ...prev]);

      if (isCloudConnected && user) {
        if (onlineNow) {
          if (profileReadyUidRef.current !== user.uid) {
            await ensureUserProfile(user);
            profileReadyUidRef.current = user.uid;
            setProfileReadyUid(user.uid);
          }
          await createCloudAssessment(user.uid, item);
        } else {
          void createCloudAssessment(user.uid, item).catch(() => {});
        }
      }
    },
    [activeUserId, isCloudConnected, user]
  );

  const handleUpdateAssessment = useCallback(
    async (assessment: CourseAssessment) => {
      const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
      const updated: CourseAssessment = {
        ...assessment,
        updatedAtMs: Date.now(),
      };
      setLocalAssessments((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
      if (isCloudConnected && user) {
        if (onlineNow) {
          await updateCloudAssessment(user.uid, updated);
        } else {
          void updateCloudAssessment(user.uid, updated).catch(() => {});
        }
      }
    },
    [isCloudConnected, user]
  );

  const handleDeleteAssessment = useCallback(
    async (assessment: CourseAssessment) => {
      const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
      setLocalAssessments((prev) => prev.filter((a) => a.id !== assessment.id));
      if (isCloudConnected && user) {
        if (onlineNow) {
          await deleteCloudAssessment(user.uid, assessment.id);
        } else {
          void deleteCloudAssessment(user.uid, assessment.id).catch(() => {});
        }
      }
    },
    [isCloudConnected, user]
  );

  const handleAttachLibraryNote = useCallback((note: LectureNote) => {
    const attachment = noteToChatAttachment(note);
    setAttachedNotes((prev) =>
      prev.some((a) => a.id === note.id) ? prev : [...prev, attachment]
    );
  }, []);

  const handleAttachCourseFolder = useCallback(
    (courseCode: string) => {
      const targetUpper = courseCode.toUpperCase();
      const matching = notes.filter((n) => n.courseCode.toUpperCase() === targetUpper);
      if (matching.length === 0) return;
      setAttachedNotes((prev) => {
        const nextMap = new Map(prev.map((a) => [a.id, a]));
        for (const n of matching) {
          if (!nextMap.has(n.id)) {
            nextMap.set(n.id, noteToChatAttachment(n));
          }
        }
        return Array.from(nextMap.values());
      });
      setExamCramMode(true);
    },
    [notes]
  );

  const handleAttachDeviceFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      for (const file of list) {
        try {
          const processed = await processFileForUpload(file);
          const textPayload = (processed.aiPayloadText || processed.contentText || '').trim();
          const newAtt: ChatAttachment = {
            id: generateId('att'),
            source: 'device',
            courseCode: 'Uploaded',
            title: processed.file.name.replace(/\.[^/.]+$/, '') || processed.file.name,
            fileName: processed.file.name,
            mimeType: processed.mimeType,
            fileSize: processed.file.size,
            contentText: textPayload,
            base64Data: processed.kind === 'image' ? processed.base64Data : undefined,
          };
          setAttachedNotes((prev) => {
            const exists = prev.some(
              (p) => p.fileName === newAtt.fileName && p.fileSize === newAtt.fileSize
            );
            return exists ? prev : [...prev, newAtt];
          });
          if (processed.warning) {
            pushToast(processed.warning, 'info', 6000);
          }
        } catch (err) {
          pushToast(formatExactError(err) || `Unable to attach "${file.name}".`, 'error');
        }
      }
    },
    [pushToast]
  );

  const handleRemoveAttachment = useCallback((id: string) => {
    setAttachedNotes((prev) => prev.filter((a) => a.id !== id));
  }, []);

  const handleClearAttachments = useCallback(() => {
    setAttachedNotes([]);
  }, []);

  const handleAskAiAboutNote = useCallback(
    (note: LectureNote, initialPrompt?: string) => {
      const attachment = noteToChatAttachment(note);
      const alreadyAttached = attachedNotes.some((a) => a.id === note.id);
      if (!alreadyAttached) {
        if (chatMessages.length > 0) {
          setActiveChatId(null);
          setChatMessages([]);
        }
        setAttachedNotes([attachment]);
        setExamCramMode(false);
      }
      if (initialPrompt?.trim()) {
        setDraftPrompt(initialPrompt.trim());
      }
      setReaderState(null);
      setFlashcardsModalState({ open: false });
      setActiveWorkspaceView('chat');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [attachedNotes, chatMessages.length]
  );

  const handlePersistChatTurn = useCallback(
    (nextMessages: ChatMessage[]) => {
      if (nextMessages.length === 0) return;
      const now = Date.now();
      const firstUser = nextMessages.find((m) => m.role === 'user');
      const existing = activeChatId
        ? chatSessions.find((s) => s.id === activeChatId) ||
          localChats.find((s) => s.id === activeChatId)
        : undefined;
      const sessionId = sanitizeId(activeChatId || generateId('chat'));
      const derivedTitle =
        existing?.title ||
        (firstUser?.text || 'Study Chat')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 70) ||
        'Study Chat';

      const nextSession: ChatSession = {
        id: sessionId,
        ownerId: activeUserId,
        visibility: existing?.visibility || 'private',
        title: derivedTitle,
        examCramMode: examCramMode || attachedNotes.length > 1,
        attachmentNoteIds: attachedNotes
          .filter((a) => a.source === 'library')
          .map((a) => a.id),
        messages: nextMessages,
        createdAtMs: existing?.createdAtMs || now,
        updatedAtMs: now,
      };

      setActiveChatId(sessionId);
      setLocalChats((prev) => [nextSession, ...prev.filter((s) => s.id !== sessionId)]);

      if (
        isCloudConnected &&
        user &&
        (typeof navigator === 'undefined' || navigator.onLine !== false)
      ) {
        const persistToCloud = async () => {
          if (profileReadyUidRef.current !== user.uid) {
            await ensureUserProfile(user);
            profileReadyUidRef.current = user.uid;
            setProfileReadyUid(user.uid);
          }
          await saveCloudChatSession(user.uid, nextSession);
          void recordUserActive(user.uid);
        };
        void persistToCloud().catch((err) => {
          console.warn('Cloud chat save warning:', err);
        });
      }
    },
    [
      activeChatId,
      activeUserId,
      attachedNotes,
      chatSessions,
      examCramMode,
      isCloudConnected,
      localChats,
      user,
    ]
  );

  const handleSelectChatSession = useCallback(
    (session: ChatSession) => {
      setActiveChatId(session.id);
      setChatMessages(session.messages);
      setExamCramMode(Boolean(session.examCramMode));
      setDraftPrompt(null);
      if (Array.isArray(session.attachmentNoteIds) && session.attachmentNoteIds.length > 0) {
        const idSet = new Set(session.attachmentNoteIds);
        setAttachedNotes(notes.filter((n) => idSet.has(n.id)).map(noteToChatAttachment));
      } else {
        setAttachedNotes([]);
      }
    },
    [notes]
  );

  const handleDeleteChatSession = useCallback(
    (chatId: string) => {
      setLocalChats((prev) => prev.filter((s) => s.id !== chatId));
      setCloudChats((prev) => prev.filter((s) => s.id !== chatId));
      if (activeChatId === chatId) {
        setActiveChatId(null);
        setChatMessages([]);
      }
      if (
        isCloudConnected &&
        user &&
        (typeof navigator === 'undefined' || navigator.onLine !== false)
      ) {
        void deleteCloudChatSession(user.uid, chatId).catch((err) => {
          console.warn('Cloud chat delete warning:', err);
        });
      }
    },
    [activeChatId, isCloudConnected, user]
  );

  const handleNewChatSession = useCallback(() => {
    setActiveChatId(null);
    setChatMessages([]);
    setDraftPrompt(null);
  }, []);

  const handleSaveResponseAsNote = useCallback(
    async (assistantText: string, attachments: ChatAttachment[]) => {
      const courseCode =
        attachments.find((a) => a.courseCode && a.courseCode !== 'Uploaded')?.courseCode ||
        'GENERAL';
      const firstLine = assistantText
        .split('\n')
        .map((l) => l.replace(/^#+\s*/, '').replace(/\*\*/g, '').trim())
        .find((l) => l.length > 0);
      const title = (firstLine || 'AI Study Explanation').slice(0, 80);
      const mdFile = new File([assistantText], `${title.replace(/[^a-z0-9]+/gi, '_').toLowerCase()}.md`, {
        type: 'text/markdown',
      });
      await handlePublishNote({
        file: mdFile,
        courseCode,
        title,
        topics: ['AI Tutor'],
        contentText: assistantText,
      });
      pushToast('Saved AI explanation to your handouts.', 'success');
    },
    [handlePublishNote, pushToast]
  );

  const handleCreateFlashcardFromResponse = useCallback(
    async (questionText: string, answerText: string, attachments: ChatAttachment[]) => {
      const primary = attachments.find((a) => a.source === 'library') || attachments[0];
      const cleanQuestion = questionText.trim() || 'Key Study Concept';
      const cleanAnswer = answerText
        .replace(/^#+\s*/gm, '')
        .replace(/\*\*/g, '')
        .trim()
        .slice(0, VAULT_LIMITS.FLASHCARD_BACK_MAX);
      await handleCreateFlashcard({
        courseCode:
          primary?.courseCode && primary.courseCode !== 'Uploaded'
            ? primary.courseCode
            : 'GENERAL',
        noteId: primary?.source === 'library' ? primary.id : undefined,
        noteTitle: primary?.title,
        front: cleanQuestion.slice(0, VAULT_LIMITS.FLASHCARD_FRONT_MAX),
        back: cleanAnswer,
      });
      pushToast('Flashcard added to your deck.', 'success');
    },
    [handleCreateFlashcard, pushToast]
  );

  const handleImportGuestToCloud = useCallback(async () => {
    if (!isCloudConnected || !user || importingGuest) return;
    setImportingGuest(true);
    try {
      if (profileReadyUidRef.current !== user.uid) {
        await ensureUserProfile(user);
        profileReadyUidRef.current = user.uid;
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
        const guestStudyPack = getCachedStudyPack('guest', note.id);
        if (guestStudyPack) {
          saveCachedStudyPack(user.uid, migratedId, {
            title: guestStudyPack.title || migratedNote.title,
            courseCode: guestStudyPack.courseCode || migratedNote.courseCode,
            examBreakdown: guestStudyPack.examBreakdown,
            topics: guestStudyPack.topics,
            flashcards: guestStudyPack.flashcards,
            quiz: guestStudyPack.quiz,
          });
        }
        if (!guestStudyPack?.quiz?.questions?.length) {
          const guestQuiz = getCachedQuiz('guest', note.id);
          if (guestQuiz) {
            saveCachedQuiz(user.uid, migratedId, guestQuiz);
          }
        }
        const guestQuant = getCachedQuantLab('guest', note.id);
        if (guestQuant) {
          saveCachedQuantLab(user.uid, migratedId, guestQuant);
        }
        await createCloudNote(migratedNote, user.uid);
        if (stored?.blob) {
          void uploadCloudNoteFile(user.uid, migratedNote, stored.blob).catch(() => {});
        }
        await deleteFileBlob('guest', note.id);
      }
      for (const card of guestScoped.flashcards) {
        await createCloudFlashcard(user.uid, {
          ...card,
          id: generateId('card'),
          ownerId: user.uid,
          noteId: card.noteId ? noteIdMap.get(card.noteId) || card.noteId : undefined,
        });
      }
      for (const todo of guestScoped.todos) {
        await createCloudTodo(user.uid, {
          ...todo,
          id: generateId('todo'),
          ownerId: user.uid,
          noteId: todo.noteId ? noteIdMap.get(todo.noteId) || todo.noteId : undefined,
        });
      }
      for (const item of guestScoped.assessments) {
        await createCloudAssessment(user.uid, {
          ...item,
          id: generateId('assess'),
          ownerId: user.uid,
        });
      }
      saveUserCourses('guest', []);
      saveUserNotes('guest', []);
      saveUserFlashcards('guest', []);
      saveUserTodos('guest', []);
      saveUserAssessments('guest', []);
      setGuestPendingNotesCount(0);
      pushToast('Moved guest handouts to your account.', 'success');
    } catch (err) {
      pushToast(formatExactError(err) || 'Unable to move guest handouts right now.', 'error');
    } finally {
      setImportingGuest(false);
    }
  }, [courses, importingGuest, isCloudConnected, pushToast, user]);

  const handleDiscardGuestItems = useCallback(async () => {
    const guestScoped = loadUserScopedLibrary('guest');
    for (const note of guestScoped.notes) {
      await deleteFileBlob('guest', note.id);
    }
    saveUserCourses('guest', []);
    saveUserNotes('guest', []);
    saveUserFlashcards('guest', []);
    saveUserTodos('guest', []);
    saveUserAssessments('guest', []);
    setGuestPendingNotesCount(0);
  }, []);

  const handleOpenAuthModal = () => {
    setAuthError(null);
    setAuthModalOpen(true);
  };

  const handleStartDemoSession = useCallback(() => {
    const nextDemoId = `demo_user_${Math.random().toString(36).slice(2, 8)}`;
    safeStorageSet('klasvault_demo_session_id', nextDemoId);
    loadedForUidRef.current = null;
    resetWorkspaceState();
    setDemoSessionId(nextDemoId);
    const scoped = loadUserScopedLibrary(nextDemoId);
    loadedForUidRef.current = nextDemoId;
    setLocalCourses(scoped.courses);
    setLocalNotes(scoped.notes);
    setLocalChats(scoped.chats);
    setLocalQuizResults(scoped.quizResults);
    setLocalFlashcards(scoped.flashcards);
    setLocalTodos(scoped.todos);
    setLocalAssessments(scoped.assessments);
    pushToast('Demo session active — saved locally on this device.', 'info');
  }, [resetWorkspaceState, pushToast]);

  const handleSignOut = async () => {
    loadedForUidRef.current = null;
    resetWorkspaceState();
    if (demoSessionId) {
      try {
        window.localStorage.removeItem('klasvault_demo_session_id');
      } catch {
        // Ignore storage errors
      }
      setDemoSessionId(null);
      const guestScoped = loadUserScopedLibrary('guest');
      loadedForUidRef.current = 'guest';
      setLocalCourses(guestScoped.courses);
      setLocalNotes(guestScoped.notes);
      setLocalChats(guestScoped.chats);
      setLocalQuizResults(guestScoped.quizResults);
      setLocalFlashcards(guestScoped.flashcards);
      setLocalTodos(guestScoped.todos);
      setLocalAssessments(guestScoped.assessments);
      pushToast('Exited demo session', 'info');
      return;
    }
    try {
      await signOutCurrentUser();
      pushToast('Signed out', 'info');
    } catch {
      // Ignore transient sign-out errors
    }
  };

  const courseColorMap = useMemo(
    () => new Map(courses.map((c) => [c.code.toUpperCase(), c.color])),
    [courses]
  );

  const userInitials = user
    ? (user.displayName || user.email || 'S')
        .split(/\s+/)
        .slice(0, 2)
        .map((s) => s[0]?.toUpperCase() || '')
        .join('')
    : '';

  const showOfflineReadyIndicator = !isOnline || offlineNoteIds.size > 0;

  return (
    <div className="min-h-screen overflow-x-hidden bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100 flex flex-col">
      {/* Focused Single-Row Top Header */}
      <header className="sticky top-0 z-40 h-14 sm:h-16 bg-white dark:bg-[#111827] border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6">
        <div className="max-w-5xl mx-auto h-full flex items-center justify-between gap-3">
          {/* Brand + Subtle Inline Offline Indicator */}
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 font-[family-name:var(--font-display)] whitespace-nowrap">
              KlasVault
            </span>
            {showOfflineReadyIndicator && (
              <span
                title={
                  isOnline
                    ? 'Processed handouts, flashcards, and quizzes are cached offline on this device'
                    : 'Offline mode active — cached study packs work without internet'
                }
                className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400 whitespace-nowrap"
              >
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">Saved Offline</span>
              </span>
            )}
          </div>

          {/* Desktop Navigation (Handouts, Ask AI, Study Plan, Flashcards, Gradebook, Calculator, Feedback) */}
          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center h-full gap-3 lg:gap-4"
          >
            <button
              type="button"
              onClick={() => {
                setActiveWorkspaceView('library');
                setReaderState(null);
                setFlashcardsModalState({ open: false });
              }}
              className={`min-h-[44px] inline-flex items-center gap-1.5 text-xs lg:text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                activeWorkspaceView === 'library'
                  ? 'text-[#2563EB] dark:text-blue-400 font-semibold'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <BookOpen className="w-4 h-4 shrink-0" />
              <span>Handouts</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveWorkspaceView('chat');
                setReaderState(null);
                setFlashcardsModalState({ open: false });
              }}
              className={`min-h-[44px] inline-flex items-center gap-1.5 text-xs lg:text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                activeWorkspaceView === 'chat'
                  ? 'text-[#2563EB] dark:text-blue-400 font-semibold'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <MessageSquareText className="w-4 h-4 shrink-0" />
              <span>Ask AI</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveWorkspaceView('planner');
                setReaderState(null);
                setFlashcardsModalState({ open: false });
              }}
              className={`min-h-[44px] inline-flex items-center gap-1.5 text-xs lg:text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                activeWorkspaceView === 'planner'
                  ? 'text-[#2563EB] dark:text-blue-400 font-semibold'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Calendar className="w-4 h-4 shrink-0" />
              <span>Study Plan</span>
            </button>

            <button
              type="button"
              onClick={() => setFlashcardsModalState({ open: true })}
              className="min-h-[44px] inline-flex items-center gap-1.5 text-xs lg:text-sm font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Layers className="w-4 h-4 shrink-0" />
              <span>Flashcards{flashcards.length > 0 ? ` (${flashcards.length})` : ''}</span>
            </button>

            <button
              type="button"
              onClick={() => setGradebookState({ open: true })}
              className="min-h-[44px] inline-flex items-center gap-1.5 text-xs lg:text-sm font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap cursor-pointer"
            >
              <GraduationCap className="w-4 h-4 shrink-0" />
              <span>Gradebook</span>
            </button>

            <button
              type="button"
              onClick={() => setCalculatorOpen(true)}
              className="min-h-[44px] inline-flex items-center gap-1.5 text-xs lg:text-sm font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Calculator className="w-4 h-4 shrink-0" />
              <span>Calculator</span>
            </button>

            <button
              type="button"
              onClick={() => setFeedbackModalState({ open: true, initialTab: 'feedback' })}
              className="min-h-[44px] inline-flex items-center gap-1.5 text-xs lg:text-sm font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap cursor-pointer"
            >
              <MessageSquarePlus className="w-4 h-4 shrink-0" />
              <span>Feedback</span>
            </button>
          </nav>

          {/* Theme + Account */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            {isCloudConnected && user ? (
              <div className="inline-flex items-center gap-1.5 pl-1">
                {user.photoURL && !avatarFailed ? (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || 'Profile'}
                    referrerPolicy="no-referrer"
                    onError={() => setAvatarFailed(true)}
                    className="w-8 h-8 rounded-full object-cover border border-slate-200 dark:border-slate-700"
                  />
                ) : (
                  <div className="w-8 h-8 rounded-full bg-slate-200 dark:bg-slate-800 text-xs font-semibold flex items-center justify-center">
                    {userInitials}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  aria-label="Sign out"
                  title="Sign out"
                  className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            ) : isDemoSession && demoSessionId ? (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleOpenAuthModal}
                  className="min-h-[44px] px-3 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                >
                  <span className="inline-flex items-center gap-1">
                    <Sparkles className="w-3.5 h-3.5 text-[#2563EB]" />
                    <span>Sign In</span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  aria-label="Exit demo session"
                  className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleOpenAuthModal}
                className="min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
              >
                <CloudOff className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span>Sign In</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Offline Status Strip */}
      {!isOnline && (
        <div
          role="status"
          aria-live="polite"
          className="bg-amber-500/10 border-b border-amber-500/25 px-4 py-2"
        >
          <div className="max-w-4xl mx-auto flex items-center justify-center gap-2 text-xs font-medium text-amber-800 dark:text-amber-200 text-center">
            <WifiOff className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
            <span>
              Offline Mode — Cached handouts, flashcards, and quizzes work normally without internet.
            </span>
          </div>
        </div>
      )}

      {/* Auth / Setup Notice Strip */}
      {(authError || (isCloudConnected && firestoreSetupNotice && !dismissedSetupNotice)) && (
        <div
          role="alert"
          className="bg-amber-500/10 border-b border-amber-500/20 px-4 py-2"
        >
          <div className="max-w-4xl mx-auto flex items-center justify-between gap-3 text-xs font-medium text-amber-900 dark:text-amber-200">
            <span>{authError || firestoreSetupNotice}</span>
            <button
              type="button"
              onClick={() => {
                if (authError) setAuthError(null);
                else setDismissedSetupNotice(true);
              }}
              aria-label="Dismiss notice"
              className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded hover:bg-amber-500/20 cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Optional Guest-to-Cloud Import Banner */}
      {guestPendingNotesCount > 0 && isCloudConnected && (
        <div className="bg-blue-500/10 border-b border-blue-500/20 px-4 py-2.5">
          <div className="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-blue-900 dark:text-blue-200">
            <span>
              Move {guestPendingNotesCount} local{' '}
              {guestPendingNotesCount === 1 ? 'handout' : 'handouts'} into your account?
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={importingGuest}
                onClick={() => void handleImportGuestToCloud()}
                className="min-h-[44px] px-3 rounded-lg text-xs font-semibold bg-[#2563EB] text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
              >
                {importingGuest ? 'Moving...' : 'Move to Account'}
              </button>
              <button
                type="button"
                disabled={importingGuest}
                onClick={() => void handleDiscardGuestItems()}
                className="min-h-[44px] px-3 rounded-lg text-xs border border-blue-500/30 hover:bg-blue-500/15 cursor-pointer"
              >
                Discard
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 pb-20 md:pb-8">
        {activeWorkspaceView === 'chat' ? (
          <Suspense fallback={null}>
            <StudyChatView
              courses={courses}
              libraryNotes={notes}
              attachedNotes={attachedNotes}
              onAttachLibraryNote={handleAttachLibraryNote}
              onAttachCourseFolder={handleAttachCourseFolder}
              onAttachDeviceFiles={handleAttachDeviceFiles}
              onRemoveAttachment={handleRemoveAttachment}
              onClearAttachments={handleClearAttachments}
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
              draftPrompt={draftPrompt}
              onConsumeDraftPrompt={() => setDraftPrompt(null)}
              isCloudConnected={isCloudConnected}
              isOnline={isOnline}
              onSaveResponseAsNote={handleSaveResponseAsNote}
              onCreateFlashcardFromResponse={handleCreateFlashcardFromResponse}
            />
          </Suspense>
        ) : activeWorkspaceView === 'planner' ? (
          <Suspense fallback={null}>
            <StudyPlannerView
              courses={courses}
              notes={notes}
              todos={todos}
              isOnline={isOnline}
              onAddTodo={handleAddTodo}
              onAddMultipleTodos={handleAddMultipleTodos}
              onToggleTodo={handleToggleTodo}
              onDeleteTodo={handleDeleteTodo}
              onOpenNote={(note) => setReaderState({ note, initialTab: 'breakdown' })}
              onNotify={pushToast}
            />
          </Suspense>
        ) : (
          <LibraryView
            isCloudConnected={isCloudConnected}
            isOnline={isOnline}
            isDemoSession={isDemoSession}
            offlineNoteIds={offlineNoteIds}
            cachedQuizNoteIds={cachedQuizNoteIds}
            onConnectCloud={handleOpenAuthModal}
            onStartDemoSession={handleStartDemoSession}
            courses={courses}
            notes={notes}
            filter={libraryFilter}
            onFilterChange={setLibraryFilter}
            processingProgress={processingProgress}
            dropError={dropError}
            onClearDropError={() => setDropError(null)}
            onDropHandout={handleDropHandout}
            onOpenReader={(note, initialTab = 'breakdown') =>
              setReaderState({ note, initialTab })
            }
            onAskAi={handleAskAiAboutNote}
            onDeleteNote={handleDeleteNote}
            onNotify={pushToast}
          />
        )}
      </main>

      {/* Mobile More Tools Drawer (Gradebook, Calculator + Math AI, Feedback) */}
      {mobileToolsOpen && (
        <div
          className="md:hidden fixed inset-0 z-40 bg-slate-950/50"
          onClick={() => setMobileToolsOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="fixed bottom-16 inset-x-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-2xl p-2 grid grid-cols-1 gap-1"
          >
            <button
              type="button"
              onClick={() => {
                setMobileToolsOpen(false);
                setGradebookState({ open: true });
              }}
              className="min-h-[44px] px-3.5 rounded-xl flex items-center gap-3 text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <GraduationCap className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>Course Gradebook &amp; Exam Target</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileToolsOpen(false);
                setCalculatorOpen(true);
              }}
              className="min-h-[44px] px-3.5 rounded-xl flex items-center gap-3 text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Calculator className="w-4 h-4 text-[#2563EB] dark:text-blue-400 shrink-0" />
              <span>Calculator &amp; AI Math Solver</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileToolsOpen(false);
                setFeedbackModalState({ open: true, initialTab: 'feedback' });
              }}
              className="min-h-[44px] px-3.5 rounded-xl flex items-center gap-3 text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <MessageSquarePlus className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>Feedback &amp; Creator Contact</span>
            </button>
          </div>
        </div>
      )}

      {/* Mobile Bottom Nav Bar (>=44px tap height, 5 core tabs) */}
      <nav
        aria-label="Mobile workspace navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-40 h-14 bg-white dark:bg-[#111827] border-t border-slate-200 dark:border-slate-800 grid grid-cols-5"
      >
        <button
          type="button"
          onClick={() => {
            setMobileToolsOpen(false);
            setActiveWorkspaceView('library');
            setReaderState(null);
            setFlashcardsModalState({ open: false });
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
            activeWorkspaceView === 'library' &&
            !flashcardsModalState.open &&
            !gradebookState.open &&
            !calculatorOpen &&
            !feedbackModalState.open &&
            !mobileToolsOpen
              ? 'text-[#2563EB] dark:text-blue-400'
              : 'text-slate-600 dark:text-slate-300'
          }`}
        >
          <BookOpen className="w-4 h-4 shrink-0" />
          <span>Handouts</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setMobileToolsOpen(false);
            setActiveWorkspaceView('chat');
            setReaderState(null);
            setFlashcardsModalState({ open: false });
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
            activeWorkspaceView === 'chat' &&
            !flashcardsModalState.open &&
            !gradebookState.open &&
            !calculatorOpen &&
            !feedbackModalState.open &&
            !mobileToolsOpen
              ? 'text-[#2563EB] dark:text-blue-400'
              : 'text-slate-600 dark:text-slate-300'
          }`}
        >
          <MessageSquareText className="w-4 h-4 shrink-0" />
          <span>Ask AI</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setMobileToolsOpen(false);
            setActiveWorkspaceView('planner');
            setReaderState(null);
            setFlashcardsModalState({ open: false });
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
            activeWorkspaceView === 'planner' &&
            !flashcardsModalState.open &&
            !gradebookState.open &&
            !calculatorOpen &&
            !feedbackModalState.open &&
            !mobileToolsOpen
              ? 'text-[#2563EB] dark:text-blue-400'
              : 'text-slate-600 dark:text-slate-300'
          }`}
        >
          <Calendar className="w-4 h-4 shrink-0" />
          <span>Plan</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setMobileToolsOpen(false);
            setFlashcardsModalState({ open: true });
          }}
          className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
            flashcardsModalState.open
              ? 'text-[#2563EB] dark:text-blue-400'
              : 'text-slate-600 dark:text-slate-300'
          }`}
        >
          <Layers className="w-4 h-4 shrink-0" />
          <span>Cards</span>
        </button>

        <button
          type="button"
          onClick={() => setMobileToolsOpen((o) => !o)}
          className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
            mobileToolsOpen ||
            gradebookState.open ||
            calculatorOpen ||
            feedbackModalState.open
              ? 'text-[#2563EB] dark:text-blue-400'
              : 'text-slate-600 dark:text-slate-300'
          }`}
        >
          <Menu className="w-4 h-4 shrink-0" />
          <span>More</span>
        </button>
      </nav>

      <Suspense fallback={null}>
        {readerState?.note && (
          <DocumentReaderModal
            storageUserId={activeUserId}
            isCloudConnected={isCloudConnected}
            isOnline={isOnline}
            isOfflineReady={offlineNoteIds.has(readerState.note.id)}
            note={readerState.note}
            initialViewMode={readerState.initialTab}
            courseColor={courseColorMap.get(readerState.note.courseCode.toUpperCase())}
            flashcards={flashcards}
            onClose={() => setReaderState(null)}
            onUpdateNote={handleUpdateNote}
            onCreateFlashcard={handleCreateFlashcard}
            onReviewFlashcard={handleReviewFlashcard}
            onDeleteFlashcard={handleDeleteFlashcard}
            onAskAi={handleAskAiAboutNote}
            onMasterNote={handleMasterNote}
          />
        )}

        {flashcardsModalState.open && (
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
        )}

        {gradebookState.open && (
          <CourseGradebookModal
            open={gradebookState.open}
            courses={courses}
            assessments={assessments}
            initialCourseCode={gradebookState.courseCode}
            onClose={() => setGradebookState({ open: false })}
            onAddAssessment={handleAddAssessment}
            onUpdateAssessment={handleUpdateAssessment}
            onDeleteAssessment={handleDeleteAssessment}
            onAddToPlanner={handleAddTodo}
          />
        )}

        {calculatorOpen && (
          <CalculatorDrawer
            open={calculatorOpen}
            onClose={() => setCalculatorOpen(false)}
            onAskTutor={(questionText) => {
              setCalculatorOpen(false);
              setDraftPrompt(questionText);
              setActiveWorkspaceView('chat');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        )}

        {feedbackModalState.open && (
          <FeedbackContactModal
            open={feedbackModalState.open}
            initialTab={feedbackModalState.initialTab}
            isCloudConnected={isCloudConnected}
            userUid={user?.uid}
            userEmail={user?.email}
            activeWorkspaceTab={activeWorkspaceView}
            onClose={() => setFeedbackModalState((prev) => ({ ...prev, open: false }))}
            onOpenAuth={handleOpenAuthModal}
            onSuccessToast={(msg) => pushToast(msg, 'success')}
          />
        )}
      </Suspense>

      <AuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onAuthSuccess={(message) => pushToast(message, 'success')}
        onStartDemoSession={handleStartDemoSession}
        demoActive={isDemoSession}
      />

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
