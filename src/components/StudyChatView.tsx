import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AtSign,
  BookOpen,
  Check,
  Cloud,
  Copy,
  FilePlus2,
  FileText,
  GraduationCap,
  History,
  Layers,
  Loader2,
  MessageSquareText,
  Paperclip,
  RotateCcw,
  Search,
  Send,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { formatExactError } from '../lib/firebase';
import { isLegacyPptFile, LEGACY_PPT_ERROR } from '../lib/fileProcessor';
import { streamStudyChat } from '../lib/vaultService';
import {
  formatBytes,
  formatDateMs,
  VAULT_LIMITS,
  type ChatAttachment,
  type ChatMessage,
  type ChatSession,
  type CourseFolder,
  type LectureNote,
} from '../types/vault';
import { MarkdownRenderer } from './MarkdownRenderer';

interface StudyChatViewProps {
  courses: CourseFolder[];
  libraryNotes: LectureNote[];
  attachedNotes: ChatAttachment[];
  onAttachLibraryNote: (note: LectureNote) => void;
  onAttachCourseFolder: (courseCode: string) => void;
  onAttachDeviceFiles: (files: FileList | File[]) => Promise<void> | void;
  onRemoveAttachment: (id: string) => void;
  onClearAttachments: () => void;
  examCramMode: boolean;
  onToggleExamCramMode: (enabled: boolean) => void;
  messages: ChatMessage[];
  onMessagesChange: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  onPersistChatTurn: (nextMessages: ChatMessage[]) => void;
  chatSessions: ChatSession[];
  activeChatId: string | null;
  onSelectChatSession: (session: ChatSession) => void;
  onDeleteChatSession: (chatId: string) => void;
  onNewChatSession: () => void;
  draftPrompt?: string | null;
  onConsumeDraftPrompt?: () => void;
  isCloudConnected?: boolean;
  isOnline?: boolean;
  onStreamingChange?: (streaming: boolean) => void;
  onSaveResponseAsNote?: (assistantText: string, attachments: ChatAttachment[]) => Promise<void> | void;
  onCreateFlashcardFromResponse?: (
    questionText: string,
    answerText: string,
    attachments: ChatAttachment[]
  ) => Promise<void> | void;
}

const GENERAL_STARTER_CHIPS = [
  'Explain a hard concept like I am a beginner',
  'Quiz me with 5 university exam questions',
  'Help me build an exam revision strategy',
  'Walk me through a practice problem step-by-step',
];

const SINGLE_NOTE_CHIPS = [
  'Explain the hardest concepts simply',
  'Quiz me with 5 exam questions',
  'Walk me through a practice problem step-by-step',
  'Highlight common exam traps in this note',
];

