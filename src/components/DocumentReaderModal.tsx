import { useEffect, useState } from 'react';
import {
  Award,
  Calculator,
  Download,
  Loader2,
  MessageSquareText,
  X,
} from 'lucide-react';
import { getFileBlob } from '../lib/localStore';
import { formatBytes, formatDateMs, type LectureNote } from '../types/vault';
import type { PracticeMode } from './PracticeModal';
import { MarkdownRenderer } from './MarkdownRenderer';

interface DocumentReaderModalProps {
  storageUserId: string;
  note: LectureNote | null;
  courseColor?: string;
  onClose: () => void;
  onAskAI: (note: LectureNote) => void;
  onOpenPractice: (note: LectureNote, mode: PracticeMode) => void;
}

export function DocumentReaderModal({
  storageUserId,
  note,
  courseColor = '#2563EB',
  onClose,
  onAskAI,
  onOpenPractice,
}: DocumentReaderModalProps) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loadingBlob, setLoadingBlob] = useState(false);
  const [viewMode, setViewMode] = useState<'readable' | 'original'>('readable');

  useEffect(() => {
    if (!note) return;
    let revoked = false;
    let url: string | null = null;

    const isBinaryPreview =
      note.mimeType === 'application/pdf' ||
      note.fileName.toLowerCase().endsWith('.pdf') ||
      note.mimeType.startsWith('image/');

    setViewMode(isBinaryPreview ? 'original' : 'readable');
    setLoadingBlob(true);
    setBlobUrl(null);

    getFileBlob(storageUserId, note.id)
      .then((record) => {
        if (revoked) return;
        if (record) {
          url = URL.createObjectURL(record.blob);
          setBlobUrl(url);
        } else if (note.contentText) {
          const fallbackBlob = new Blob([note.contentText], { type: 'text/markdown;charset=utf-8' });
          url = URL.createObjectURL(fallbackBlob);
          setBlobUrl(url);
        }
      })
      .finally(() => {
        if (!revoked) setLoadingBlob(false);
      });

    return () => {
      revoked = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [note?.id, note?.mimeType, note?.fileName, note?.contentText]);

  useEffect(() => {
    if (!note) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [note, onClose]);

  if (!note) return null;

  const isPdf =
    note.mimeType === 'application/pdf' || note.fileName.toLowerCase().endsWith('.pdf');
  const isImage = note.mimeType.startsWith('image/');
  const hasBinaryViewer = Boolean((isPdf || isImage) && blobUrl);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-5 bg-slate-950/75 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="doc-reader-title"
    >
      <div className="w-full max-w-5xl h-[90vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-xs mb-1">
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md font-mono font-semibold bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 shrink-0">
                <span
                  className="w-2 h-2 rounded-xs"
                  style={{ backgroundColor: courseColor }}
                />
                <span>{note.courseCode}</span>
              </span>
              {note.mastered && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0">
                  <Award className="w-3 h-3" />
                  <span>Mastered</span>
                </span>
              )}
              <span className="text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
                {note.fileName} · {formatBytes(note.fileSize)} · {formatDateMs(note.createdAtMs)}
              </span>
            </div>
            <h2
              id="doc-reader-title"
              className="text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100 truncate"
            >
              {note.title}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {blobUrl && (
              <a
                href={blobUrl}
                download={note.fileName}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download</span>
              </a>
            )}

            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenPractice(note, 'quant');
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Calculator className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              <span>Practice Calculations</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenPractice(note, 'quiz');
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Award className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>5-Q Quiz</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onClose();
                onAskAI(note);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <MessageSquareText className="w-3.5 h-3.5" />
              <span>Chat with AI</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close document reader"
              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Sub-toolbar for switching between Original File & Readable Transcript */}
        {(isPdf || isImage) && (
          <div className="px-5 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex items-center justify-between shrink-0">
            <div className="inline-flex p-0.5 rounded-lg bg-slate-200/70 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => setViewMode('original')}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  viewMode === 'original'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                Original File
              </button>
              <button
                type="button"
                onClick={() => setViewMode('readable')}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  viewMode === 'readable'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                Readable Text
              </button>
            </div>
            {note.topics.length > 0 && (
              <span className="hidden sm:inline text-xs text-slate-500 dark:text-slate-400">
                {note.topics.join(' · ')}
              </span>
            )}
          </div>
        )}

        {/* Document Content Body */}
        <div className="flex-1 min-h-0 overflow-y-auto bg-slate-50/50 dark:bg-slate-950/40 p-5 sm:p-8">
          {loadingBlob ? (
            <div className="h-full flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Loading document...</span>
            </div>
          ) : viewMode === 'original' && hasBinaryViewer ? (
            isPdf ? (
              <iframe
                src={blobUrl!}
                title={note.fileName}
                className="w-full h-full min-h-[500px] rounded-lg border border-slate-200 dark:border-slate-800 bg-white"
              />
            ) : (
              <div className="h-full flex items-center justify-center">
                <img
                  src={blobUrl!}
                  alt={note.fileName}
                  referrerPolicy="no-referrer"
                  className="max-w-full max-h-full object-contain rounded-lg border border-slate-200 dark:border-slate-800"
                />
              </div>
            )
          ) : (
            <div className="max-w-3xl mx-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 sm:p-8">
              <MarkdownRenderer
                content={note.contentText || 'No readable text available for this document.'}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
