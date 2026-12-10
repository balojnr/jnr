import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { collection, limit, onSnapshot, query, where } from 'firebase/firestore';
import {
  BookOpen,
  Calculator,
  CalendarClock,
  CheckCircle2,
  Cloud,
  CloudOff,
  HardDrive,
  Loader2,
  LogOut,
  MessageSquarePlus,
  MessageSquareText,
  Moon,
  Share2,
  Sparkles,
  Sun,
  Trash2,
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
import { blobToBase64String, processFileForUpload } from './lib/fileProcessor';
import { decodeCourseShareToken } from './lib/shareCourse';
import { getCanonicalAppShareUrl, handleShareLink } from './lib/shareUrl';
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
  resolveNoteBlob,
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
  computeNextSm2Schedule,
  getTodayDateKey,
  inferMimeType,
  isPptxNote,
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
import { AuthModal } from './components/AuthModal';
import { LibraryView, type LibraryFilter } from './components/LibraryView';
import type {
  PracticeMode,
  QuizCompletionMeta,
  QuizSubmissionStatus,
} from './components/PracticeModal';
import { PWAInstallButton } from './components/PWAInstallButton';
import { ToastContainer, type ToastItem } from './components/ToastContainer';
import {
  clearOfflineFileCache,
  formatOfflineSizeMb,
  getOfflineCacheStats,
  listCachedQuantNoteIds,
  listCachedQuizNoteIds,
  subscribeOfflineCacheChanges,
} from './lib/offlineFiles';

const CalculatorDrawer = lazy(() =>
  import('./components/CalculatorDrawer').then((m) => ({ default: m.CalculatorDrawer }))
);
const CourseGradebookModal = lazy(() =>
  import('./components/CourseGradebookModal').then((m) => ({ default: m.CourseGradebookModal }))
);
const DocumentReaderModal = lazy(() =>
  import('./components/DocumentReaderModal').then((m) => ({ default: m.DocumentReaderModal }))
);
const FlashcardsModal = lazy(() =>
  import('./components/FlashcardsModal').then((m) => ({ default: m.FlashcardsModal }))
);
const PracticeModal = lazy(() =>
  import('./components/PracticeModal').then((m) => ({ default: m.PracticeModal }))
);
const StudyChatView = lazy(() =>
  import('./components/StudyChatView').then((m) => ({ default: m.StudyChatView }))
);
const StudyPlannerView = lazy(() =>
  import('./components/StudyPlannerView').then((m) => ({ default: m.StudyPlannerView }))
);
const UploadNoteModal = lazy(() =>
  import('./components/UploadNoteModal').then((m) => ({ default: m.UploadNoteModal }))
);
const FeedbackContactModal = lazy(() =>
  import('./components/FeedbackContactModal').then((m) => ({ default: m.FeedbackContactModal }))
);

type ActiveTab = 'library' | 'chat' | 'planner';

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

export default function App() {
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    const saved = safeStorageGet('klasvault_theme') || safeStorageGet('docvault_theme');
    return saved ? saved === 'dark' : true;
  });

  const [activeTab, setActiveTab] = useState<ActiveTab>('library');
  const [libraryFilter, setLibraryFilter] = useState<LibraryFilter>('all');

  // Auth & isolated demo session state
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [profileReadyUid, setProfileReadyUid] = useState<string | null>(null);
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
  const [cloudQuizAttempts, setCloudQuizAttempts] = useState<QuizResultRecord[]>([]);
  const [cloudTodos, setCloudTodos] = useState<StudyTodoItem[]>([]);
  const [cloudFlashcards, setCloudFlashcards] = useState<Flashcard[]>([]);
  const [cloudAssessments, setCloudAssessments] = useState<CourseAssessment[]>([]);

  // Modals, Slide-Over Calculator & Shared Course Import
  const [calculatorOpen, setCalculatorOpen] = useState(false);
  const [calculatorMounted, setCalculatorMounted] = useState(false);
  const [feedbackModalState, setFeedbackModalState] = useState<{
    open: boolean;
    initialTab: 'feedback' | 'contact';
  }>({ open: false, initialTab: 'feedback' });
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
  const [isChatStreaming, setIsChatStreaming] = useState(false);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [offlineNoteIds, setOfflineNoteIds] = useState<Set<string>>(() => new Set());
  const [offlineCacheStats, setOfflineCacheStats] = useState<{
    fileCount: number;
    totalBytes: number;
  }>({ fileCount: 0, totalBytes: 0 });
  const [cachedQuizNoteIds, setCachedQuizNoteIds] = useState<Set<string>>(() => new Set());
  const [cachedQuantNoteIds, setCachedQuantNoteIds] = useState<Set<string>>(() => new Set());
  const [storageMenuOpen, setStorageMenuOpen] = useState(false);
  const [clearingOfflineCache, setClearingOfflineCache] = useState(false);
  const [sharingAppLink, setSharingAppLink] = useState(false);
  const storageMenuRef = useRef<HTMLDivElement | null>(null);
  const [pendingCloudOps, setPendingCloudOps] = useState(0);
  const [snapshotSyncState, setSnapshotSyncState] = useState<'synced' | 'syncing' | 'offline'>(
    'synced'
  );
  const snapshotMetaRef = useRef<
    Record<string, { hasPendingWrites: boolean; fromCache: boolean }>
  >({});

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

  const refreshOfflineCacheState = useCallback(
    async (targetUid: string) => {
      try {
        const stats = await getOfflineCacheStats(targetUid);
        setOfflineNoteIds(new Set(stats.noteIds));
        setOfflineCacheStats({
          fileCount: stats.fileCount,
          totalBytes: stats.totalBytes,
        });
      } catch {
        // Ignore IndexedDB inspection errors
      }
      setCachedQuizNoteIds(new Set(listCachedQuizNoteIds(targetUid)));
      setCachedQuantNoteIds(new Set(listCachedQuantNoteIds(targetUid)));
    },
    []
  );

  useEffect(() => {
    void refreshOfflineCacheState(activeUserId);
    const unsub = subscribeOfflineCacheChanges(() => {
      void refreshOfflineCacheState(activeUserId);
    });
    return unsub;
  }, [activeUserId, notes.length, refreshOfflineCacheState]);

  useEffect(() => {
    if (!storageMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (
        storageMenuRef.current &&
        !storageMenuRef.current.contains(event.target as Node)
      ) {
        setStorageMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setStorageMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [storageMenuOpen]);

  const handleClearOfflineCache = useCallback(async () => {
    if (clearingOfflineCache) return;
    setClearingOfflineCache(true);
    try {
      const removed = await clearOfflineFileCache(activeUserId);
      await refreshOfflineCacheState(activeUserId);
      pushToast(
        removed > 0
          ? `Cleared offline file cache (${removed} ${removed === 1 ? 'file' : 'files'} removed). Notes and flashcards remain intact.`
          : 'Offline file cache is already empty.',
        'info'
      );
    } catch {
      pushToast('Could not clear offline file cache. Please try again.', 'error');
    } finally {
      setClearingOfflineCache(false);
    }
  }, [activeUserId, clearingOfflineCache, pushToast, refreshOfflineCacheState]);

  const handleShareKlasVault = useCallback(async () => {
    if (sharingAppLink) return;
    setSharingAppLink(true);
    try {
      const result = await handleShareLink({
        title: 'KlasVault',
        text: 'Check out KlasVault — AI Study Vault for University Course Notes & Flashcards',
        url: getCanonicalAppShareUrl(),
      });
      if (result.status === 'cancelled') return;
      if (result.status === 'copied') {
        pushToast('Link copied to clipboard!', 'success');
      } else if (result.status === 'shared') {
        pushToast('Shared KlasVault link!', 'success');
      } else {
        pushToast('Unable to copy link automatically.', 'error');
      }
    } finally {
      setSharingAppLink(false);
    }
  }, [pushToast, sharingAppLink]);

  const updateCollectionMeta = useCallback(
    (key: string, hasPendingWrites: boolean, fromCache: boolean) => {
      snapshotMetaRef.current[key] = { hasPendingWrites, fromCache };
      const values = Object.values(snapshotMetaRef.current);
      const anyPending = values.some((v) => v.hasPendingWrites);
      const allFromCache = values.length > 0 && values.every((v) => v.fromCache);
      if (anyPending) {
        setSnapshotSyncState('syncing');
      } else if (allFromCache) {
        setSnapshotSyncState('offline');
      } else {
        setSnapshotSyncState('synced');
        setAuthError((prev) =>
          prev &&
          (prev.toLowerCase().includes('permission denied') ||
            prev.toLowerCase().includes('offline'))
            ? null
            : prev
        );
      }
    },
    []
  );

  useEffect(() => {
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      const msg = reason instanceof Error ? reason.message : String(reason || '');
      const stack = reason instanceof Error ? reason.stack || '' : '';
      // Vite HMR WebSocket is intentionally disabled in preview environments
      if (
        msg.includes('WebSocket closed without opened') ||
        stack.includes('@vite/client')
      ) {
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
    setCloudQuizAttempts([]);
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
    snapshotMetaRef.current = {};
    setSnapshotSyncState('synced');
    autoSyncedLocalChatsRef.current.clear();
  }, []);

  useEffect(() => {
    if (!auth || !firebaseConfigStatus.isValid) {
      const savedDemo = safeStorageGet('klasvault_demo_session_id');
      const activeDemo = savedDemo && savedDemo.startsWith('demo_user_') ? savedDemo : null;
      const nextUid = activeDemo || 'guest';

      loadedForUidRef.current = null;
      resetWorkspaceState();
      setAvatarFailed(false);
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
      setLocalTodos(scoped.todos);
      setLocalFlashcards(scoped.flashcards);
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

      // Clear all in-memory state before loading the new user's scoped namespace
      loadedForUidRef.current = null;
      resetWorkspaceState();
      setAvatarFailed(false);
      setProfileReadyUid(null);
      setUser(currentUser);
      if (currentUser) {
        setDemoSessionId(null);
      } else {
        setDemoSessionId(activeDemo);
      }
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

      if (currentUser) {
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
            if (isFirestoreUnavailableError(err)) {
              setSnapshotSyncState('offline');
              void diagnoseFirestoreSetupOnce();
              return;
            }
            const detail = formatExactError(err);
            const isPermDenied = detail.toLowerCase().includes('permission denied') || detail.toLowerCase().includes('missing or insufficient permissions');
            const friendly = isPermDenied
              ? `Permission denied on Firebase project "${firebaseConfigStatus.projectId || 'your project'}" (database "${firebaseConfigStatus.databaseId}"). Publish the updated firestore.rules in Firebase Console → Firestore Database → Rules.`
              : detail;
            pushToast(friendly, 'error');
            setAuthError(friendly);
          });
      }
    });
    return () => unsub();
  }, [resetWorkspaceState, pushToast]);

  // Strict per-user Firestore listeners under users/{userId}/courses, notes, and chats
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
    const chatsQuery = query(
      collection(db, 'users', uid, 'chats'),
      where('ownerId', '==', uid),
      limit(60)
    );
    const todosQuery = query(
      collection(db, 'users', uid, 'todos'),
      where('ownerId', '==', uid),
      limit(200)
    );
    const flashcardsQuery = query(
      collection(db, 'users', uid, 'flashcards'),
      where('ownerId', '==', uid),
      limit(400)
    );
    const assessmentsQuery = query(
      collection(db, 'users', uid, 'assessments'),
      where('ownerId', '==', uid),
      limit(200)
    );
    const attemptsQuery = query(
      collection(db, 'users', uid, 'attempts'),
      where('ownerId', '==', uid),
      limit(100)
    );

    const handleListenerError = (error: unknown, path: string) => {
      if (isFirestoreUnavailableError(error)) {
        setSnapshotSyncState('offline');
        void diagnoseFirestoreSetupOnce();
        console.warn(`Firestore listener paused (${path}):`, error);
        return;
      }
      const msg = error instanceof Error ? error.message : String(error || '');
      if (msg.toLowerCase().includes('missing or insufficient permissions')) {
        setAuthError(
          `Permission denied on Firebase project "${firebaseConfigStatus.projectId || 'your project'}" (database "${firebaseConfigStatus.databaseId}"). Open Firebase Console → Firestore Database → Rules and publish the updated firestore.rules.`
        );
      }
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // Structured diagnostic already logged; prevent uncaught async callback crash
      }
    };

    const unsubCourses = onSnapshot(
      coursesQuery,
      { includeMetadataChanges: true },
      (snapshot) => {
        updateCollectionMeta(
          'courses',
          snapshot.metadata.hasPendingWrites,
          snapshot.metadata.fromCache
        );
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
      (error) => handleListenerError(error, `users/${uid}/courses`)
    );

    const unsubNotes = onSnapshot(
      notesQuery,
      { includeMetadataChanges: true },
      (snapshot) => {
        updateCollectionMeta(
          'notes',
          snapshot.metadata.hasPendingWrites,
          snapshot.metadata.fromCache
        );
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
      (error) => handleListenerError(error, `users/${uid}/notes`)
    );

    const unsubChats = onSnapshot(
      chatsQuery,
      { includeMetadataChanges: true },
      (snapshot) => {
        updateCollectionMeta(
          'chats',
          snapshot.metadata.hasPendingWrites,
          snapshot.metadata.fromCache
        );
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
      (error) => handleListenerError(error, `users/${uid}/chats`)
    );

    const unsubTodos = onSnapshot(
      todosQuery,
      { includeMetadataChanges: true },
      (snapshot) => {
        updateCollectionMeta(
          'todos',
          snapshot.metadata.hasPendingWrites,
          snapshot.metadata.fromCache
        );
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
      (error) => handleListenerError(error, `users/${uid}/todos`)
    );

    const unsubFlashcards = onSnapshot(
      flashcardsQuery,
      { includeMetadataChanges: true },
      (snapshot) => {
        updateCollectionMeta(
          'flashcards',
          snapshot.metadata.hasPendingWrites,
          snapshot.metadata.fromCache
        );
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
      (error) => handleListenerError(error, `users/${uid}/flashcards`)
    );

    const unsubAssessments = onSnapshot(
      assessmentsQuery,
      { includeMetadataChanges: true },
      (snapshot) => {
        updateCollectionMeta(
          'assessments',
          snapshot.metadata.hasPendingWrites,
          snapshot.metadata.fromCache
        );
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
      (error) => handleListenerError(error, `users/${uid}/assessments`)
    );

    const unsubAttempts = onSnapshot(
      attemptsQuery,
      { includeMetadataChanges: true },
      (snapshot) => {
        updateCollectionMeta(
          'attempts',
          snapshot.metadata.hasPendingWrites,
          snapshot.metadata.fromCache
        );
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
        if (isFirestoreUnavailableError(error)) {
          setSnapshotSyncState('offline');
          return;
        }
        const msg = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
        if (msg.includes('missing or insufficient permissions')) {
          console.warn(
            'Firestore attempts collection awaiting updated firestore.rules publish; local quiz outbox remains active.'
          );
          return;
        }
        handleListenerError(error, `users/${uid}/attempts`);
      }
    );

    return () => {
      unsubCourses();
      unsubNotes();
      unsubChats();
      unsubTodos();
      unsubFlashcards();
      unsubAssessments();
      unsubAttempts();
    };
  }, [authReady, user, updateCollectionMeta]);

  // Automatically flush any queued offline quiz submissions once connected/online
  useEffect(() => {
    if (!authReady || !isOnline) return;
    if (isCloudConnected && (!user || profileReadyUid !== user.uid)) return;

    const ownerId = activeUserId;
    const cloudReady = Boolean(isCloudConnected && user);
    void flushPendingSubmissions(ownerId, cloudReady, (syncedRecord) => {
      setLocalQuizResults((prev) => {
        const filtered = prev.filter((r) => r.id !== syncedRecord.id);
        return [syncedRecord, ...filtered];
      });
    }).then(({ syncedCount }) => {
      if (syncedCount > 0) {
        pushToast(
          `Synced ${syncedCount} saved quiz ${syncedCount === 1 ? 'attempt' : 'attempts'} from offline queue.`,
          'success'
        );
      }
    });
  }, [authReady, isOnline, isCloudConnected, user, profileReadyUid, activeUserId, pushToast, cloudQuizAttempts.length]);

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
    if (!isCloudConnected || !activeChatId || isChatStreaming) return;
    const isStreamingPlaceholder = chatMessages.some(
      (m) => m.role === 'assistant' && m.text === ''
    );
    if (isStreamingPlaceholder) return;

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
  }, [isCloudConnected, activeChatId, isChatStreaming, cloudChats, chatMessages, notes]);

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
          formatExactError(err) ||
            'Unable to import this shared course right now. Please try again.'
        );
      } finally {
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete('courseShare');
        window.history.replaceState({}, '', cleanUrl.toString());
      }
    })();
  }, [authReady, pendingShareToken, isCloudConnected, user, profileReadyUid, activeUserId, courses, notes]);

  const handlePublishNote = useCallback(
    async (payload: {
      file: File;
      courseCode: string;
      title: string;
      topics: string[];
      contentText: string;
      slideCount?: number;
      warning?: string;
      signal?: AbortSignal;
      onMilestone?: (pct: number, status?: string) => void;
    }): Promise<LectureNote> => {
      if (payload.signal?.aborted) {
        throw new DOMException('Upload aborted', 'AbortError');
      }

      const cleanCode = normalizeCourseCode(payload.courseCode);
      const now = Date.now();
      const noteId = generateId('note');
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

      if (isCloudConnected && user) {
        const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
        if (!onlineNow) {
          // Firestore persistent cache applies writes immediately to onSnapshot and syncs when online.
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
          payload.onMilestone?.(100, 'Saved offline');
          pushToast(
            'Note & file saved offline on this device — cloud sync will resume when back online.',
            'info'
          );
          if (payload.warning) {
            pushToast(payload.warning, 'info', 8500);
          }
          return newNote;
        }

        setPendingCloudOps((c) => c + 1);
        try {
          payload.onMilestone?.(80, 'Saving note to Firestore...');

          if (profileReadyUid !== user.uid) {
            await withUploadTimeout(
              ensureUserProfile(user),
              35_000,
              'Verifying user profile'
            );
            setProfileReadyUid(user.uid);
          }

          if (payload.signal?.aborted) {
            throw new DOMException('Upload aborted', 'AbortError');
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
            'Saving note to Firestore'
          );

          payload.onMilestone?.(88, 'Syncing file...');
          const syncResult = await uploadCloudNoteFile(
            user.uid,
            newNote,
            payload.file,
            (pct) => payload.onMilestone?.(pct, 'Uploading file to Storage...'),
            payload.signal
          );

          payload.onMilestone?.(100, 'Complete');
          pushToast(
            syncResult === 'failed'
              ? 'Note saved to your private Vault (text synced across devices)'
              : 'Note saved to your private Vault',
            'success'
          );
          if (payload.warning) {
            pushToast(payload.warning, 'info', 8500);
          }
        } catch (cloudErr) {
          console.error('Cloud upload failed:', cloudErr);
          throw cloudErr;
        } finally {
          setPendingCloudOps((c) => Math.max(0, c - 1));
        }
      } else {
        if (newCourse) {
          setLocalCourses((prev) =>
            [...prev, newCourse].sort((a, b) => a.code.localeCompare(b.code))
          );
        }
        setLocalNotes((prev) => [newNote, ...prev]);
        payload.onMilestone?.(100, 'Saved locally');
        pushToast('Note saved locally. Sign in with Google to sync across devices.', 'info');
        if (payload.warning) {
          pushToast(payload.warning, 'info', 8500);
        }
      }

      return newNote;
    },
    [activeUserId, courses, isCloudConnected, profileReadyUid, pushToast, user]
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

    if (isCloudConnected && user && onlineNow && profileReadyUid !== user.uid) {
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
        if (onlineNow) {
          await createCloudCourse(user.uid, courseId, cleanCode, cleanCode, color);
        } else {
          void createCloudCourse(user.uid, courseId, cleanCode, cleanCode, color).catch(() => {});
        }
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
    const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
    if (isCloudConnected && user) {
      if (onlineNow) {
        await deleteCloudNote(user.uid, note);
      } else {
        void deleteCloudNote(user.uid, note).catch(() => {});
      }
    } else {
      setLocalNotes((prev) => prev.filter((n) => n.id !== note.id));
    }
    await deleteFileBlob(activeUserId, note.id);
    setChatAttachments((prev) => prev.filter((a) => a.id !== note.id));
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

      // 1. Persist immediately to durable IndexedDB outbox BEFORE any network calls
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
        setReaderNote((prev) =>
          prev && prev.id === note.id
            ? {
                ...prev,
                mastered: prev.mastered || passed,
                masteredAtMs: passed ? now : prev.masteredAtMs,
                lastQuizScore: finalScore,
                lastQuizTotal: finalTotal,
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
                  lastQuizScore: finalScore,
                  lastQuizTotal: finalTotal,
                },
              }
            : prev
        );
      };

      applyNoteMasteryLocal(score, total, passedLocally);

      // 2. Sync to authoritative grading endpoint + Firestore (or drain immediately on reconnect)
      const cloudReady = Boolean(isCloudConnected && user);
      try {
        if (cloudReady && user && profileReadyUid !== user.uid) {
          await ensureUserProfile(user);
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
        console.warn('Quiz submission queued offline:', err);
        pushToast(
          'Quiz answers saved safely on this device and will sync automatically when back online.',
          'info'
        );
        return {
          syncStatus: 'pending',
          verified: false,
          score,
          total,
        };
      }
    },
    [activeUserId, isCloudConnected, profileReadyUid, pushToast, user]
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
        setPendingCloudOps((c) => c + 1);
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
          } finally {
            setPendingCloudOps((c) => Math.max(0, c - 1));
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
      const trimmedText = (note.contentText || '').trim();
      const resolvedMime = inferMimeType(note.fileName, note.mimeType);
      const isPptx = isPptxNote({ fileName: note.fileName, mimeType: resolvedMime });
      const needsBinaryFallback =
        !isPptx &&
        (trimmedText.length < 40 ||
          trimmedText.startsWith('Original file "') ||
          trimmedText.startsWith('Word document saved in your private Vault.'));

      // Attach optimistically right away so 1-click "Send to AI Chat" has zero UI lag
      setChatAttachments((prev) => {
        if (prev.some((a) => a.id === note.id)) return prev;
        return [
          ...prev,
          {
            id: note.id,
            title: note.title,
            courseCode: note.courseCode,
            fileName: note.fileName,
            mimeType: resolvedMime,
            fileSize: note.fileSize,
            contentText: note.contentText,
            source: 'library',
          },
        ];
      });

      if (needsBinaryFallback) {
        try {
          const blob = await resolveNoteBlob(activeUserId, isCloudConnected, note);
          if (blob && blob.size <= VAULT_LIMITS.MAX_FILE_BYTES) {
            const base64Data = await blobToBase64String(blob);
            if (base64Data) {
              setChatAttachments((prev) =>
                prev.map((a) => (a.id === note.id ? { ...a, base64Data } : a))
              );
            }
          }
        } catch (err) {
          console.warn('Attach library note warning:', err);
          setAuthError(
            'Unable to read the original file for this note. Attaching its text summary instead.'
          );
        }
      }
    },
    [activeUserId, isCloudConnected]
  );

  const handleAttachCourseFolder = useCallback(
    async (courseCode: string) => {
      const matching = notes.filter(
        (n) => n.courseCode.toUpperCase() === courseCode.toUpperCase()
      );
      matching.forEach((note) => {
        void handleAttachLibraryNote(note);
      });
      setExamCramMode(true);
    },
    [notes, handleAttachLibraryNote]
  );

  const handleExamCramCourse = useCallback(
    async (courseCode: string) => {
      void handleAttachCourseFolder(courseCode);
      setActiveTab('chat');
    },
    [handleAttachCourseFolder]
  );

  const handleAskAIWithNote = useCallback(
    async (note: LectureNote) => {
      void handleAttachLibraryNote(note);
      setActiveTab('chat');
    },
    [handleAttachLibraryNote]
  );

  const handleSendUploadedNotesToChat = useCallback(
    (uploadedNotes: LectureNote[]) => {
      for (const note of uploadedNotes) {
        void handleAttachLibraryNote(note);
      }
      if (uploadedNotes.length > 1) {
        setExamCramMode(true);
      }
      setActiveTab('chat');
    },
    [handleAttachLibraryNote]
  );

  const handleAttachDeviceFiles = useCallback(async (files: FileList | File[]) => {
    const fileArray = Array.from(files);
    for (const file of fileArray) {
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 35_000);
      try {
        const processed = await processFileForUpload(file, { signal: controller.signal });
        const attId = generateId('device');
        if (processed.warning) {
          pushToast(processed.warning, 'info', 8500);
        }

        setChatAttachments((prev) => [
          ...prev,
          {
            id: attId,
            title: file.name.replace(/\.[^/.]+$/, '') || file.name,
            courseCode: 'Uploaded',
            fileName: processed.file.name,
            mimeType: processed.mimeType,
            fileSize: processed.file.size,
            contentText: processed.contentText,
            base64Data: processed.base64Data,
            source: 'device',
          },
        ]);
      } catch (err) {
        console.warn('Attach device file warning:', err);
        const reason =
          err instanceof DOMException && err.name === 'AbortError'
            ? `Processing "${file.name}" timed out after 35 seconds.`
            : err instanceof Error
            ? err.message
            : `Could not read "${file.name}". Please check the file and try again.`;
        setAuthError(reason);
      } finally {
        window.clearTimeout(timeoutId);
      }
    }
  }, [pushToast]);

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

      const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
      if (isCloudConnected && user) {
        if (onlineNow) {
          if (profileReadyUid !== user.uid) {
            await ensureUserProfile(user);
            setProfileReadyUid(user.uid);
          }
          await createCloudTodo(user.uid, newTodo);
        } else {
          void createCloudTodo(user.uid, newTodo).catch(() => {});
        }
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
      const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;

      if (isCloudConnected && user) {
        if (onlineNow) {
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
          items.forEach((payload, idx) => {
            void createCloudTodo(user.uid, {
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
            }).catch(() => {});
          });
        }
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
      const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
      if (isCloudConnected && user) {
        if (onlineNow) {
          await toggleCloudTodo(user.uid, todo.id, nextCompleted);
        } else {
          void toggleCloudTodo(user.uid, todo.id, nextCompleted).catch(() => {});
        }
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
      const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
      if (isCloudConnected && user) {
        if (onlineNow) {
          await deleteCloudTodo(user.uid, todo.id);
        } else {
          void deleteCloudTodo(user.uid, todo.id).catch(() => {});
        }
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
      if (isCloudConnected && user) {
        if (onlineNow) {
          if (profileReadyUid !== user.uid) {
            await ensureUserProfile(user);
            setProfileReadyUid(user.uid);
          }
          await createCloudFlashcard(user.uid, card);
        } else {
          void createCloudFlashcard(user.uid, card).catch(() => {});
        }
      } else {
        setLocalFlashcards((prev) => [card, ...prev]);
      }
    },
    [activeUserId, isCloudConnected, profileReadyUid, user]
  );

  const handleReviewFlashcard = useCallback(
    async (card: Flashcard, rating: FlashcardRating) => {
      const next = computeNextSm2Schedule(card, rating);
      const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
      if (isCloudConnected && user) {
        if (onlineNow) {
          await reviewCloudFlashcard(user.uid, card.id, next);
        } else {
          void reviewCloudFlashcard(user.uid, card.id, next).catch(() => {});
        }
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
      const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
      if (isCloudConnected && user) {
        if (onlineNow) {
          await deleteCloudFlashcard(user.uid, card.id);
        } else {
          void deleteCloudFlashcard(user.uid, card.id).catch(() => {});
        }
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
      const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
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
        if (onlineNow) {
          if (profileReadyUid !== user.uid) {
            await ensureUserProfile(user);
            setProfileReadyUid(user.uid);
          }
          await createCloudAssessment(user.uid, item);
        } else {
          void createCloudAssessment(user.uid, item).catch(() => {});
        }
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
      const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
      if (isCloudConnected && user) {
        if (onlineNow) {
          await updateCloudAssessment(user.uid, updated);
        } else {
          void updateCloudAssessment(user.uid, updated).catch(() => {});
        }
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
      const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
      if (isCloudConnected && user) {
        if (onlineNow) {
          await deleteCloudAssessment(user.uid, assessment.id);
        } else {
          void deleteCloudAssessment(user.uid, assessment.id).catch(() => {});
        }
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
        formatExactError(err) ||
          'Unable to move all guest items to your Google account right now. Your guest items remain saved on this device.'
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

  const handleOpenAuthModal = () => {
    setAuthError(null);
    setAuthModalOpen(true);
  };

  const handleStartDemoSession = useCallback(() => {
    const nextDemoId = `demo_user_${Math.random().toString(36).slice(2, 8)}`;
    try {
      window.localStorage.setItem('klasvault_demo_session_id', nextDemoId);
    } catch {
      // Ignore storage errors
    }
    loadedForUidRef.current = null;
    resetWorkspaceState();
    setDemoSessionId(nextDemoId);
    const scoped = loadUserScopedLibrary(nextDemoId);
    loadedForUidRef.current = nextDemoId;
    setLocalCourses(scoped.courses);
    setLocalNotes(scoped.notes);
    setLocalChats(scoped.chats);
    setLocalQuizResults(scoped.quizResults);
    setLocalTodos(scoped.todos);
    setLocalFlashcards(scoped.flashcards);
    setLocalAssessments(scoped.assessments);
    pushToast(`Demo session active (${nextDemoId}) — isolated local storage ready.`, 'info');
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
      setLocalTodos(guestScoped.todos);
      setLocalFlashcards(guestScoped.flashcards);
      setLocalAssessments(guestScoped.assessments);
      pushToast('Exited demo session', 'info');
      return;
    }
    try {
      await signOutCurrentUser();
      pushToast('Signed out', 'info');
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
    <div className="min-h-screen bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100 flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-40 h-14 sm:h-16 bg-white dark:bg-[#111827] border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6">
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
            <div className="hidden sm:block">
              <PWAInstallButton compact />
            </div>

            <button
              type="button"
              onClick={() => setFeedbackModalState({ open: true, initialTab: 'feedback' })}
              aria-label="Send feedback or contact creator"
              title="Feedback & Contact"
              className="hidden md:inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <MessageSquarePlus className="w-4 h-4 shrink-0" />
              <span>Feedback</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setCalculatorMounted(true);
                setCalculatorOpen((open) => !open);
              }}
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

            {/* Offline Storage & App Settings Popover */}
            <div ref={storageMenuRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setStorageMenuOpen((open) => !open);
                  void refreshOfflineCacheState(activeUserId);
                }}
                aria-label="Offline storage and app settings"
                aria-expanded={storageMenuOpen}
                title={`Offline Storage (${formatOfflineSizeMb(offlineCacheStats.totalBytes)})`}
                className={`inline-flex items-center gap-1.5 p-2 sm:px-2.5 sm:py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                  storageMenuOpen
                    ? 'border-blue-500/40 bg-blue-600/10 text-blue-600 dark:text-blue-400'
                    : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <HardDrive className="w-4 h-4 shrink-0" />
                {offlineCacheStats.fileCount > 0 && (
                  <span className="hidden lg:inline font-mono tabular-nums text-[11px]">
                    {formatOfflineSizeMb(offlineCacheStats.totalBytes)}
                  </span>
                )}
              </button>

              {storageMenuOpen && (
                <div
                  role="dialog"
                  aria-label="Offline storage settings"
                  className="absolute right-0 top-full mt-2 w-72 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-4 shadow-2xl z-50"
                >
                  <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-slate-800">
                    <div className="flex items-center gap-2">
                      <HardDrive className="w-4 h-4 text-emerald-500 shrink-0" />
                      <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        Offline Study Storage
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setStorageMenuOpen(false)}
                      aria-label="Close storage menu"
                      className="p-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="py-3 space-y-2 text-xs">
                    <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                      <span>Saved files on device</span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                        {offlineCacheStats.fileCount}{' '}
                        {offlineCacheStats.fileCount === 1 ? 'file' : 'files'} ·{' '}
                        {formatOfflineSizeMb(offlineCacheStats.totalBytes)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                      <span>Cached quizzes &amp; labs</span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                        {cachedQuizNoteIds.size + cachedQuantNoteIds.size}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed pt-1">
                      Saved PDF, DOCX, PPTX files stay readable even when mobile data is off.
                    </p>
                  </div>

                  <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                    <button
                      type="button"
                      disabled={clearingOfflineCache || offlineCacheStats.fileCount === 0}
                      onClick={() => void handleClearOfflineCache()}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400 hover:bg-red-500/20 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer transition-colors"
                    >
                      {clearingOfflineCache ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>
                        {offlineCacheStats.fileCount === 0
                          ? 'Offline File Cache Empty'
                          : 'Clear Offline File Cache'}
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={sharingAppLink}
                      onClick={() => void handleShareKlasVault()}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer transition-colors"
                    >
                      {sharingAppLink ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-500 shrink-0" />
                      ) : (
                        <Share2 className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                      )}
                      <span>{sharingAppLink ? 'Sharing...' : 'Share KlasVault Link'}</span>
                    </button>

                    <PWAInstallButton fullWidth />
                  </div>
                </div>
              )}
            </div>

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
              <div className="inline-flex items-center gap-2 pl-2 border-l border-slate-200 dark:border-slate-800">
                {(() => {
                  const effectiveSync = !isOnline
                    ? 'offline'
                    : pendingCloudOps > 0 || snapshotSyncState === 'syncing'
                    ? 'syncing'
                    : snapshotSyncState;
                  if (effectiveSync === 'offline') {
                    return (
                      <span
                        title="Offline cached locally — changes will sync automatically when reconnected"
                        className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-amber-500/30 bg-amber-500/10 text-[11px] font-medium text-amber-700 dark:text-amber-300 whitespace-nowrap"
                      >
                        <CloudOff className="w-3 h-3 shrink-0" />
                        <span>Offline cached</span>
                      </span>
                    );
                  }
                  if (effectiveSync === 'syncing') {
                    return (
                      <span
                        title="Syncing notes & chats across your devices..."
                        className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-blue-500/30 bg-blue-500/10 text-[11px] font-medium text-blue-700 dark:text-blue-300 whitespace-nowrap"
                      >
                        <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                        <span>Syncing...</span>
                      </span>
                    );
                  }
                  return (
                    <span
                      title={`Synced across your devices (${user.email})`}
                      className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-emerald-500/25 bg-emerald-500/10 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 whitespace-nowrap"
                    >
                      <Cloud className="w-3 h-3 shrink-0" />
                      <span>Synced</span>
                    </span>
                  );
                })()}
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
            ) : isDemoSession && demoSessionId ? (
              <div className="inline-flex items-center gap-1.5 pl-1.5 border-l border-slate-200 dark:border-slate-800">
                <span
                  title={`Isolated local session: ${demoSessionId}`}
                  className="hidden sm:inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Demo Mode</span>
                </span>
                <button
                  type="button"
                  onClick={handleOpenAuthModal}
                  className="px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  aria-label="Exit demo session"
                  title="Exit demo session"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleOpenAuthModal}
                title="Sign in, create an account, or launch Demo Mode"
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer shrink-0"
              >
                <CloudOff className="w-3.5 h-3.5 text-slate-400" />
                <span>Sign In</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Offline Status Banner */}
      {!isOnline && (
        <div
          role="status"
          aria-live="polite"
          className="bg-amber-500/10 border-b border-amber-500/25 px-4 sm:px-6 py-2"
        >
          <div className="max-w-7xl mx-auto flex items-center justify-center gap-2 text-xs font-medium text-amber-900 dark:text-amber-200 text-center">
            <WifiOff className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
            <span>
              Offline Mode — Your saved notes, files, and flashcards are available. Connect to internet to use Ask AI or generate new quizzes.
            </span>
          </div>
        </div>
      )}

      {/* Auth & Cloud Setup Notice Banner */}
      {(authError || (isCloudConnected && firestoreSetupNotice && !dismissedSetupNotice)) && (
        <div
          role="alert"
          className="bg-amber-500/10 border-b border-amber-500/20 px-4 sm:px-6 py-2.5"
        >
          <div className="max-w-7xl mx-auto flex items-center justify-between gap-3 text-xs font-medium text-amber-900 dark:text-amber-200">
            <span>{authError || firestoreSetupNotice}</span>
            <button
              type="button"
              onClick={() => {
                if (authError) setAuthError(null);
                else setDismissedSetupNotice(true);
              }}
              aria-label="Dismiss notice"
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
      <main className="flex-1">
        {activeTab === 'library' ? (
          <LibraryView
            storageUserId={activeUserId}
            isCloudConnected={isCloudConnected}
            isOnline={isOnline}
            isDemoSession={isDemoSession}
            offlineNoteIds={offlineNoteIds}
            cachedQuizNoteIds={cachedQuizNoteIds}
            cachedQuantNoteIds={cachedQuantNoteIds}
            onConnectCloud={handleOpenAuthModal}
            onStartDemoSession={handleStartDemoSession}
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
            onNotify={pushToast}
          />
        ) : (
          <Suspense
            fallback={
              <div className="max-w-7xl mx-auto w-full px-4 sm:px-6 py-16 flex items-center justify-center">
                <Loader2 className="w-5 h-5 animate-spin text-blue-600 dark:text-blue-400" />
              </div>
            }
          >
            {activeTab === 'chat' ? (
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
                isOnline={isOnline}
                onStreamingChange={setIsChatStreaming}
                onSaveResponseAsNote={handleSaveAiResponseAsNote}
                onCreateFlashcardFromResponse={handleCreateFlashcardFromResponse}
              />
            ) : (
              <StudyPlannerView
                courses={courses}
                notes={notes}
                todos={todos}
                isOnline={isOnline}
                onAddTodo={handleAddTodo}
                onAddMultipleTodos={handleAddMultipleTodos}
                onToggleTodo={handleToggleTodo}
                onDeleteTodo={handleDeleteTodo}
                onOpenNote={(note) => setReaderNote(note)}
                onNotify={pushToast}
              />
            )}
          </Suspense>
        )}
      </main>

      <footer className="border-t border-slate-200/70 dark:border-slate-800/70 px-4 sm:px-6 pt-4 pb-20 md:pb-5">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-center gap-3 text-xs text-slate-500 dark:text-slate-400">
          <span>KlasVault · McPherson University</span>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            onClick={() => setFeedbackModalState({ open: true, initialTab: 'feedback' })}
            className="text-blue-600 dark:text-blue-400 hover:underline font-medium cursor-pointer"
          >
            Feedback &amp; Contact
          </button>
        </div>
      </footer>

      {/* Mobile Bottom Workspace Bar */}
      <nav
        aria-label="Mobile workspace tabs"
        className="md:hidden fixed bottom-0 inset-x-0 z-40 h-14 bg-white dark:bg-[#111827] border-t border-slate-200 dark:border-slate-800 grid grid-cols-4"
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

        <button
          type="button"
          onClick={() => setFeedbackModalState({ open: true, initialTab: 'feedback' })}
          className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
            feedbackModalState.open
              ? 'text-blue-600 dark:text-blue-400'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <MessageSquarePlus className="w-4 h-4" />
          <span>Feedback</span>
        </button>
      </nav>

      <Suspense fallback={null}>
        {(calculatorOpen || calculatorMounted) && (
          <CalculatorDrawer
            open={calculatorOpen}
            onClose={() => setCalculatorOpen(false)}
            onAskTutor={handleAskTutorFromCalculator}
          />
        )}

        {uploadModalState.open && (
          <UploadNoteModal
            open={uploadModalState.open}
            courses={courses}
            defaultCourseCode={uploadModalState.defaultCourseCode}
            isCloudConnected={isCloudConnected}
            onConnectCloud={handleOpenAuthModal}
            onClose={() => setUploadModalState({ open: false })}
            onPublish={handlePublishNote}
            onSendNotesToChat={handleSendUploadedNotesToChat}
          />
        )}

        {readerNote && (
          <DocumentReaderModal
            storageUserId={activeUserId}
            isCloudConnected={isCloudConnected}
            isOnline={isOnline}
            isOfflineReady={offlineNoteIds.has(readerNote.id)}
            hasCachedQuiz={cachedQuizNoteIds.has(readerNote.id)}
            hasCachedQuant={cachedQuantNoteIds.has(readerNote.id)}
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
        )}

        {practiceState?.note && (
          <PracticeModal
            storageUserId={activeUserId}
            isCloudConnected={isCloudConnected}
            isOnline={isOnline}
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

        {gradebookModalState.open && (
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
        )}

        {feedbackModalState.open && (
          <FeedbackContactModal
            open={feedbackModalState.open}
            initialTab={feedbackModalState.initialTab}
            isCloudConnected={isCloudConnected}
            userUid={user?.uid}
            userEmail={user?.email}
            activeWorkspaceTab={activeTab}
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
