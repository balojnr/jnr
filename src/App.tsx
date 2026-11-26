import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import {
  BookOpen,
  CheckCircle2,
  Cloud,
  CloudOff,
  LogOut,
  MessageSquareText,
  Moon,
  Plus,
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
  saveUserChats,
  saveUserCourses,
  saveUserNotes,
  saveUserQuizResults,
} from './lib/localStore';
import { decodeCourseShareToken } from './lib/shareCourse';
import {
  createCloudCourse,
  createCloudNote,
  deleteCloudChatSession,
  deleteCloudNote,
  ensureUserProfile,
  markCloudNoteMastered,
  saveCloudChatSession,
} from './lib/vaultService';
import {
  normalizeCourseCode,
  pickCourseColor,
  sanitizeId,
  sanitizeTopics,
  type ChatAttachment,
  type ChatMessage,
  type ChatSession,
  type CourseFolder,
  type LectureNote,
  type QuizResultRecord,
} from './types/vault';
import { DocumentReaderModal } from './components/DocumentReaderModal';
import { LibraryView, type LibraryFilter } from './components/LibraryView';
import { PracticeModal, type PracticeMode } from './components/PracticeModal';
import { StudyChatView } from './components/StudyChatView';
import { UploadNoteModal } from './components/UploadNoteModal';

