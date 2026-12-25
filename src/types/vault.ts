export const VAULT_LIMITS = {
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
  ID_MAX: 128,
  DISPLAY_NAME_MAX: 120,
  EMAIL_MAX: 320,
  PHOTO_URL_MAX: 500,
  COURSE_CODE_MAX: 32,
  COURSE_NAME_MAX: 100,
  COURSE_COLOR_MAX: 24,
  TITLE_MAX: 160,
  FILE_NAME_MAX: 200,
  MIME_TYPE_MAX: 150,
  CONTENT_TEXT_MAX: 60000,
  PERSONAL_NOTES_MAX: 20000,
  TOPICS_MAX_COUNT: 8,
  TOPIC_MAX_LENGTH: 40,
  CHAT_MESSAGES_MAX: 100,
  TODO_NOTES_MAX: 500,
  FLASHCARD_FRONT_MAX: 1000,
  FLASHCARD_BACK_MAX: 4000,
  ASSESSMENT_TITLE_MAX: 120,
  MAX_FILE_BYTES: 20 * 1024 * 1024, // 20 MB per local handout
} as const;

export type ContentVisibility = 'private' | 'study_group';
export type TodoTimeSlot = 'morning' | 'afternoon' | 'evening' | 'anytime';
export type TodoPriority = 'high' | 'medium' | 'low';

export type ResourceOrigin = 'student_private' | 'verified_lecture' | 'approved_past_question';

export interface AcademicHierarchy {
  universityName?: string;
  faculty?: string;
  department?: string;
  level?: string;
  semester?: string;
}

