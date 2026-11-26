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
  TOPICS_MAX_COUNT: 8,
  TOPIC_MAX_LENGTH: 40,
  CHAT_MESSAGES_MAX: 100,
  MAX_FILE_BYTES: 20 * 1024 * 1024, // 20 MB per file
} as const;

export type ContentVisibility = 'private' | 'study_group';

export interface CourseFolder {
  id: string;
  ownerId: string;
  visibility: ContentVisibility;
  studyGroupId?: string;
  code: string;
  name: string;
  color: string;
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
  topics: string[];
  mastered?: boolean;
  masteredAtMs?: number;
  lastQuizScore?: number;
  lastQuizTotal?: number;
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
  explanation: string;
}

export interface QuizResponse {
  questions: QuizQuestion[];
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

export function sanitizeId(raw: string, fallback = 'item'): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, VAULT_LIMITS.ID_MAX);
  return cleaned.length > 0 ? cleaned : fallback;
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
