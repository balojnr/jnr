import type {
  CourseFolder,
  Flashcard,
  LectureNote,
  QuizResultRecord,
  StudyTodoItem,
} from '../types/vault';

export interface CourseReadinessInsight {
  courseCode: string;
  courseName: string;
  color: string;
  totalNotes: number;
  masteredNotes: number;
  quizAttemptCount: number;
  averageQuizPercent: number | null;
  dueFlashcards: number;
  totalFlashcards: number;
  upcomingTasks: number;
}

export interface RevisionRecommendation {
  id: string;
  kind: 'retake_quiz' | 'review_flashcards' | 'first_quiz' | 'schedule_revision';
  courseCode: string;
  note?: LectureNote;
  title: string;
  evidence: string;
  priorityScore: number;
}

export interface AcademicIntelligenceSummary {
  totalNotes: number;
  masteredNotes: number;
  totalQuizAttempts: number;
  overallAccuracyPercent: number | null;
  totalDueFlashcards: number;
  courseInsights: CourseReadinessInsight[];
  recommendations: RevisionRecommendation[];
}

export function computeAcademicIntelligence(input: {
  courses: CourseFolder[];
  notes: LectureNote[];
  quizResults: QuizResultRecord[];
  flashcards: Flashcard[];
  todos: StudyTodoItem[];
  nowMs?: number;
}): AcademicIntelligenceSummary {
  const nowMs = input.nowMs ?? Date.now();
  const { courses, notes, quizResults, flashcards, todos } = input;

  const latestResultByNote = new Map<string, QuizResultRecord>();
  for (const res of quizResults) {
    const existing = latestResultByNote.get(res.noteId);
    if (!existing || res.completedAtMs >= existing.completedAtMs) {
      latestResultByNote.set(res.noteId, res);
    }
  }

  let totalQuizPoints = 0;
  let totalQuizPossible = 0;
  for (const r of quizResults) {
    if (r.total > 0) {
      totalQuizPoints += Math.max(0, r.score);
      totalQuizPossible += r.total;
    }
  }

  const overallAccuracyPercent =
    totalQuizPossible > 0 ? Math.round((totalQuizPoints / totalQuizPossible) * 100) : null;

  const totalDueFlashcards = flashcards.filter((c) => c.nextReviewAtMs <= nowMs).length;

  // Build unique course codes from both folders and notes
  const courseMap = new Map<string, CourseFolder>();
  for (const c of courses) {
    courseMap.set(c.code.toUpperCase(), c);
  }
  const allCodes = new Set<string>();
  for (const c of courses) allCodes.add(c.code.toUpperCase());
  for (const n of notes) allCodes.add((n.courseCode || 'GENERAL').toUpperCase());

  const courseInsights: CourseReadinessInsight[] = Array.from(allCodes)
    .sort((a, b) => a.localeCompare(b))
    .map((code) => {
      const folder = courseMap.get(code);
      const courseNotes = notes.filter((n) => (n.courseCode || 'GENERAL').toUpperCase() === code);
      const courseResults = quizResults.filter(
        (r) => (r.courseCode || 'GENERAL').toUpperCase() === code && r.total > 0
      );
      const courseCards = flashcards.filter(
        (f) => (f.courseCode || 'GENERAL').toUpperCase() === code
      );
      const dueFlashcards = courseCards.filter((f) => f.nextReviewAtMs <= nowMs).length;
      const upcomingTasks = todos.filter(
        (t) => !t.completed && (t.courseCode || 'GENERAL').toUpperCase() === code
      ).length;

      const cPoints = courseResults.reduce((acc, r) => acc + Math.max(0, r.score), 0);
      const cPossible = courseResults.reduce((acc, r) => acc + r.total, 0);

      return {
        courseCode: code,
        courseName: folder?.name || code,
        color: folder?.color || '#2563EB',
        totalNotes: courseNotes.length,
        masteredNotes: courseNotes.filter((n) => Boolean(n.mastered)).length,
        quizAttemptCount: courseResults.length,
        averageQuizPercent: cPossible > 0 ? Math.round((cPoints / cPossible) * 100) : null,
        dueFlashcards,
        totalFlashcards: courseCards.length,
        upcomingTasks,
      };
    })
    .filter((c) => c.totalNotes > 0 || c.quizAttemptCount > 0 || c.totalFlashcards > 0);

  const recommendations: RevisionRecommendation[] = [];

  // 1. Weak quiz topics (< 60% on latest attempt or recorded on note)
  for (const note of notes) {
    const latest = latestResultByNote.get(note.id);
    const score = latest ? latest.score : note.lastQuizScore;
    const total = latest ? latest.total : note.lastQuizTotal;
    if (typeof score === 'number' && typeof total === 'number' && total > 0) {
      const pct = Math.round((score / total) * 100);
      if (pct < 60) {
        recommendations.push({
          id: `rec_retake_${note.id}`,
          kind: 'retake_quiz',
          courseCode: note.courseCode,
          note,
          title: `Retake 5-Q Quiz on "${note.title}"`,
          evidence: `Latest attempt: ${score}/${total} (${pct}%) — below 60% mastery target`,
          priorityScore: 100 - pct,
        });
      }
    } else if (!note.mastered) {
      recommendations.push({
        id: `rec_first_${note.id}`,
        kind: 'first_quiz',
        courseCode: note.courseCode,
        note,
        title: `Test understanding of "${note.title}"`,
        evidence: 'Saved in Vault with 0 quiz attempts recorded',
        priorityScore: 55,
      });
    }
  }

  // 2. Due flashcards per course
  for (const ci of courseInsights) {
    if (ci.dueFlashcards > 0) {
      recommendations.push({
        id: `rec_cards_${ci.courseCode}`,
        kind: 'review_flashcards',
        courseCode: ci.courseCode,
        title: `Review ${ci.dueFlashcards} due ${ci.courseCode} ${
          ci.dueFlashcards === 1 ? 'flashcard' : 'flashcards'
        }`,
        evidence: `${ci.dueFlashcards} of ${ci.totalFlashcards} flashcards scheduled for active recall today`,
        priorityScore: 60 + Math.min(35, ci.dueFlashcards * 3),
      });
    }
  }

  // 3. Unscheduled revision for weak courses (< 65% avg quiz with 0 upcoming tasks)
  for (const ci of courseInsights) {
    if (
      ci.averageQuizPercent !== null &&
      ci.averageQuizPercent < 65 &&
      ci.upcomingTasks === 0
    ) {
      recommendations.push({
        id: `rec_plan_${ci.courseCode}`,
        kind: 'schedule_revision',
        courseCode: ci.courseCode,
        title: `Schedule focused ${ci.courseCode} revision block`,
        evidence: `${ci.averageQuizPercent}% average quiz score with no upcoming study tasks planned`,
        priorityScore: 80,
      });
    }
  }

  recommendations.sort((a, b) => b.priorityScore - a.priorityScore);

  return {
    totalNotes: notes.length,
    masteredNotes: notes.filter((n) => Boolean(n.mastered)).length,
    totalQuizAttempts: quizResults.length,
    overallAccuracyPercent,
    totalDueFlashcards,
    courseInsights,
    recommendations: recommendations.slice(0, 8),
  };
}
