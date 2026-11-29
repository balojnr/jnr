import { useCallback, useEffect, useRef, useState } from 'react';
import { useDropzone, type FileRejection } from 'react-dropzone';
import { FileText, Loader2, Upload, X } from 'lucide-react';
import { extractNoteViaApi } from '../lib/vaultService';
import {
  formatBytes,
  normalizeCourseCode,
  VAULT_LIMITS,
  type CourseFolder,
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
  }) => Promise<void>;
}

const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'csv', 'json', 'log']);

function isPlainTextFile(file: File): boolean {
  if (file.type.startsWith('text/') || file.type === 'application/json') return true;
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  return TEXT_EXTENSIONS.has(ext);
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
}

export function UploadNoteModal({
  open,
  courses,
  defaultCourseCode,
  isCloudConnected = true,
  onConnectCloud,
  onClose,
  onPublish,
}: UploadNoteModalProps) {
  const [mode, setMode] = useState<'upload' | 'write'>('upload');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [writtenBody, setWrittenBody] = useState('');
  const [courseCode, setCourseCode] = useState(defaultCourseCode || courses[0]?.code || '');
  const [title, setTitle] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setMode('upload');
      setCourseCode(defaultCourseCode || courses[0]?.code || '');
      setTitle('');
      setSelectedFile(null);
      setWrittenBody('');
      setError(null);
      setStatusText('');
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

  const onDrop = useCallback((accepted: File[], rejections: FileRejection[]) => {
    setError(null);
    if (rejections.length > 0) {
      setError(rejections[0].errors[0]?.message || 'Unsupported file type or file exceeds 20 MB.');
      return;
    }
    if (accepted.length > 0) {
      setSelectedFile(accepted[0]);
    }
  }, []);

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    multiple: false,
    maxSize: VAULT_LIMITS.MAX_FILE_BYTES,
    accept: {
      'application/pdf': ['.pdf'],
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
      'text/plain': ['.txt', '.md', '.csv'],
      'text/markdown': ['.md'],
      'image/png': ['.png'],
      'image/jpeg': ['.jpg', '.jpeg'],
      'image/webp': ['.webp'],
    },
  });

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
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
      const safeFileSlug = finalTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48) || 'note';
      const file = new File([cleanBody || finalTitle], `${safeFileSlug}.md`, {
        type: 'text/markdown',
      });
      setPublishing(true);
      setError(null);
      try {
        setStatusText(isCloudConnected ? 'Saving & syncing to your devices...' : 'Saving to Library...');
        await onPublish({
          file,
          courseCode: cleanCode,
          title: finalTitle,
          topics: [],
          contentText: cleanBody,
        });
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to save note.');
      } finally {
        setPublishing(false);
        setStatusText('');
      }
      return;
    }

    if (!selectedFile) {
      setError('Please choose a lecture file to upload.');
      return;
    }

    if (selectedFile.size === 0) {
      setError('The selected file is empty (0 bytes). Please choose a valid lecture file.');
      return;
    }

    setPublishing(true);
    setError(null);

    try {
      setStatusText('Reading lecture file...');
      let contentText: string | undefined;
      let base64Data: string | undefined;

      if (isPlainTextFile(selectedFile)) {
        contentText = await selectedFile.text();
        if (!contentText.trim()) {
          throw new Error('This text file contains no readable text.');
        }
      } else {
        base64Data = await readFileAsBase64(selectedFile);
      }

      setStatusText('Indexing readable text & topics...');
      const slowTimer = window.setTimeout(() => {
        setStatusText('Finishing text extraction...');
      }, 1500);

      let extractedTitle =
        title.trim() || selectedFile.name.replace(/\.[^/.]+$/, '') || 'Lecture Note';
      let extractedTopics: string[] = [];
      let extractedBody = contentText || '';

      try {
        const extracted = await extractNoteViaApi({
          fileName: selectedFile.name,
          mimeType: selectedFile.type || 'application/octet-stream',
          title: title.trim() || undefined,
          contentText,
          base64Data,
        });
        extractedTitle = title.trim() || extracted.title || extractedTitle;
        extractedTopics = extracted.topics || [];
        extractedBody = extracted.contentText || contentText || '';
      } catch (apiErr) {
        // Plain-text files already have full text locally; save gracefully if AI metadata service is busy
        if (!contentText || !contentText.trim()) {
          throw apiErr;
        }
      } finally {
        window.clearTimeout(slowTimer);
      }

      setStatusText(isCloudConnected ? 'Syncing file across your devices...' : 'Saving to Library...');
      await onPublish({
        file: selectedFile,
        courseCode: cleanCode,
        title: extractedTitle,
        topics: extractedTopics,
        contentText: extractedBody,
      });

      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to upload lecture note.');
    } finally {
      setPublishing(false);
      setStatusText('');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-note-title"
    >
      <div className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-xl overflow-hidden">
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

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          {!isCloudConnected && onConnectCloud && (
            <div className="px-3.5 py-2.5 rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200/80 dark:border-blue-900/60 flex items-center justify-between gap-3">
              <span className="text-xs text-blue-900 dark:text-blue-200">
                Sign in with Google first if you also want this note on your phone.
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
              Upload File (PDF / DOCX / Photo)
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
            <div
              {...getRootProps()}
              className={`border border-dashed rounded-xl p-7 text-center transition-colors cursor-pointer ${
                isDragActive
                  ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/30'
                  : 'border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/50 hover:border-slate-400 dark:hover:border-slate-600'
              }`}
            >
              <input {...getInputProps()} disabled={publishing} />
              <div className="mx-auto w-10 h-10 rounded-lg bg-blue-600/10 border border-blue-600/20 flex items-center justify-center mb-3">
                <Upload className="w-5 h-5 text-blue-600 dark:text-blue-400" />
              </div>
              {selectedFile ? (
                <div>
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100 flex items-center justify-center gap-2">
                    <FileText className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                    <span className="truncate max-w-xs">{selectedFile.name}</span>
                  </p>
                  <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-1">
                    {formatBytes(selectedFile.size)} · Click or drop to replace
                  </p>
                </div>
              ) : (
                <div>
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    {isDragActive ? 'Drop lecture note here' : 'Drop PDF, Word doc, text, or board photo'}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Supports PDF, DOCX, TXT, MD, PNG, JPG up to 20 MB
                  </p>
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

          {error && (
            <div
              role="alert"
              className="px-3.5 py-2.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300"
            >
              {error}
            </div>
          )}

          <div className="flex items-center justify-between pt-2 border-t border-slate-200 dark:border-slate-800">
            <span className="text-xs text-slate-500 dark:text-slate-400 truncate pr-2">
              {publishing ? statusText : 'Saved privately to your personal Vault'}
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={publishing}
                onClick={onClose}
                className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  publishing ||
                  (mode === 'upload' ? !selectedFile : !writtenBody.trim() && !title.trim())
                }
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                {publishing && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{publishing ? 'Saving...' : 'Save to Library'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