type ActiveTab = 'library' | 'chat';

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
  const [avatarFailed, setAvatarFailed] = useState(false);

  const isCloudConnected = Boolean(user && user.emailVerified);
  const activeUserId = isCloudConnected && user ? user.uid : 'guest';
  const loadedForUidRef = useRef<string | null>(null);

  // Strict per-user scoped local state (starts 100% empty — zero trial/sample notes)
  const [localCourses, setLocalCourses] = useState<CourseFolder[]>([]);
  const [localNotes, setLocalNotes] = useState<LectureNote[]>([]);
  const [localChats, setLocalChats] = useState<ChatSession[]>([]);
  const [localQuizResults, setLocalQuizResults] = useState<QuizResultRecord[]>([]);

  // Strict per-user Firestore state
  const [cloudCourses, setCloudCourses] = useState<CourseFolder[]>([]);
  const [cloudNotes, setCloudNotes] = useState<LectureNote[]>([]);
  const [cloudChats, setCloudChats] = useState<ChatSession[]>([]);

  // Modals & Shared Course Import
  const [uploadModalState, setUploadModalState] = useState<{
    open: boolean;
    defaultCourseCode?: string;
  }>({ open: false });
  const [readerNote, setReaderNote] = useState<LectureNote | null>(null);
  const [practiceState, setPracticeState] = useState<{
    note: LectureNote;
    mode: PracticeMode;
  } | null>(null);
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
  const chatSessions = isCloudConnected ? cloudChats : localChats;

  useEffect(() => {
    purgeLegacyGlobalStorage();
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

  // Immediately wipe all cached React state on sign-out or account switch
  const resetWorkspaceState = useCallback(() => {
    setLocalCourses([]);
    setLocalNotes([]);
    setLocalChats([]);
    setLocalQuizResults([]);
    setCloudCourses([]);
    setCloudNotes([]);
    setCloudChats([]);
    setChatMessages([]);
    setChatAttachments([]);
    setActiveChatId(null);
    setExamCramMode(false);
    setReaderNote(null);
    setPracticeState(null);
    setLibraryFilter('all');
    setSharedImportBanner(null);
    setUploadModalState({ open: false });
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

      if (currentUser && currentUser.emailVerified) {
        void ensureUserProfile(currentUser).then(() => {
          setProfileReadyUid(currentUser.uid);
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
            topics: Array.isArray(data.topics) ? data.topics.map(String) : [],
            mastered: typeof data.mastered === 'boolean' ? data.mastered : undefined,
            masteredAtMs: typeof data.masteredAtMs === 'number' ? data.masteredAtMs : undefined,
            lastQuizScore: typeof data.lastQuizScore === 'number' ? data.lastQuizScore : undefined,
            lastQuizTotal: typeof data.lastQuizTotal === 'number' ? data.lastQuizTotal : undefined,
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

    return () => {
      unsubCourses();
      unsubNotes();
      unsubChats();
    };
  }, [authReady, user]);

  // Explicit Course Rep 1-Link Share import scoped strictly to the active user
  useEffect(() => {
    if (!authReady || !pendingShareToken) return;
    if (isCloudConnected && user && profileReadyUid !== user.uid) return;

    const token = pendingShareToken;
    setPendingShareToken(null);

    void (async () => {
      const bundle = await decodeCourseShareToken(token);
      if (!bundle) return;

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

      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete('courseShare');
      window.history.replaceState({}, '', cleanUrl.toString());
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
    } else {
      setLocalNotes((prev) => [newNote, ...prev]);
    }
  };

  const handleDeleteNote = async (note: LectureNote) => {
    await deleteFileBlob(activeUserId, note.id);
    setChatAttachments((prev) => prev.filter((a) => a.id !== note.id));
    if (isCloudConnected && user) {
      await deleteCloudNote(user.uid, note.id);
    } else {
      setLocalNotes((prev) => prev.filter((n) => n.id !== note.id));
    }
  };

  const handleMasterNote = useCallback(
    (note: LectureNote, score: number, total: number) => {
      const now = Date.now();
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
                mastered: true,
                masteredAtMs: now,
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
              mastered: true,
              masteredAtMs: now,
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
                mastered: true,
                masteredAtMs: now,
                lastQuizScore: score,
                lastQuizTotal: total,
              },
            }
          : prev
      );
      if (isCloudConnected && user) {
        void markCloudNoteMastered(user.uid, note.id, score, total);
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
          if (profileReadyUid !== user.uid) {
            await ensureUserProfile(user);
            setProfileReadyUid(user.uid);
          }
          await saveCloudChatSession(user.uid, session);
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
      setChatMessages(session.messages);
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
        void deleteCloudChatSession(user.uid, chatId);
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
        const stored = await getFileBlob(activeUserId, note.id);
        if (stored?.blob) {
          base64Data = await readBlobAsBase64(stored.blob);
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
    [activeUserId]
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
    }
  }, []);

  const handleConnectCloud = async () => {
    setSyncingAuth(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } finally {
      setSyncingAuth(false);
    }
  };

  const handleSignOut = async () => {
    loadedForUidRef.current = null;
    resetWorkspaceState();
    await signOut(auth);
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

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-40 h-16 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6">
        <div className="max-w-7xl mx-auto h-full flex items-center justify-between gap-4">
          {/* Brand */}
          <div className="flex items-center gap-3 shrink-0">
            <span className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 font-[family-name:var(--font-display)] whitespace-nowrap">
              KlasVault
            </span>
          </div>

          {/* Primary Two-Tab Navigation */}
          <nav
            aria-label="Primary workspace tabs"
            className="inline-flex items-center p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700/60"
          >
            <button
              type="button"
              onClick={() => setActiveTab('library')}
              className={`inline-flex items-center gap-2 px-3 sm:px-4 py-1.5 rounded-md text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'library'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <BookOpen className="w-4 h-4 shrink-0" />
              <span>Lecture Note Library</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('chat')}
              className={`inline-flex items-center gap-2 px-3 sm:px-4 py-1.5 rounded-md text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'chat'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <MessageSquareText className="w-4 h-4 shrink-0" />
              <span>AI Study Chat</span>
              {chatAttachments.length > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-blue-600 text-white text-[10px] font-mono tabular-nums leading-none">
                  {chatAttachments.length}
                </span>
              )}
            </button>
          </nav>

          {/* Right Controls */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setUploadModalState({ open: true })}
              className="inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-2 rounded-lg text-xs sm:text-sm font-medium bg-blue-600 text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4 shrink-0" />
              <span className="hidden md:inline">Upload Lecture Note</span>
              <span className="md:hidden">Upload</span>
            </button>

            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              title={darkMode ? 'Light mode' : 'Dark mode'}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            {isCloudConnected && user ? (
              <div className="inline-flex items-center gap-1.5 pl-1.5 border-l border-slate-200 dark:border-slate-800">
                <span title={`Private vault synced as ${user.email}`} className="text-emerald-500">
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
                title="Sign in with Google for private cross-device sync"
                className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
              >
                <CloudOff className="w-3.5 h-3.5 text-slate-400" />
                <span className="hidden sm:inline">{syncingAuth ? 'Signing in...' : 'Sign In'}</span>
              </button>
            )}
          </div>
        </div>
      </header>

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

      {/* Main Content */}
      <main className="flex-1">
        {activeTab === 'library' ? (
          <LibraryView
            storageUserId={activeUserId}
            isCloudConnected={isCloudConnected}
            onConnectCloud={() => void handleConnectCloud()}
            courses={courses}
            notes={notes}
            filter={libraryFilter}
            onFilterChange={setLibraryFilter}
            onOpenUpload={(defaultCourseCode) =>
              setUploadModalState({ open: true, defaultCourseCode })
            }
            onOpenReader={(note) => setReaderNote(note)}
            onAskAIWithNote={(note) => void handleAskAIWithNote(note)}
            onOpenPractice={(note, mode) => setPracticeState({ note, mode })}
            onExamCramCourse={(code) => void handleExamCramCourse(code)}
            onDeleteNote={(note) => void handleDeleteNote(note)}
          />
        ) : (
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
          />
        )}
      </main>

      <UploadNoteModal
        open={uploadModalState.open}
        courses={courses}
        defaultCourseCode={uploadModalState.defaultCourseCode}
        onClose={() => setUploadModalState({ open: false })}
        onPublish={handlePublishNote}
      />

      <DocumentReaderModal
        storageUserId={activeUserId}
        note={readerNote}
        courseColor={
          readerNote ? courseColorMap.get(readerNote.courseCode.toUpperCase()) : undefined
        }
        onClose={() => setReaderNote(null)}
        onAskAI={(note) => void handleAskAIWithNote(note)}
        onOpenPractice={(note, mode) => setPracticeState({ note, mode })}
      />

      <PracticeModal
        storageUserId={activeUserId}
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
    </div>
  );
}