export function StudyChatView({
  courses,
  libraryNotes,
  attachedNotes,
  onAttachLibraryNote,
  onAttachCourseFolder,
  onAttachDeviceFiles,
  onRemoveAttachment,
  onClearAttachments,
  examCramMode,
  onToggleExamCramMode,
  messages,
  onMessagesChange,
  onPersistChatTurn,
  chatSessions,
  activeChatId,
  onSelectChatSession,
  onDeleteChatSession,
  onNewChatSession,
  draftPrompt,
  onConsumeDraftPrompt,
  isCloudConnected = false,
  isOnline = true,
  onStreamingChange,
  onSaveResponseAsNote,
  onCreateFlashcardFromResponse,
}: StudyChatViewProps) {
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamStatus, setStreamStatus] = useState('Thinking...');
  const [attachingFiles, setAttachingFiles] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerSearch, setPickerSearch] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [savedNoteMsgId, setSavedNoteMsgId] = useState<string | null>(null);
  const [savedCardMsgId, setSavedCardMsgId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const scrollBottomRef = useRef<HTMLDivElement | null>(null);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const historyRef = useRef<HTMLDivElement | null>(null);
  const dragCounterRef = useRef(0);

  const cacheSessionIdRef = useRef<string>(
    `cs_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
  );
  const cachedSignaturesRef = useRef<Map<string, string>>(new Map());
  const prevActiveChatIdRef = useRef<string | null>(activeChatId);

  const lastSentDraftRef = useRef<string | null>(null);
  const lastFailedPromptRef = useRef<string | null>(null);

  useEffect(() => {
    const prev = prevActiveChatIdRef.current;
    prevActiveChatIdRef.current = activeChatId;
    // Reset session cache when switching to a different existing chat or resetting from an active chat to New Chat
    if ((activeChatId !== null && prev !== null && activeChatId !== prev) || (activeChatId === null && prev !== null)) {
      cacheSessionIdRef.current = `cs_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      cachedSignaturesRef.current.clear();
    }
  }, [activeChatId]);

  useEffect(() => {
    onStreamingChange?.(streaming);
  }, [streaming, onStreamingChange]);

  useEffect(() => {
    const trimmed = draftPrompt?.trim();
    if (!trimmed) {
      lastSentDraftRef.current = null;
      return;
    }
    if (lastSentDraftRef.current !== trimmed) {
      lastSentDraftRef.current = trimmed;
      onConsumeDraftPrompt?.();
      void sendMessage(trimmed, true);
    }
  }, [draftPrompt, onConsumeDraftPrompt]);

  useEffect(() => {
    scrollBottomRef.current?.scrollIntoView({ behavior: streaming ? 'auto' : 'smooth' });
  }, [messages, streaming]);

  useEffect(() => {
    if (!pickerOpen && !historyOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (pickerOpen && pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setPickerOpen(false);
      }
      if (historyOpen && historyRef.current && !historyRef.current.contains(e.target as Node)) {
        setHistoryOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [pickerOpen, historyOpen]);

  const attachedIds = useMemo(() => new Set(attachedNotes.map((a) => a.id)), [attachedNotes]);
  const isMultiOrCram = examCramMode || attachedNotes.length > 1;

  const attachedCourseLabel = useMemo(() => {
    const codes = Array.from(
      new Set(attachedNotes.map((a) => a.courseCode).filter((c) => c && c !== 'Uploaded'))
    );
    return codes.length === 1 ? codes[0] : null;
  }, [attachedNotes]);

  const starterChips = useMemo(() => {
    if (attachedNotes.length === 0) {
      return GENERAL_STARTER_CHIPS;
    }
    if (isMultiOrCram) {
      const targetScope = attachedCourseLabel ? `all my ${attachedCourseLabel} notes` : 'all my selected notes';
      return [
        `Identify the top recurring exam topics across ${targetScope}`,
        `Build a unified exam cram cheat sheet from ${targetScope}`,
        'Compare key formulas and concepts across these lectures',
        'Quiz me across all attached notes',
      ];
    }
    return SINGLE_NOTE_CHIPS;
  }, [attachedNotes.length, isMultiOrCram, attachedCourseLabel]);

  const filteredPickerNotes = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    const sorted = [...libraryNotes].sort((a, b) => b.createdAtMs - a.createdAtMs);
    if (!q) return sorted;
    return sorted.filter(
      (n) =>
        n.title.toLowerCase().includes(q) ||
        n.courseCode.toLowerCase().includes(q) ||
        n.fileName.toLowerCase().includes(q)
    );
  }, [libraryNotes, pickerSearch]);

  const sendMessage = async (textOverride?: string, forceAbortCurrent = false) => {
    if (!isOnline) {
      setError('You are offline. Saved study conversations are readable, and Ask AI will resume once you reconnect.');
      return;
    }
    const prompt = (textOverride ?? input).trim();
    if (!prompt) return;
    if (streaming) {
      if (!forceAbortCurrent) return;
      abortControllerRef.current?.abort();
    }

    setError(null);
    if (!textOverride) setInput('');

    const userMessage: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: prompt,
      attachmentLabels: attachedNotes.map((a) => `${a.courseCode} · ${a.title}`),
      createdAtMs: Date.now(),
    };

    const assistantId = `a_${Date.now() + 1}`;
    const assistantPlaceholder: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      text: '',
      createdAtMs: Date.now(),
    };

    const conversationHistory = [...messages, userMessage];
    onMessagesChange([...conversationHistory, assistantPlaceholder]);
    setStreamStatus('Thinking...');
    setStreaming(true);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    let accumulatedAssistantText = '';

    try {
      await streamStudyChat(
        conversationHistory,
        attachedNotes,
        (chunk) => {
          accumulatedAssistantText += chunk;
          onMessagesChange((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, text: m.text + chunk } : m))
          );
        },
        controller.signal,
        (status) => setStreamStatus(status),
        isMultiOrCram,
        {
          sessionId: cacheSessionIdRef.current,
          cachedSignatures: cachedSignaturesRef.current,
        }
      );

      if (accumulatedAssistantText.trim()) {
        lastFailedPromptRef.current = null;
        const finalizedHistory: ChatMessage[] = [
          ...conversationHistory,
          {
            ...assistantPlaceholder,
            text: accumulatedAssistantText,
          },
        ];
        onPersistChatTurn(finalizedHistory);
      } else {
        lastFailedPromptRef.current = prompt;
        setError('KlasVault AI did not return a response. Tap Retry below.');
        onMessagesChange((prev) =>
          prev.filter((m) => !(m.id === assistantId && m.text.trim() === ''))
        );
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        lastFailedPromptRef.current = prompt;
        const msg = formatExactError(err) || 'Unable to get a response.';
        setError(msg);
        onMessagesChange((prev) =>
          prev.filter((m) => !(m.id === assistantId && m.text.trim() === ''))
        );
      } else if (accumulatedAssistantText.trim()) {
        onPersistChatTurn([
          ...conversationHistory,
          { ...assistantPlaceholder, text: accumulatedAssistantText },
        ]);
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        setStreaming(false);
      }
    }
  };

  const handleStop = () => {
    abortControllerRef.current?.abort();
    setStreaming(false);
  };

  const handleNewChat = () => {
    if (streaming) handleStop();
    cacheSessionIdRef.current = `cs_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    cachedSignaturesRef.current.clear();
    onNewChatSession();
    setError(null);
  };

  const processIncomingFiles = async (selected: File[]) => {
    const allowedExts = new Set([
      'pdf',
      'docx',
      'pptx',
      'txt',
      'md',
      'markdown',
      'csv',
      'png',
      'jpg',
      'jpeg',
      'webp',
    ]);
    const hasLegacyPpt = selected.some((f) => isLegacyPptFile(f));
    const valid = selected.filter((f) => {
      if (isLegacyPptFile(f)) return false;
      const ext = f.name.split('.').pop()?.toLowerCase() || '';
      const mimeOk =
        f.type.startsWith('image/') ||
        f.type.startsWith('text/') ||
        f.type === 'application/pdf' ||
        f.type.includes('wordprocessingml') ||
        f.type.includes('presentationml.presentation');
      return (
        f.size > 0 &&
        f.size <= VAULT_LIMITS.MAX_FILE_BYTES &&
        (allowedExts.has(ext) || mimeOk)
      );
    });
    const skippedOversized = selected.filter((f) => f.size > VAULT_LIMITS.MAX_FILE_BYTES).length;
    const skippedEmpty = selected.filter((f) => f.size === 0).length;
    const skippedUnsupported = selected.length - valid.length - skippedOversized - skippedEmpty;

    if (hasLegacyPpt) {
      setError(LEGACY_PPT_ERROR);
    } else if (skippedOversized > 0) {
      setError(
        `${skippedOversized} ${skippedOversized === 1 ? 'file was' : 'files were'} skipped because files must be ${Math.round(VAULT_LIMITS.MAX_FILE_BYTES / (1024 * 1024))} MB or smaller.`
      );
    } else if (skippedEmpty > 0) {
      setError('Empty 0-byte files cannot be attached.');
    } else if (skippedUnsupported > 0) {
      setError('Only PDF, DOCX, PPTX, TXT, MD, CSV, PNG, JPG, and WEBP files can be attached.');
    } else {
      setError(null);
    }

    if (valid.length > 0) {
      setAttachingFiles(true);
      try {
        await onAttachDeviceFiles(valid);
      } finally {
        setAttachingFiles(false);
      }
    }
  };

  const handleInputChange = (value: string) => {
    setInput(value);
    if (value.endsWith('@') && !pickerOpen) {
      setPickerOpen(true);
    }
  };

  const handleCopyMessage = async (msgId: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      textarea.remove();
    }
    setCopiedMsgId(msgId);
    window.setTimeout(() => {
      setCopiedMsgId((prev) => (prev === msgId ? null : prev));
    }, 2000);
  };

  const handleSaveNote = async (msgId: string, text: string) => {
    if (!onSaveResponseAsNote) return;
    setError(null);
    try {
      await onSaveResponseAsNote(text, attachedNotes);
      setSavedNoteMsgId(msgId);
      window.setTimeout(() => {
        setSavedNoteMsgId((prev) => (prev === msgId ? null : prev));
      }, 2500);
    } catch (err) {
      setError(formatExactError(err) || 'Unable to save this response as a note.');
    }
  };

  const handleMakeFlashcard = async (msgIdx: number, msgId: string, answerText: string) => {
    if (!onCreateFlashcardFromResponse) return;
    setError(null);
    let promptText = '';
    for (let i = msgIdx - 1; i >= 0; i--) {
      if (messages[i]?.role === 'user') {
        promptText = messages[i].text;
        break;
      }
    }
    try {
      await onCreateFlashcardFromResponse(promptText, answerText, attachedNotes);
      setSavedCardMsgId(msgId);
      window.setTimeout(() => {
        setSavedCardMsgId((prev) => (prev === msgId ? null : prev));
      }, 2500);
    } catch (err) {
      setError(formatExactError(err) || 'Unable to create a flashcard right now.');
    }
  };

  return (
    <div
      onDragEnter={(e) => {
        if (!e.dataTransfer?.types?.includes('Files')) return;
        e.preventDefault();
        dragCounterRef.current += 1;
        setDragActive(true);
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer?.types?.includes('Files')) return;
        e.preventDefault();
      }}
      onDragLeave={(e) => {
        if (!e.dataTransfer?.types?.includes('Files')) return;
        e.preventDefault();
        dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
        if (dragCounterRef.current === 0) setDragActive(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer?.files?.length) return;
        e.preventDefault();
        dragCounterRef.current = 0;
        setDragActive(false);
        void processIncomingFiles(Array.from(e.dataTransfer.files));
      }}
      className="kv-fade-up relative max-w-4xl mx-auto w-full px-4 sm:px-6 py-4 sm:py-5 flex flex-col h-[calc(100dvh-7.25rem)] md:h-[calc(100vh-4.25rem)] overflow-x-hidden"
    >
      {dragActive && (
        <div className="absolute inset-3 z-40 rounded-2xl border-2 border-dashed border-[#2563EB] bg-blue-50/90 dark:bg-[#0B1120]/90 backdrop-blur-xs flex flex-col items-center justify-center gap-2 pointer-events-none">
          <Paperclip className="w-7 h-7 text-[#2563EB] dark:text-blue-400" />
          <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Drop files to attach to AI Study Chat
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            PDF, DOCX, PPTX, TXT, MD, PNG, JPG supported
          </p>
        </div>
      )}
      {/* Chat Sub-Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-blue-600/10 border border-blue-600/20 flex items-center justify-center shrink-0">
            <GraduationCap className="w-4 h-4 text-blue-600 dark:text-blue-400" />
          </div>
          <div className="min-w-0">
            <h1 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              AI Study Companion {isMultiOrCram ? '· Exam Cram Mode' : ''}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              {attachedNotes.length > 0
                ? `${attachedNotes.length} ${attachedNotes.length === 1 ? 'note' : 'notes'} attached in context`
                : 'Select multiple notes or a Course Folder for cross-lecture Exam Cram'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="relative" ref={historyRef}>
            <button
              type="button"
              onClick={() => setHistoryOpen((o) => !o)}
              className="kv-pressable min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-full text-xs font-medium border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
            >
              <History className="w-3.5 h-3.5" />
              <span>History ({chatSessions.length})</span>
            </button>

            {historyOpen && (
              <div className="kv-scale-in absolute left-0 sm:left-auto sm:right-0 top-full mt-2 w-[min(20rem,calc(100vw-2rem))] bg-white dark:bg-[#111827] border border-slate-200/80 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden z-30">
                <div className="px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-200">
                  <span>Your Saved AI Conversations</span>
                  {isCloudConnected && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                      <Cloud className="w-3 h-3" />
                      <span>Synced</span>
                    </span>
                  )}
                </div>
                {chatSessions.length === 0 ? (
                  <div className="p-4 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                    No saved AI conversations in this account yet. Start a chat below and it will appear here and across your signed-in devices.
                  </div>
                ) : (
                  <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
                    {chatSessions.map((session) => (
                      <div
                        key={session.id}
                        className={`px-3 py-1.5 flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-slate-800/60 ${
                          activeChatId === session.id ? 'bg-blue-50/70 dark:bg-blue-950/30' : ''
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            onSelectChatSession(session);
                            setHistoryOpen(false);
                          }}
                          className="flex-1 min-w-0 min-h-[44px] py-1 text-left cursor-pointer"
                        >
                          <p className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                            {session.title}
                          </p>
                          <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {session.messages.length} msgs · {formatDateMs(session.updatedAtMs)}
                          </p>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteChatSession(session.id);
                          }}
                          aria-label={`Delete chat ${session.title}`}
                          className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-500/10 cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              const next = !examCramMode;
              onToggleExamCramMode(next);
              if (next && attachedNotes.length === 0 && libraryNotes.length > 0) {
                setPickerOpen(true);
              }
            }}
            className={`kv-pressable min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-full text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
              isMultiOrCram
                ? 'bg-[#2563EB] text-white border-[#2563EB]'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>{isMultiOrCram ? 'Exam Cram Active' : 'Exam Cram Mode'}</span>
          </button>

          {messages.length > 0 && (
            <button
              type="button"
              onClick={handleNewChat}
              className="kv-pressable min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-full text-xs font-medium border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>New Chat</span>
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Message Thread */}
      <div className="flex-1 min-h-0 overflow-y-auto py-5 space-y-5">
        {messages.length === 0 ? (
          <div className="max-w-2xl mx-auto py-4 sm:py-8 px-4 text-center space-y-5">
            {chatSessions.length > 0 && (
              <div className="p-4 rounded-xl border border-blue-200 dark:border-blue-900/50 bg-blue-50/40 dark:bg-blue-950/20 text-left space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100">
                    <History className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                    <span>Previous Conversations ({chatSessions.length})</span>
                  </span>
                  {isCloudConnected && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                      <Cloud className="w-3 h-3" />
                      <span>Synced across devices</span>
                    </span>
                  )}
                </div>
                <div className="grid sm:grid-cols-2 gap-2">
                  {chatSessions.slice(0, 4).map((session) => {
                    const lastMsg = session.messages[session.messages.length - 1];
                    const preview = lastMsg?.text
                      ? lastMsg.text.replace(/^#+\s*/gm, '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim()
                      : '';
                    return (
                      <button
                        key={session.id}
                        type="button"
                        onClick={() => onSelectChatSession(session)}
                        className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] hover:border-blue-500/60 text-left transition-colors cursor-pointer flex items-start gap-2.5"
                      >
                        <MessageSquareText className="w-4 h-4 text-[#2563EB] dark:text-blue-400 shrink-0 mt-0.5" />
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {session.title}
                          </p>
                          {preview && (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                              {preview}
                            </p>
                          )}
                          <p className="text-[11px] font-mono tabular-nums text-slate-400 mt-1">
                            {session.messages.length} msgs · {formatDateMs(session.updatedAtMs)}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="mx-auto w-12 h-12 rounded-xl bg-blue-600/10 border border-blue-600/20 flex items-center justify-center">
              <GraduationCap className="w-6 h-6 text-[#2563EB] dark:text-blue-400" />
            </div>
            <div className="space-y-2">
              <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
                What are we studying today?
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                Pick handouts from your Vault, load an entire Course Folder for Exam Cram, or attach a PDF, DOCX, PPTX, or whiteboard photo from your device.
              </p>
            </div>

            <div className="grid sm:grid-cols-2 gap-3 text-left pt-1">
              <button
                type="button"
                onClick={() => setPickerOpen(true)}
                className="kv-card-interactive min-h-[44px] p-4 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-[#111827] kv-surface hover:border-[#2563EB]/45 cursor-pointer"
              >
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100 mb-1">
                  <BookOpen className="w-4 h-4 text-[#2563EB] dark:text-blue-400" />
                  <span>Multi-Select from Vault</span>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {libraryNotes.length > 0
                    ? 'Check multiple handouts or attach an entire course folder.'
                    : 'Upload handouts to your Vault first, or attach a file directly.'}
                </p>
              </button>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="kv-card-interactive min-h-[44px] p-4 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-[#111827] kv-surface hover:border-[#2563EB]/45 cursor-pointer"
              >
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100 mb-1">
                  <Paperclip className="w-4 h-4 text-[#2563EB] dark:text-blue-400" />
                  <span>Attach File from Device</span>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Attach PDFs, PowerPoint slides (.pptx), Word docs, or photos of handwritten notes.
                </p>
              </button>
            </div>

            {courses.length > 0 && (
              <div className="pt-2 space-y-2.5">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Quick Exam Cram by Course Folder
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {courses.map((course) => {
                    const count = libraryNotes.filter(
                      (n) => n.courseCode.toUpperCase() === course.code.toUpperCase()
                    ).length;
                    if (count === 0) return null;
                    return (
                      <button
                        key={course.id}
                        type="button"
                        onClick={() => onAttachCourseFolder(course.code)}
                        className="min-h-[44px] inline-flex items-center gap-2 px-3 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] text-slate-700 dark:text-slate-200 hover:border-blue-500/60 hover:text-[#2563EB] dark:hover:text-blue-400 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <span
                          className="w-2 h-2 rounded-xs shrink-0"
                          style={{ backgroundColor: course.color }}
                        />
                        <span className="font-mono font-semibold">{course.code}</span>
                        <span className="text-slate-400 font-mono tabular-nums">({count})</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        ) : (
          messages.map((msg, idx) => {
            const isUser = msg.role === 'user';
            const isLastStreaming = streaming && idx === messages.length - 1 && !isUser;

            return (
              <div
                key={msg.id}
                className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}
              >
                {isUser ? (
                  <div className="max-w-[85%] sm:max-w-[75%] space-y-1.5">
                    {msg.attachmentLabels && msg.attachmentLabels.length > 0 && idx === 0 && (
                      <div className="flex flex-wrap justify-end gap-1.5">
                        {msg.attachmentLabels.map((label, i) => (
                          <span
                            key={i}
                            className="px-2 py-0.5 rounded-md text-[11px] font-mono bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                          >
                            {label}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="px-4 py-3 rounded-2xl rounded-br-sm bg-[#2563EB] text-white text-sm leading-relaxed whitespace-pre-wrap">
                      {msg.text}
                    </div>
                  </div>
                ) : (
                  <div className="max-w-full sm:max-w-[88%] bg-white dark:bg-[#111827] border border-slate-200/80 dark:border-slate-800 kv-surface rounded-2xl rounded-bl-sm px-4 sm:px-5 py-4 space-y-3">
                    {msg.text ? (
                      <MarkdownRenderer content={msg.text} />
                    ) : (
                      <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>{streamStatus}</span>
                      </div>
                    )}
                    {isLastStreaming && msg.text && (
                      <span className="inline-block w-1.5 h-4 ml-1 bg-blue-500 animate-pulse align-middle" />
                    )}

                    {!isLastStreaming && msg.text.trim().length > 0 && (
                      <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleCopyMessage(msg.id, msg.text)}
                          className="min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                        >
                          {copiedMsgId === msg.id ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-500" />
                              <span className="text-emerald-600 dark:text-emerald-400">Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>

                        {onSaveResponseAsNote && (
                          <button
                            type="button"
                            onClick={() => void handleSaveNote(msg.id, msg.text)}
                            className="min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                          >
                            {savedNoteMsgId === msg.id ? (
                              <>
                                <Check className="w-3.5 h-3.5 text-emerald-500" />
                                <span className="text-emerald-600 dark:text-emerald-400">Saved to Vault</span>
                              </>
                            ) : (
                              <>
                                <FilePlus2 className="w-3.5 h-3.5 text-[#2563EB] dark:text-blue-400" />
                                <span>Save as Note</span>
                              </>
                            )}
                          </button>
                        )}

                        {onCreateFlashcardFromResponse && (
                          <button
                            type="button"
                            onClick={() => void handleMakeFlashcard(idx, msg.id, msg.text)}
                            className="min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                          >
                            {savedCardMsgId === msg.id ? (
                              <>
                                <Check className="w-3.5 h-3.5 text-emerald-500" />
                                <span className="text-emerald-600 dark:text-emerald-400">Card Added</span>
                              </>
                            ) : (
                              <>
                                <Layers className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                                <span>Make Flashcard</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
        <div ref={scrollBottomRef} />
      </div>

      {/* Error Alert with 1-Tap Retry */}
      {error && (
        <div
          role="alert"
          className="mb-2 px-3.5 py-2 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-2 shrink-0"
        >
          <span className="min-w-0 flex-1">{error}</span>
          <div className="flex items-center gap-1.5 shrink-0">
            {lastFailedPromptRef.current && isOnline && !streaming && (
              <button
                type="button"
                onClick={() => {
                  const retryPrompt = lastFailedPromptRef.current;
                  if (!retryPrompt) return;
                  lastFailedPromptRef.current = null;
                  onMessagesChange((prev) => {
                    const last = prev[prev.length - 1];
                    if (last?.role === 'user' && last.text === retryPrompt) {
                      return prev.slice(0, -1);
                    }
                    return prev;
                  });
                  setInput(retryPrompt);
                  setError(null);
                  void sendMessage(retryPrompt);
                }}
                className="min-h-[44px] px-3 rounded-md font-semibold bg-red-600 text-white hover:bg-red-700 cursor-pointer"
              >
                Retry
              </button>
            )}
            <button
              type="button"
              onClick={() => setError(null)}
              className="min-h-[44px] px-2 underline shrink-0 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Starter Chips */}
      {!streaming && isOnline && (attachedNotes.length > 0 || messages.length === 0) && (
        <div className="flex items-center gap-2 overflow-x-auto pb-2.5 shrink-0">
          {starterChips.map((chip) => (
            <button
              key={chip}
              type="button"
              onClick={() => void sendMessage(chip)}
              className="kv-pressable min-h-[44px] px-4 rounded-full text-xs font-medium border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-[#111827] text-slate-700 dark:text-slate-300 hover:border-[#2563EB]/60 hover:text-[#2563EB] dark:hover:text-blue-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {chip}
            </button>
          ))}
        </div>
      )}

      {/* Composer Box + Multi-Note Library & Course Folder Picker Popover */}
      <div className="relative bg-white dark:bg-[#111827] border border-slate-200/90 dark:border-slate-800 kv-surface rounded-2xl p-3 space-y-2.5 shrink-0">
        {pickerOpen && (
          <div
            ref={pickerRef}
            className="kv-scale-in absolute bottom-full left-0 right-0 sm:w-[480px] mb-2 bg-white dark:bg-[#111827] border border-slate-200/90 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden z-30"
          >
            <div className="p-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
              <Search className="w-4 h-4 text-slate-400 shrink-0" />
              <input
                type="text"
                autoFocus
                value={pickerSearch}
                onChange={(e) => setPickerSearch(e.target.value)}
                placeholder="Search handouts or pick a course folder..."
                className="flex-1 min-h-[44px] text-xs bg-transparent text-slate-900 dark:text-slate-100 focus:outline-none"
              />
              {attachedNotes.length > 0 && (
                <button
                  type="button"
                  onClick={onClearAttachments}
                  className="min-h-[44px] px-2 text-[11px] font-medium text-slate-500 hover:text-red-500 cursor-pointer whitespace-nowrap"
                >
                  Clear ({attachedNotes.length})
                </button>
              )}
              <button
                type="button"
                onClick={() => setPickerOpen(false)}
                aria-label="Close vault picker"
                className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {courses.length > 0 && (
              <div className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] space-y-1.5">
                <span className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Attach Entire Course Folder (Exam Cram)
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {courses.map((course) => {
                    const courseNotes = libraryNotes.filter(
                      (n) => n.courseCode.toUpperCase() === course.code.toUpperCase()
                    );
                    if (courseNotes.length === 0) return null;
                    const allAttached = courseNotes.every((n) => attachedIds.has(n.id));
                    return (
                      <button
                        key={course.id}
                        type="button"
                        onClick={() => onAttachCourseFolder(course.code)}
                        className={`min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-lg text-[11px] font-mono transition-colors cursor-pointer whitespace-nowrap ${
                          allAttached
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-semibold'
                            : 'bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500'
                        }`}
                      >
                        <span
                          className="w-1.5 h-1.5 rounded-xs shrink-0"
                          style={{ backgroundColor: course.color }}
                        />
                        <span>{course.code}</span>
                        <span className="opacity-70">({courseNotes.length})</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="max-h-60 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
              {filteredPickerNotes.length === 0 ? (
                <p className="p-4 text-xs text-slate-500 text-center">
                  {libraryNotes.length === 0
                    ? 'Your private Vault has no handouts yet.'
                    : 'No matching handouts'}
                </p>
              ) : (
                filteredPickerNotes.map((note) => {
                  const alreadyAttached = attachedIds.has(note.id);
                  return (
                    <button
                      key={note.id}
                      type="button"
                      onClick={() => {
                        if (alreadyAttached) {
                          onRemoveAttachment(note.id);
                        } else {
                          onAttachLibraryNote(note);
                        }
                      }}
                      className="w-full min-h-[44px] px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/60 flex items-center justify-between gap-3 cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                            alreadyAttached
                              ? 'bg-[#2563EB] border-[#2563EB] text-white'
                              : 'border-slate-300 dark:border-slate-600'
                          }`}
                        >
                          {alreadyAttached && <Check className="w-3 h-3" />}
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[11px] font-semibold text-[#2563EB] dark:text-blue-400 shrink-0">
                              {note.courseCode}
                            </span>
                            <span className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                              {note.title}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                            {note.fileName}
                          </p>
                        </div>
                      </div>
                      <span
                        className={`text-[11px] font-medium px-2 py-0.5 rounded shrink-0 ${
                          alreadyAttached
                            ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {alreadyAttached ? 'Selected' : 'Select'}
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            <div className="px-3 py-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] flex items-center justify-between">
              <span className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                {attachedNotes.length} selected
              </span>
              <button
                type="button"
                onClick={() => setPickerOpen(false)}
                className="min-h-[44px] px-4 rounded-lg text-xs font-semibold bg-[#2563EB] text-white hover:bg-blue-700 cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        )}

        {/* Attached Notes Context Strip */}
        {attachedNotes.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pb-1.5 border-b border-slate-100 dark:border-slate-800">
            {attachedNotes.map((att) => (
              <span
                key={att.id}
                className="min-h-[44px] inline-flex items-center gap-1.5 pl-2.5 pr-1 rounded-lg text-xs bg-slate-100 dark:bg-[#0B1120] text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 max-w-full"
              >
                <FileText className="w-3.5 h-3.5 text-[#2563EB] dark:text-blue-400 shrink-0" />
                <span className="font-mono text-[11px] font-semibold text-[#2563EB] dark:text-blue-400 shrink-0">
                  {att.courseCode}
                </span>
                <span className="truncate max-w-[140px] sm:max-w-[200px]">{att.title}</span>
                <span className="text-[11px] text-slate-400 font-mono tabular-nums shrink-0">
                  ({formatBytes(att.fileSize)})
                </span>
                <button
                  type="button"
                  onClick={() => onRemoveAttachment(att.id)}
                  aria-label={`Detach ${att.title}`}
                  className="min-w-[36px] min-h-[36px] inline-flex items-center justify-center rounded-md text-slate-400 hover:text-red-500 cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </span>
            ))}
            {attachedNotes.length > 1 && (
              <button
                type="button"
                onClick={onClearAttachments}
                className="min-h-[44px] text-[11px] font-medium text-slate-500 hover:text-red-500 px-2.5 cursor-pointer"
              >
                Clear all
              </button>
            )}
          </div>
        )}

        <textarea
          rows={2}
          disabled={!isOnline}
          value={input}
          onChange={(e) => handleInputChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void sendMessage();
            }
          }}
          placeholder={
            isOnline
              ? 'Ask anything about your handouts... (Tip: type @ to pick notes or courses)'
              : 'Offline Mode — saved chats stay readable above. Connect to internet to use Ask AI.'
          }
          className="w-full px-2 py-1.5 text-sm bg-transparent text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none resize-none disabled:opacity-60"
        />

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".pdf,.docx,.pptx,.txt,.md,.csv,.png,.jpg,.jpeg,.webp,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation,text/plain,text/markdown,text/csv,image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  void processIncomingFiles(Array.from(e.target.files));
                  e.target.value = '';
                }
              }}
            />

            <button
              type="button"
              disabled={!isOnline || attachingFiles}
              onClick={() => fileInputRef.current?.click()}
              className="kv-pressable min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-full text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed"
            >
              {attachingFiles ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#2563EB] dark:text-blue-400" />
              ) : (
                <Paperclip className="w-3.5 h-3.5" />
              )}
              <span>{attachingFiles ? 'Reading file...' : '+ Attach File'}</span>
            </button>

            <button
              type="button"
              onClick={() => setPickerOpen((prev) => !prev)}
              className="kv-pressable min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-full text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
            >
              <AtSign className="w-3.5 h-3.5" />
              <span>Pick Vault Notes</span>
            </button>
          </div>

          {streaming ? (
            <button
              type="button"
              onClick={handleStop}
              className="kv-pressable min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-full text-xs font-semibold bg-slate-800 text-white hover:bg-slate-700 dark:bg-slate-200 dark:text-slate-900 cursor-pointer"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={!isOnline || !input.trim()}
              onClick={() => void sendMessage()}
              title={!isOnline ? 'Connect to internet to use Ask AI' : undefined}
              className="kv-pressable min-h-[44px] inline-flex items-center gap-1.5 px-5 rounded-full text-xs font-semibold bg-[#2563EB] text-white hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Send</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
