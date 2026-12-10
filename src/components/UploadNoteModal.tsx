import { useCallback, useEffect, useRef, useState } from 'react';
import { useDropzone, type FileRejection } from 'react-dropzone';
import { FileText, Loader2, MessageSquareText, Upload, X } from 'lucide-react';
import { formatExactError } from '../lib/firebase';
import { isLegacyPptFile, LEGACY_PPT_ERROR, processFileForUpload } from '../lib/fileProcessor';
import { extractNoteViaApi } from '../lib/vaultService';
import {
  formatBytes,
  normalizeCourseCode,
  VAULT_LIMITS,
  type CourseFolder,
  type LectureNote,
} from '../types/vault';

interface UploadNoteModalProps {
  open: boolean;
  courses: CourseFolder[];
  defaultCourseCode?: string;
  isCloudConnected?: boolean;
  onConnectCloud?: () => void;
  onClose: () => void;
  onPublish: (payload: {
    file: File;
    courseCode: string;
    title: string;
    topics: string[];
    contentText: string;
    slideCount?: number;
    warning?: string;
    signal?: AbortSignal;
    onMilestone?: (pct: number, status?: string) => void;
  }) => Promise<LectureNote>;
  onSendNotesToChat?: (notes: LectureNote[]) => void;
}

const ALLOWED_EXTENSIONS = new Set([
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

export function UploadNoteModal({
  open,
  courses,
  defaultCourseCode,
  isCloudConnected = true,
  onConnectCloud,
  onClose,
  onPublish,
  onSendNotesToChat,
}: UploadNoteModalProps) {
  const [mode, setMode] = useState<'upload' | 'write'>('upload');
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [writtenBody, setWrittenBody] = useState('');
  const [courseCode, setCourseCode] = useState(defaultCourseCode || courses[0]?.code || '');
  const [title, setTitle] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [statusText, setStatusText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const wasOpenRef = useRef(false);
  const activeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setMode('upload');
      setCourseCode(defaultCourseCode || courses[0]?.code || '');
      setTitle('');
      setSelectedFiles([]);
      setWrittenBody('');
      setError(null);
      setStatusText('');
      setUploadProgress(0);
    }
    wasOpenRef.current = open;
  }, [open, defaultCourseCode, courses]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !publishing) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, publishing, onClose]);

  const appendValidFiles = useCallback((incoming: File[]) => {
    setSelectedFiles((prev) => {
      const next = [...prev];
      const seen = new Set(prev.map((f) => `${f.name}::${f.size}`));
      for (const file of incoming) {
        const key = `${file.name}::${file.size}`;
        if (!seen.has(key)) {
          seen.add(key);
          next.push(file);
        }
      }
      return next.slice(0, 12);
    });
  }, []);

  const onDrop = useCallback(
    (accepted: File[], rejections: FileRejection[]) => {
      setError(null);
      const validAccepted: File[] = [];
      const rescued: File[] = [];
      let rejectedMsg: string | null = null;

      for (const file of accepted) {
        if (isLegacyPptFile(file)) {
          rejectedMsg = LEGACY_PPT_ERROR;
        } else {
          validAccepted.push(file);
        }
      }

      for (const rej of rejections) {
        const candidate = rej.file;
        const ext = candidate.name.split('.').pop()?.toLowerCase() || '';
        if (isLegacyPptFile(candidate)) {
          rejectedMsg = LEGACY_PPT_ERROR;
        } else if (
          ALLOWED_EXTENSIONS.has(ext) &&
          candidate.size > 0 &&
          candidate.size <= VAULT_LIMITS.MAX_FILE_BYTES
        ) {
          rescued.push(candidate);
        } else if (!rejectedMsg) {
          rejectedMsg =
            rej.errors[0]?.message || 'Unsupported file type or file exceeds 10 MB.';
        }
      }

      const combined = [...validAccepted, ...rescued];
      if (combined.length > 0) {
        appendValidFiles(combined);
      }
      if (rejectedMsg) {
        setError(rejectedMsg);
      }
    },
    [appendValidFiles]
  );

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    multiple: true,
    maxSize: VAULT_LIMITS.MAX_FILE_BYTES,
    accept: {
      'application/pdf': ['.pdf'],
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
      'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['.pptx'],
      'text/plain': ['.txt', '.md', '.csv'],
      'text/markdown': ['.md'],
      'text/csv': ['.csv'],
      'image/png': ['.png'],
      'image/jpeg': ['.jpg', '.jpeg'],
      'image/webp': ['.webp'],
    },
  });

  if (!open) return null;

  const removeFileAt = (idx: number) => {
    setSelectedFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const cancelActiveUpload = () => {
    activeAbortRef.current?.abort();
    activeAbortRef.current = null;
  };

  const runPublish = async (sendToChatAfter: boolean) => {
    const cleanCode = normalizeCourseCode(courseCode);
    if (!cleanCode) {
      setError('Please enter or select a course code.');
      return;
    }

    if (mode === 'write') {
      const cleanBody = writtenBody.trim();
      const cleanTitle = title.trim();
      if (!cleanTitle && !cleanBody) {
        setError('Please enter a title or write your lecture notes.');
        return;
      }
      const finalTitle = cleanTitle || cleanBody.split('\n')[0].slice(0, 80) || 'Class Note';
      const safeFileSlug =
        finalTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48) || 'note';
      const file = new File([cleanBody || finalTitle], `${safeFileSlug}.md`, {
        type: 'text/markdown',
      });

      const controller = new AbortController();
      activeAbortRef.current = controller;
      const timeoutId = window.setTimeout(() => controller.abort(), 35_000);

      setPublishing(true);
      setUploadProgress(10);
      setStatusText('Preparing note...');
      setError(null);
      try {
        setUploadProgress(40);
        setStatusText('Indexing note...');
        let extractedTitle = finalTitle;
        let extractedTopics: string[] = [];
        const isOnlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
        if (isOnlineNow) {
          try {
            setUploadProgress(75);
            const extracted = await extractNoteViaApi(
              {
                fileName: file.name,
                mimeType: 'text/markdown',
                title: cleanTitle || undefined,
                contentText: cleanBody,
              },
              controller.signal
            );
            extractedTitle = cleanTitle || extracted.title || finalTitle;
            extractedTopics = extracted.topics || [];
          } catch (aiErr) {
            if (aiErr instanceof DOMException && aiErr.name === 'AbortError') throw aiErr;
          }
        }

        setStatusText(
          isCloudConnected ? 'Saving to your cloud Vault...' : 'Saving locally...'
        );
        const savedNote = await onPublish({
          file,
          courseCode: cleanCode,
          title: extractedTitle,
          topics: extractedTopics,
          contentText: cleanBody,
          signal: controller.signal,
          onMilestone: (pct, msg) => {
            setUploadProgress((prev) => Math.max(prev, pct));
            if (msg) setStatusText(msg);
          },
        });
        setUploadProgress(100);
        onClose();
        if (sendToChatAfter && savedNote) {
          onSendNotesToChat?.([savedNote]);
        }
      } catch (err) {
        const msg =
          err instanceof DOMException && err.name === 'AbortError'
            ? 'Upload timed out after 35 seconds. Please check your connection and try again.'
            : formatExactError(err) || 'Unable to save note.';
        setError(msg);
      } finally {
        window.clearTimeout(timeoutId);
        activeAbortRef.current = null;
        setPublishing(false);
        setStatusText('');
        setUploadProgress(0);
      }
      return;
    }

    if (selectedFiles.length === 0) {
      setError('Please choose at least one lecture file to upload.');
      return;
    }

    const emptyFile = selectedFiles.find((f) => f.size === 0);
    if (emptyFile) {
      setError(`"${emptyFile.name}" is empty (0 bytes). Please remove it or choose a valid file.`);
      return;
    }

    const oversizedFile = selectedFiles.find((f) => f.size > VAULT_LIMITS.MAX_FILE_BYTES);
    if (oversizedFile) {
      setError(`"${oversizedFile.name}" exceeds the 10 MB limit. Please choose a file under 10 MB.`);
      return;
    }

    setPublishing(true);
    setUploadProgress(10);
    setError(null);

    const savedNotes: LectureNote[] = [];

    try {
      const total = selectedFiles.length;
      for (let i = 0; i < total; i++) {
        const rawFile = selectedFiles[i];
        const fileController = new AbortController();
        activeAbortRef.current = fileController;
        const fileTimeoutId = window.setTimeout(() => fileController.abort(), 35_000);

        const prefix = total > 1 ? `(${i + 1}/${total}) ` : '';
        const sliceStart = Math.round((i / total) * 100);
        const sliceSpan = 100 / total;
        const setRealMilestone = (localPct: number, label: string) => {
          const overall = Math.min(100, Math.round(sliceStart + (localPct / 100) * sliceSpan));
          setUploadProgress((prev) => Math.max(prev, overall));
          setStatusText(`${prefix}${label}`);
        };

        try {
          // 10% -> 40%: Real client-side file read + image canvas compression or PDF/DOCX/TXT extraction
          const processed = await processFileForUpload(rawFile, {
            signal: fileController.signal,
            onMilestone: (pct, label) => setRealMilestone(pct, label),
          });

          setRealMilestone(40, `Extracted ${processed.file.name}`);

          const customSingleTitle = total === 1 ? title.trim() : '';
          let finalTitle =
            customSingleTitle || rawFile.name.replace(/\.[^/.]+$/, '') || 'Lecture Note';
          let finalTopics: string[] = [];
          let finalBody = processed.contentText || '';

          // 75%: AI processing (skipped immediately if offline; client-side extraction already completed)
          const isOnlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
          if (isOnlineNow) {
            setRealMilestone(75, 'Processing with AI & saving...');

            try {
              const extracted = await extractNoteViaApi(
                {
                  fileName: processed.file.name,
                  mimeType: processed.mimeType,
                  title: customSingleTitle || undefined,
                  contentText: processed.contentText,
                  base64Data: processed.base64Data,
                },
                fileController.signal
              );

              finalTitle = customSingleTitle || extracted.title || finalTitle;
              finalTopics = extracted.topics || [];
              finalBody = extracted.contentText || finalBody || `Saved "${processed.file.name}".`;
            } catch (aiErr) {
              if (aiErr instanceof DOMException && aiErr.name === 'AbortError') throw aiErr;
              if (!processed.contentText || processed.contentText.trim().length < 20) {
                throw aiErr;
              }
              // Already extracted readable text locally; continue saving cleanly
            }
          } else {
            setRealMilestone(75, 'Saving offline on this device...');
            finalBody =
              finalBody ||
              `Original file "${processed.file.name}" saved locally for offline viewing.`;
          }

          const saved = await onPublish({
            file: processed.file,
            courseCode: cleanCode,
            title: finalTitle,
            topics: finalTopics,
            contentText: finalBody,
            slideCount: processed.slideCount,
            warning: processed.warning,
            signal: fileController.signal,
            onMilestone: (pct, msg) => {
              if (pct >= 75) {
                setRealMilestone(pct, msg || 'Saving note...');
              }
            },
          });
          savedNotes.push(saved);
          setRealMilestone(100, 'Saved');
        } finally {
          window.clearTimeout(fileTimeoutId);
          activeAbortRef.current = null;
        }
      }

      setUploadProgress(100);
      onClose();
      if (sendToChatAfter && savedNotes.length > 0) {
        onSendNotesToChat?.(savedNotes);
      }
    } catch (err) {
      const msg =
        err instanceof DOMException && err.name === 'AbortError'
          ? 'Upload timed out after 35 seconds or was canceled. Please check your connection and try again.'
          : formatExactError(err) || 'Unable to upload lecture note.';
      setError(msg);
    } finally {
      activeAbortRef.current = null;
      setPublishing(false);
      setStatusText('');
      setUploadProgress(0);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runPublish(false);
  };

  const canSubmit =
    !publishing &&
    (mode === 'upload'
      ? selectedFiles.length > 0
      : Boolean(writtenBody.trim() || title.trim()));

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-note-title"
      onClick={() => {
        if (!publishing) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 id="upload-note-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Upload Lecture Note
          </h2>
          <button
            type="button"
            disabled={publishing}
            onClick={onClose}
            aria-label="Close upload dialog"
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 max-h-[85vh] overflow-y-auto">
          {!isCloudConnected && onConnectCloud && (
            <div className="px-3.5 py-2.5 rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200/80 dark:border-blue-900/60 flex items-center justify-between gap-3">
              <span className="text-xs text-blue-900 dark:text-blue-200">
                Note saves to this device. Sign in with Google to sync across devices.
              </span>
              <button
                type="button"
                onClick={onConnectCloud}
                className="px-2.5 py-1 rounded-md text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 shrink-0 cursor-pointer"
              >
                Sign in
              </button>
            </div>
          )}

          <div className="inline-flex p-1 rounded-lg bg-slate-100 dark:bg-slate-800 w-full">
            <button
              type="button"
              disabled={publishing}
              onClick={() => setMode('upload')}
              className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                mode === 'upload'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Upload Files (PDF / DOCX / PPTX / Photo)
            </button>
            <button
              type="button"
              disabled={publishing}
              onClick={() => setMode('write')}
              className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                mode === 'write'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Write Note Directly
            </button>
          </div>

          {mode === 'upload' ? (
            <div className="space-y-2.5">
              <div
                {...getRootProps()}
                className={`border border-dashed rounded-xl p-6 text-center transition-colors cursor-pointer ${
                  isDragActive
                    ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/30'
                    : 'border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/50 hover:border-slate-400 dark:hover:border-slate-600'
                }`}
              >
                <input
                  {...getInputProps({
                    accept:
                      '.pdf,.docx,.pptx,.txt,.md,.csv,.png,.jpg,.jpeg,.webp,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation,text/plain,text/markdown,text/csv,image/png,image/jpeg,image/webp',
                  })}
                  disabled={publishing}
                />
                <div className="mx-auto w-10 h-10 rounded-lg bg-blue-600/10 border border-blue-600/20 flex items-center justify-center mb-2.5">
                  <Upload className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                </div>
                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  {isDragActive
                    ? 'Drop lecture files here'
                    : selectedFiles.length > 0
                    ? 'Drop more files or click to add'
                    : 'Drop PDF, PowerPoint (.pptx), Word doc, text, or board photos'}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Supports multi-file upload: PDF, DOCX, PPTX, TXT, MD, PNG, JPG up to 10 MB each
                </p>
              </div>

              {selectedFiles.length > 0 && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800/80 max-h-36 overflow-y-auto">
                  {selectedFiles.map((file, idx) => (
                    <div
                      key={`${file.name}-${file.size}-${idx}`}
                      className="px-3 py-2 flex items-center justify-between gap-2 text-xs bg-slate-50/60 dark:bg-slate-950/40"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <FileText className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                        <span className="font-medium text-slate-800 dark:text-slate-100 truncate">
                          {file.name}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {formatBytes(file.size)}
                        </span>
                        <button
                          type="button"
                          disabled={publishing}
                          onClick={() => removeFileAt(idx)}
                          aria-label={`Remove ${file.name}`}
                          className="p-0.5 text-slate-400 hover:text-red-500 cursor-pointer disabled:opacity-40"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div>
              <label
                htmlFor="direct-note-body"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Lecture Notes / Formulas / Summary
              </label>
              <textarea
                id="direct-note-body"
                rows={6}
                maxLength={VAULT_LIMITS.CONTENT_TEXT_MAX}
                value={writtenBody}
                disabled={publishing}
                onChange={(e) => setWrittenBody(e.target.value)}
                placeholder="Write or paste your lecture notes, key definitions, or formulas..."
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
              />
            </div>
          )}

          <div className="space-y-2">
            <label
              htmlFor="course-code-field"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Course Code
            </label>
            <input
              id="course-code-field"
              type="text"
              maxLength={VAULT_LIMITS.COURSE_CODE_MAX}
              value={courseCode}
              disabled={publishing}
              onChange={(e) => setCourseCode(e.target.value)}
              placeholder="e.g., FIN 301, MGT 305, CSC 201"
              className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
            />
            {courses.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {courses.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    disabled={publishing}
                    onClick={() => setCourseCode(c.code)}
                    className={`px-2.5 py-1 rounded-md text-xs font-mono transition-colors cursor-pointer ${
                      normalizeCourseCode(courseCode) === c.code
                        ? 'bg-blue-600 text-white font-medium'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    {c.code}
                  </button>
                ))}
              </div>
            )}
          </div>

          {(mode === 'write' || selectedFiles.length <= 1) && (
            <div>
              <label
                htmlFor="note-title-field"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Title (optional — auto-detected if left blank)
              </label>
              <input
                id="note-title-field"
                type="text"
                maxLength={VAULT_LIMITS.TITLE_MAX}
                value={title}
                disabled={publishing}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Week 5: Discounted Cash Flow"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
              />
            </div>
          )}

          {publishing && (
            <div className="space-y-1.5 pt-1" role="progressbar" aria-valuenow={uploadProgress} aria-valuemin={0} aria-valuemax={100}>
              <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300">
                <span className="truncate pr-2">{statusText || 'Uploading...'}</span>
                <span className="font-mono tabular-nums font-semibold shrink-0">
                  {uploadProgress}%
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-blue-600 transition-all duration-200 rounded-full"
                  style={{ width: `${Math.max(4, uploadProgress)}%` }}
                />
              </div>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="px-3.5 py-2.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-2"
            >
              <span>{error}</span>
              <button
                type="button"
                onClick={() => setError(null)}
                className="underline shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => {
                if (publishing) cancelActiveUpload();
                else onClose();
              }}
              className="px-3.5 py-2 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>

            <div className="flex items-center gap-2 shrink-0">
              {onSendNotesToChat && (
                <button
                  type="button"
                  disabled={!canSubmit}
                  onClick={() => void runPublish(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium rounded-lg border border-blue-600/30 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  <MessageSquareText className="w-4 h-4" />
                  <span>Save & Ask AI</span>
                </button>
              )}

              <button
                type="submit"
                disabled={!canSubmit}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                {publishing && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>
                  {publishing
                    ? 'Saving...'
                    : selectedFiles.length > 1
                    ? `Save ${selectedFiles.length} Notes`
                    : 'Save to Library'}
                </span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