export interface CourseFolder {
  id: string;
  ownerId: string;
  visibility: ContentVisibility;
  studyGroupId?: string;
  code: string;
  name: string;
  color: string;
  hierarchy?: AcademicHierarchy;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface LectureNote {
  id: string;
  ownerId: string;
  visibility: ContentVisibility;
  studyGroupId?: string;
  courseCode: string;
  title: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  contentText: string;
  personalNotes?: string;
  topics: string[];
  mastered?: boolean;
  masteredAtMs?: number;
  lastQuizScore?: number;
  lastQuizTotal?: number;
  storagePath?: string;
  fileChunkCount?: number;
  slideCount?: number;
  resourceOrigin?: ResourceOrigin;
  hierarchy?: AcademicHierarchy;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface ChatAttachment {
  id: string;
  title: string;
  courseCode: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  contentText?: string;
  base64Data?: string;
  source: 'library' | 'device';
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  attachmentLabels?: string[];
  createdAtMs: number;
}

export interface ChatSession {
  id: string;
  ownerId: string;
  visibility: ContentVisibility;
  title: string;
  examCramMode: boolean;
  attachmentNoteIds: string[];
  messages: ChatMessage[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface QuizResultRecord {
  id: string;
  ownerId: string;
  noteId: string;
  courseCode: string;
  score: number;
  total: number;
  completedAtMs: number;
  answers?: Array<number | null>;
  passed?: boolean;
  verified?: boolean;
  receiptSignature?: string;
  syncStatus?: 'pending' | 'synced';
}

export interface StudyTodoItem {
  id: string;
  ownerId: string;
  visibility: ContentVisibility;
  studyGroupId?: string;
  title: string;
  notes?: string;
  courseCode?: string;
  noteId?: string;
  noteTitle?: string;
  scheduledDate: string; // YYYY-MM-DD
  timeSlot: TodoTimeSlot;
  startTime?: string;
  durationMinutes: number;
  priority: TodoPriority;
  completed: boolean;
  completedAtMs?: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface Flashcard {
  id: string;
  ownerId: string;
  courseCode: string;
  noteId?: string;
  noteTitle?: string;
  front: string;
  back: string;
  intervalDays: number;
  repetitions: number;
  easeFactor: number;
  nextReviewAtMs: number;
  lastReviewedAtMs?: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export type AssessmentCategory = 'assignment' | 'quiz' | 'midterm' | 'lab' | 'project' | 'final';

export interface CourseAssessment {
  id: string;
  ownerId: string;
  courseCode: string;
  title: string;
  category: AssessmentCategory;
  weightPercent: number;
  scorePercent?: number;
  completed: boolean;
  dueDate?: string;
  createdAtMs: number;
  updatedAtMs: number;
}

// Modular types prepared for upcoming invite-only Study Groups & Peer Teaching module
export interface StudyGroupRoom {
  id: string;
  name: string;
  courseCode: string;
  inviteCode: string;
  createdBy: string;
  createdAtMs: number;
}

export interface StudyGroupTodoItem {
  id: string;
  groupId: string;
  title: string;
  completed: boolean;
  assignedTo?: string;
  createdAtMs: number;
}

export interface ExtractResponse {
  title: string;
  topics: string[];
  contentText: string;
}

export interface QuizQuestion {
  id: string;
  question: string;
  options: string[];
  correctIndex: number;
  sourceRef?: string;
  explanation: string;
}

export interface QuizResponse {
  questions: QuizQuestion[];
  quizToken?: string;
}

export interface StudyPackFlashcard {
  front: string;
  back: string;
}

export interface StudyPackPlanTask {
  title: string;
  notes?: string;
  scheduledDate: string;
  timeSlot: TodoTimeSlot;
  durationMinutes: number;
  priority: TodoPriority;
  completed?: boolean;
}

export interface StudyPackResponse {
  title: string;
  topics: string[];
  examBreakdown: string;
  contentText: string;
  flashcards: StudyPackFlashcard[];
  quiz: QuizResponse;
}

export const HANDOUT_BREAKDOWN_DELIMITER = '\n\n--- Full Handout Text ---\n\n';

export function composeNoteContentWithBreakdown(
  examBreakdown: string,
  handoutText: string
): string {
  const cleanBreakdown = (examBreakdown || '').trim();
  const cleanHandout = (handoutText || '').trim();
  if (!cleanBreakdown) return cleanHandout.slice(0, VAULT_LIMITS.CONTENT_TEXT_MAX);
  if (!cleanHandout || cleanHandout === cleanBreakdown) {
    return cleanBreakdown.slice(0, VAULT_LIMITS.CONTENT_TEXT_MAX);
  }
  const combined = `${cleanBreakdown}${HANDOUT_BREAKDOWN_DELIMITER}${cleanHandout}`;
  if (combined.length <= VAULT_LIMITS.CONTENT_TEXT_MAX) {
    return combined;
  }
  const maxHandout = Math.max(
    0,
    VAULT_LIMITS.CONTENT_TEXT_MAX - cleanBreakdown.length - HANDOUT_BREAKDOWN_DELIMITER.length
  );
  if (maxHandout < 200) {
    return cleanBreakdown.slice(0, VAULT_LIMITS.CONTENT_TEXT_MAX);
  }
  return `${cleanBreakdown}${HANDOUT_BREAKDOWN_DELIMITER}${cleanHandout.slice(0, maxHandout)}`;
}

export function splitNoteBreakdownAndText(contentText: string): {
  examBreakdown: string;
  handoutText: string;
} {
  const raw = (contentText || '').trim();
  const idx = raw.indexOf(HANDOUT_BREAKDOWN_DELIMITER.trim());
  if (idx >= 0) {
    const marker = '--- Full Handout Text ---';
    const markerPos = raw.indexOf(marker);
    if (markerPos >= 0) {
      return {
        examBreakdown: raw.slice(0, markerPos).trim(),
        handoutText: raw.slice(markerPos + marker.length).trim(),
      };
    }
  }
  return {
    examBreakdown: '',
    handoutText: raw,
  };
}

export interface SubmissionRequest {
  attemptId: string;
  noteId: string;
  courseCode: string;
  quizToken: string;
  answers: Array<number | null>;
}

export interface SubmissionQuestionResult {
  questionIndex: number;
  selectedIndex: number | null;
  correctIndex: number;
  isCorrect: boolean;
}

export interface SubmissionReceipt {
  attemptId: string;
  uid: string;
  noteId: string;
  courseCode: string;
  score: number;
  total: number;
  passed: boolean;
  verified: boolean;
  gradedAtMs: number;
  deduplicated: boolean;
  receiptSignature: string;
  results: SubmissionQuestionResult[];
}

export interface QuantVariable {
  symbol: string;
  meaning: string;
}

export interface QuantFormula {
  name: string;
  expression: string;
  variables: QuantVariable[];
  whenToUse: string;
}

export interface QuantGivenValue {
  label: string;
  value: string;
}

export interface QuantProblemStep {
  stepNumber: number;
  title: string;
  calculation: string;
  result: string;
  explanation: string;
}

export interface QuantProblem {
  formulaName: string;
  scenarioTitle: string;
  prompt: string;
  givenValues: QuantGivenValue[];
  targetUnit: string;
  expectedAnswer: string;
  numericAnswer: number;
  hint: string;
  steps: QuantProblemStep[];
}

export interface QuantLabResponse {
  formulas: QuantFormula[];
  problem: QuantProblem;
  noteHasExplicitFormulas: boolean;
}

export interface MathSolverStep {
  stepNumber: number;
  title: string;
  expression: string;
  explanation: string;
}

export interface MathSolverResponse {
  problemSummary: string;
  conceptUsed: string;
  finalAnswer: string;
  steps: MathSolverStep[];
  verifyTip: string;
}

export interface StudyPlanTaskSuggestion {
  title: string;
  notes: string;
  courseCode?: string;
  noteId?: string;
  noteTitle?: string;
  scheduledDate: string;
  timeSlot: TodoTimeSlot;
  durationMinutes: number;
  priority: TodoPriority;
}

export interface StudyPlanResponse {
  planSummary: string;
  tasks: StudyPlanTaskSuggestion[];
}

export function getTodayDateKey(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function sanitizeId(raw: string, fallback = 'item'): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, VAULT_LIMITS.ID_MAX);
  return cleaned.length > 0 ? cleaned : fallback;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ppt: 'application/vnd.ms-powerpoint',
  txt: 'text/plain',
  log: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

export function inferMimeType(fileName: string, rawMime?: string): string {
  const trimmed = (rawMime || '').trim();
  if (trimmed && trimmed !== 'application/octet-stream') {
    return trimmed;
  }
  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  return MIME_BY_EXTENSION[ext] || trimmed || 'application/octet-stream';
}

export function isPptxNote(note: Pick<LectureNote, 'fileName' | 'mimeType'>): boolean {
  const lowerName = (note.fileName || '').toLowerCase();
  const lowerMime = (note.mimeType || '').toLowerCase();
  return (
    lowerName.endsWith('.pptx') ||
    lowerMime.includes('presentationml.presentation')
  );
}

export type NoteFileBadge = 'PDF' | 'DOCX' | 'PPTX' | 'TXT' | 'MD' | 'CSV' | 'IMG' | 'FILE';

export function getNoteFileTypeBadge(note: Pick<LectureNote, 'fileName' | 'mimeType'>): NoteFileBadge {
  const ext = (note.fileName || '').split('.').pop()?.toLowerCase() || '';
  const mime = (note.mimeType || '').toLowerCase();

  if (ext === 'pptx' || mime.includes('presentationml')) return 'PPTX';
  if (ext === 'docx' || mime.includes('wordprocessingml')) return 'DOCX';
  if (ext === 'pdf' || mime === 'application/pdf') return 'PDF';
  if (ext === 'csv' || mime === 'text/csv') return 'CSV';
  if (ext === 'md' || ext === 'markdown' || mime === 'text/markdown') return 'MD';
  if (ext === 'txt' || ext === 'log' || mime.startsWith('text/')) return 'TXT';
  if (
    mime.startsWith('image/') ||
    ext === 'png' ||
    ext === 'jpg' ||
    ext === 'jpeg' ||
    ext === 'webp' ||
    ext === 'gif'
  ) {
    return 'IMG';
  }
  return 'FILE';
}

export function extractSlideCountFromNote(
  note: Pick<LectureNote, 'slideCount' | 'contentText' | 'fileName' | 'mimeType'>
): number | null {
  if (!isPptxNote(note)) return null;
  if (typeof note.slideCount === 'number' && Number.isFinite(note.slideCount) && note.slideCount > 0) {
    return Math.round(note.slideCount);
  }
  const text = note.contentText || '';
  if (!text) return null;

  // Match explicit slide-count summary markers (used for image-heavy or truncated decks)
  const summaryMatch =
    text.match(/\[Truncated after [\d,]+ characters\s+—\s+(\d+)\s+slides?\s+total\]/i) ||
    text.match(/PowerPoint(?:\s+deck|\s+presentation)?\s+"[^"]+"\s+\((\d+)\s+slides?\)/i);
  if (summaryMatch) {
    const parsed = Number(summaryMatch[1]);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }

  // Match both modern "[Slide N]" and legacy "--- Slide N: ... ---" headers
  const slideHeaders = [
    ...Array.from(text.matchAll(/^\[Slide\s+(\d+)\]/gm)),
    ...Array.from(text.matchAll(/^---\s+Slide\s+(\d+):/gm)),
  ];
  if (slideHeaders.length === 0) return null;
  let maxSlideNum = 0;
  for (const m of slideHeaders) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > maxSlideNum) {
      maxSlideNum = n;
    }
  }
  return maxSlideNum > 0 ? maxSlideNum : slideHeaders.length;
}

export function normalizeCourseCode(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, ' ').toUpperCase();
  return (cleaned || 'GENERAL').slice(0, VAULT_LIMITS.COURSE_CODE_MAX);
}

export function sanitizeTopics(topics: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const topic of topics) {
    const clean = topic.trim().replace(/^#/, '').slice(0, VAULT_LIMITS.TOPIC_MAX_LENGTH);
    if (clean.length > 0 && !seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      result.push(clean);
    }
    if (result.length >= VAULT_LIMITS.TOPICS_MAX_COUNT) break;
  }
  return result;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDateMs(ms: number): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(new Date(ms));
  } catch {
    return 'Today';
  }
}

export const COURSE_PALETTE = [
  '#2563EB', // Cobalt
  '#059669', // Emerald
  '#D97706', // Amber
  '#0891B2', // Cyan
  '#E11D48', // Rose
  '#475569', // Slate
];

export function pickCourseColor(code: string): string {
  let hash = 0;
  for (let i = 0; i < code.length; i++) {
    hash = (hash * 31 + code.charCodeAt(i)) >>> 0;
  }
  return COURSE_PALETTE[hash % COURSE_PALETTE.length];
}

export type FlashcardRating = 'again' | 'good' | 'easy';

export function computeNextSm2Schedule(
  card: Pick<Flashcard, 'intervalDays' | 'repetitions' | 'easeFactor'>,
  rating: FlashcardRating,
  nowMs = Date.now()
): {
  intervalDays: number;
  repetitions: number;
  easeFactor: number;
  nextReviewAtMs: number;
  lastReviewedAtMs: number;
} {
  const DAY_MS = 24 * 60 * 60 * 1000;
  let intervalDays = Math.max(0, Math.round(card.intervalDays || 0));
  let repetitions = Math.max(0, Math.round(card.repetitions || 0));
  let easeFactor = Number(card.easeFactor || 2.5);

  if (rating === 'again') {
    repetitions = 0;
    intervalDays = 1;
    easeFactor = Math.max(1.3, Number((easeFactor - 0.2).toFixed(2)));
  } else if (rating === 'good') {
    if (repetitions === 0) intervalDays = 1;
    else if (repetitions === 1) intervalDays = 3;
    else intervalDays = Math.min(3650, Math.max(4, Math.round(intervalDays * easeFactor)));
    repetitions += 1;
  } else {
    // easy
    if (repetitions === 0) intervalDays = 3;
    else if (repetitions === 1) intervalDays = 6;
    else intervalDays = Math.min(3650, Math.max(7, Math.round(intervalDays * easeFactor * 1.3)));
    repetitions += 1;
    easeFactor = Math.min(5.0, Number((easeFactor + 0.15).toFixed(2)));
  }

  return {
    intervalDays,
    repetitions,
    easeFactor,
    nextReviewAtMs: nowMs + intervalDays * DAY_MS,
    lastReviewedAtMs: nowMs,
  };
}
