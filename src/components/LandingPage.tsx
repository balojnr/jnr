import { useState } from 'react';
import {
  ArrowRight,
  Award,
  BookOpen,
  Calculator,
  Calendar,
  CheckCircle2,
  ChevronDown,
  FileUp,
  Layers,
  MessageSquareText,
  Share2,
  Sparkles,
} from 'lucide-react';
import { PWAInstallButton } from './PWAInstallButton';

interface LandingPageProps {
  isCloudConnected: boolean;
  isDemoSession: boolean;
  hasSavedNotes: boolean;
  onStartHandout: () => void;
  onTrySampleHandout?: () => void;
  onOpenAskAi: () => void;
  onOpenPlanner: () => void;
  onStartDemoSession: () => void;
  onOpenAuth: () => void;
  onOpenFeedbackContact: () => void;
}

interface FaqItem {
  question: string;
  answer: string;
}

const LANDING_FAQS: FaqItem[] = [
  {
    question: 'Can I transfer lecture handouts directly from WhatsApp into KlasVault?',
    answer:
      'Yes. Install KlasVault to add it to your Share menu (WhatsApp, Telegram, or Google Drive → KlasVault), or tap Transfer from WhatsApp & Apps to pick saved files at once with automatic course-code detection.',
  },
  {
    question: 'Is KlasVault built for every university level and department?',
    answer:
      'Yes. KlasVault adapts automatically to any uploaded course from 100-level foundations through 500-level and postgraduate modules across Sciences, Engineering, Law, Medicine, Arts, Finance, and Management.',
  },
  {
    question: 'How are the 5-question quizzes calibrated for university exams?',
    answer:
      'Every single question from Q1 to Q5 is built as a complex multi-step, scenario, boundary-trap, or synthesis exam problem, with explanations showing both why the right answer works and why each distractor fails.',
  },
  {
    question: 'Can I revise handouts, flashcards, quizzes, and study plans without mobile data?',
    answer:
      'Yes. File extraction happens inside your phone browser without uploading 20 MB slides, and every breakdown, flashcard deck, quiz, chat history, and countdown plan stays cached offline in IndexedDB.',
  },
];

type WalkthroughStepKey = 'import' | 'breakdown' | 'quiz' | 'offline';

const WALKTHROUGH_STEPS: Array<{
  key: WalkthroughStepKey;
  index: string;
  label: string;
  title: string;
  summary: string;
  previewEyebrow: string;
  previewTitle: string;
  previewPoints: string[];
  previewFooter: string;
}> = [
  {
    key: 'import',
    index: '01',
    label: 'WhatsApp & Drive',
    title: 'Bring class handouts in without burning data',
    summary:
      'Share PDF, DOCX, or PPTX slides straight from WhatsApp, Google Drive, or Telegram, or batch-pick saved files. Browser extraction parses pages locally so 20 MB slide decks stay light.',
    previewEyebrow: 'FIN_301_Capital_Budgeting.pdf · 4 slides',
    previewTitle: 'Course FIN 301 detected automatically',
    previewPoints: [
      'Extracted locally in browser with [Page 1]–[Page 4] citation markers',
      'Clean text payload under 60 KB ready for weak campus connections',
      'Stored offline in IndexedDB under your private study vault',
    ],
    previewFooter: 'Zero 20 MB re-uploads required',
  },
  {
    key: 'breakdown',
    index: '02',
    label: 'Exam Breakdown',
    title: 'See exact formulas, definitions & lecturer traps',
    summary:
      'Skip skimming 60 cluttered slides before a test. Get a focused exam sheet organized into core concepts, exact definitions lecturers grade on, worked steps, and page citations.',
    previewEyebrow: 'Exam Breakdown · FIN 301 [Page 2]',
    previewTitle: 'Net Present Value & Capital Rationing Rules',
    previewPoints: [
      'Worked Formula: NPV = Σ CF_t / (1 + r)^t − Initial Outlay',
      'Examiner Trap: Profitability Index can conflict with NPV under mutually exclusive scale differences',
      'Exact Citation: [Page 2, Section 3] Decision rule under single-period capital rationing',
    ],
    previewFooter: 'Readable anytime in Airplane Mode',
  },
  {
    key: 'quiz',
    index: '03',
    label: 'Complex Q1–Q5',
    title: 'Practise real university exam rigor, question by question',
    summary:
      'Every item from Q1 to Q5 tests multi-step reasoning, calculations, or boundary traps tailored to 100L–500L+ courses—showing why the right answer works and why each trap fails.',
    previewEyebrow: 'Question 5 of 5 · Scenario Synthesis',
    previewTitle:
      'Project S (−₦10,000 NPV) vs Project T (+₦20,000 NPV) under strict capital rationing',
    previewPoints: [
      'Correct Answer: Select Project T (+₦20,000) — maximizes firm wealth per constrained capital rule',
      'Why Distractor A fails: Ignores compounding after Year 2',
      'Why Distractor C fails: Uses accounting payback instead of discounted cash flows',
    ],
    previewFooter: 'Timed 10-minute exam simulator built in',
  },
  {
    key: 'offline',
    index: '04',
    label: 'Offline Plan',
    title: 'Keep revising when campus power or network drops',
    summary:
      'Turn your handouts into spaced-repetition flashcards, strictly grounded Ask AI Q&A, and a countdown study checklist synced when you reconnect.',
    previewEyebrow: 'Revision Countdown · 4 Tasks Scheduled',
    previewTitle: 'All 4 workspace tabs cached offline on this device',
    previewPoints: [
      '10 active-recall flashcards scheduled with SM-2 spaced repetition',
      'Countdown revision blocks ready for 1-tap check-offs anywhere',
      'Quiz scores queued safely and synced automatically when online',
    ],
    previewFooter: 'Saved Offline · IndexedDB + Cloud Sync',
  },
];

export function LandingPage({
  isCloudConnected,
  isDemoSession,
  hasSavedNotes,
  onStartHandout,
  onTrySampleHandout,
  onOpenAskAi,
  onOpenPlanner,
  onStartDemoSession,
  onOpenAuth,
  onOpenFeedbackContact,
}: LandingPageProps) {
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [campusImgFailed, setCampusImgFailed] = useState(false);
  const [openFaqIndex, setOpenFaqIndex] = useState<number | null>(0);
  const [activeWalkthrough, setActiveWalkthrough] = useState<WalkthroughStepKey>('import');

  const currentStep =
    WALKTHROUGH_STEPS.find((s) => s.key === activeWalkthrough) || WALKTHROUGH_STEPS[0];

  return (
    <div className="w-full">
      {/* 1. Airy Cubbes-Caliber Hero Section */}
      <section
        aria-labelledby="landing-hero-heading"
        className="bg-gradient-to-b from-[#EAF0FF]/75 via-[#F7F8FD] to-[#F7F8FD] dark:from-[#111C38]/80 dark:via-[#0B1120] dark:to-[#0B1120]"
      >
        <div className="max-w-5xl mx-auto px-4 sm:px-6 pt-8 sm:pt-14 pb-10 sm:pb-14">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center">
            <div className="lg:col-span-6 flex flex-col justify-center space-y-5 kv-fade-up">
              <p className="text-xs sm:text-sm font-semibold text-[#2563EB] dark:text-blue-400">
                100L–500L+ Academic Companion · Built for Campus Speed
              </p>

              <h1
                id="landing-hero-heading"
                className="text-[clamp(2.2rem,4.2vw,3.45rem)] leading-[1.07] font-bold tracking-tight text-slate-900 dark:text-slate-100 text-balance"
              >
                Turn lecture handouts into exam mastery — even offline.
              </h1>

              <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed max-w-xl">
                Designed for university students across Sciences, Engineering, Law, Medicine, Arts, and Finance. Bring PDF, DOCX, and PPTX handouts straight from WhatsApp or Drive, conquer complex Q1–Q5 exam practice, and revise anywhere without data.
              </p>

              <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 pt-1">
                <button
                  type="button"
                  onClick={onStartHandout}
                  className="kv-pressable min-h-[46px] inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-full text-sm font-semibold bg-[#2563EB] text-white hover:bg-blue-700 shadow-sm shadow-blue-600/20 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <FileUp className="w-4 h-4 shrink-0" />
                  <span>{hasSavedNotes ? 'Open Handout Vault' : 'Start With a Handout'}</span>
                  <ArrowRight className="w-4 h-4 shrink-0" />
                </button>

                {onTrySampleHandout ? (
                  <button
                    type="button"
                    onClick={onTrySampleHandout}
                    className="kv-pressable min-h-[46px] inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-full text-sm font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Sparkles className="w-4 h-4 text-[#2563EB] dark:text-blue-400 shrink-0" />
                    <span>Try Sample Handout</span>
                  </button>
                ) : !isCloudConnected && !isDemoSession ? (
                  <button
                    type="button"
                    onClick={onStartDemoSession}
                    className="kv-pressable min-h-[46px] inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-full text-sm font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Sparkles className="w-4 h-4 text-[#2563EB] dark:text-blue-400 shrink-0" />
                    <span>Try Demo Vault</span>
                  </button>
                ) : null}

                <PWAInstallButton label="Install App" />

                {!isCloudConnected && (
                  <button
                    type="button"
                    onClick={onOpenAuth}
                    className="kv-pressable min-h-[44px] px-2 text-sm font-medium text-slate-600 dark:text-slate-300 hover:text-[#2563EB] dark:hover:text-blue-400 hover:underline cursor-pointer whitespace-nowrap shrink-0"
                  >
                    Sign In
                  </button>
                )}
              </div>

              <p className="text-xs text-slate-500 dark:text-slate-400">
                WhatsApp · Google Drive · Telegram · PDF, DOCX, PPTX &amp; Whiteboard Photos · No account required
              </p>
            </div>

            {/* Right Column: Visual Study Showcase Frame */}
            <div className="lg:col-span-6 kv-fade-up" style={{ animationDelay: '70ms' }}>
              <div className="relative rounded-3xl overflow-hidden border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-[#111827] kv-surface group">
                <div className="relative aspect-[16/11] w-full overflow-hidden bg-slate-900">
                  {!heroImgFailed ? (
                    <img
                      src="/src/assets/images/klasvault_hero_study_1797516598178.jpg"
                      alt="University student study desk with structured lecture handouts and KlasVault exam workspace"
                      referrerPolicy="no-referrer"
                      onError={() => setHeroImgFailed(true)}
                      className="w-full h-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.02]"
                    />
                  ) : (
                    <div className="w-full h-full p-6 flex flex-col justify-between bg-gradient-to-br from-[#1E3A8A] via-[#1D4ED8] to-[#0F172A]">
                      <BookOpen className="w-8 h-8 text-blue-200" />
                      <div>
                        <p className="text-base font-semibold text-white">
                          KlasVault Offline Exam Workspace
                        </p>
                        <p className="text-xs text-blue-100/80 mt-1">
                          Exam breakdowns, spaced flashcards, and Q1–Q5 practice cached locally.
                        </p>
                      </div>
                    </div>
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-slate-950/75 via-slate-950/20 to-transparent" />
                  <div className="absolute bottom-3.5 inset-x-3.5 sm:bottom-4 sm:inset-x-4 rounded-2xl bg-white/95 dark:bg-[#111827]/95 backdrop-blur-md border border-white/60 dark:border-slate-700/80 p-3.5 sm:p-4 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[11px] font-mono font-semibold text-[#2563EB] dark:text-blue-400">
                        FIN 301 · Capital Budgeting
                      </p>
                      <p className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100 truncate mt-0.5">
                        Exam Breakdown · 10 Flashcards · 5-Q Quiz
                      </p>
                    </div>
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400 shrink-0 whitespace-nowrap">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>Saved Offline</span>
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* 4-Tile Proof & Precision Strip */}
          <div className="mt-10 grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            <div
              className="kv-fade-up kv-card-interactive rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-[#111827] kv-surface p-4 sm:p-5"
              style={{ animationDelay: '80ms' }}
            >
              <p className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                100L–500L+
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1.5 leading-relaxed">
                Tailored to every university level &amp; academic department
              </p>
            </div>
            <div
              className="kv-fade-up kv-card-interactive rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-[#111827] kv-surface p-4 sm:p-5"
              style={{ animationDelay: '120ms' }}
            >
              <p className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-[#2563EB] dark:text-blue-400">
                &lt; 60 KB
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1.5 leading-relaxed">
                Clean text parsed in-browser from 20 MB lecture slides
              </p>
            </div>
            <div
              className="kv-fade-up kv-card-interactive rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-[#111827] kv-surface p-4 sm:p-5"
              style={{ animationDelay: '160ms' }}
            >
              <p className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                WhatsApp
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1.5 leading-relaxed">
                Share directly from class chats &amp; Drive with auto course tags
              </p>
            </div>
            <div
              className="kv-fade-up kv-card-interactive rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-[#111827] kv-surface p-4 sm:p-5"
              style={{ animationDelay: '200ms' }}
            >
              <p className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                Q1–Q5
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1.5 leading-relaxed">
                Multi-step exam questions explaining every right &amp; trap choice
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Interactive 4-Step Product Walkthrough */}
      <section
        aria-labelledby="walkthrough-heading"
        className="max-w-5xl mx-auto px-4 sm:px-6 py-10 sm:py-14"
      >
        <div className="max-w-2xl space-y-2 mb-6 sm:mb-8">
          <p className="text-xs font-semibold text-[#2563EB] dark:text-blue-400">
            Interactive Preview
          </p>
          <h2
            id="walkthrough-heading"
            className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100 text-balance"
          >
            From WhatsApp group file to exam readiness in seconds
          </h2>
        </div>

        <div className="rounded-3xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-[#111827] kv-surface p-4 sm:p-6 space-y-5">
          {/* Interactive Step Segmented Tabs */}
          <div
            role="tablist"
            aria-label="KlasVault workflow steps"
            className="grid grid-cols-2 md:grid-cols-4 gap-2 p-1.5 rounded-2xl bg-[#F7F8FD] dark:bg-[#0B1120] border border-slate-200/70 dark:border-slate-800"
          >
            {WALKTHROUGH_STEPS.map((step) => {
              const isSelected = step.key === activeWalkthrough;
              return (
                <button
                  key={step.key}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => setActiveWalkthrough(step.key)}
                  className={`kv-pressable min-h-[44px] px-3 py-2 rounded-xl text-left transition-all cursor-pointer flex items-center gap-2 ${
                    isSelected
                      ? 'bg-white dark:bg-[#111827] text-[#2563EB] dark:text-blue-400 shadow-sm border border-slate-200/80 dark:border-slate-700 font-semibold'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 font-medium'
                  }`}
                >
                  <span className="text-[11px] font-mono tabular-nums opacity-75">
                    {step.index}
                  </span>
                  <span className="text-xs sm:text-sm truncate">{step.label}</span>
                </button>
              );
            })}
          </div>

          <div
            key={currentStep.key}
            className="kv-tab-enter grid grid-cols-1 lg:grid-cols-12 gap-6 items-center pt-1"
          >
            <div className="lg:col-span-5 space-y-3 px-1 sm:px-2">
              <p className="text-xs font-mono text-[#2563EB] dark:text-blue-400">
                Step {currentStep.index} of 04
              </p>
              <h3 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                {currentStep.title}
              </h3>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {currentStep.summary}
              </p>
              <div className="pt-1">
                <button
                  type="button"
                  onClick={onStartHandout}
                  className="kv-pressable min-h-[44px] inline-flex items-center gap-2 text-sm font-semibold text-[#2563EB] dark:text-blue-400 hover:underline cursor-pointer"
                >
                  <span>Try it with your own handout</span>
                  <ArrowRight className="w-4 h-4 shrink-0" />
                </button>
              </div>
            </div>

            <div className="lg:col-span-7 rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-[#F7F8FD] dark:bg-[#0B1120] p-5 sm:p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-slate-500 dark:text-slate-400">
                <span>{currentStep.previewEyebrow}</span>
                <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>Ready</span>
                </span>
              </div>
              <h4 className="text-base font-bold text-slate-900 dark:text-slate-100">
                {currentStep.previewTitle}
              </h4>
              <ul className="space-y-2.5 text-xs sm:text-sm text-slate-700 dark:text-slate-300">
                {currentStep.previewPoints.map((pt) => (
                  <li key={pt} className="flex items-start gap-2.5 leading-relaxed">
                    <CheckCircle2 className="w-4 h-4 text-[#2563EB] dark:text-blue-400 shrink-0 mt-0.5" />
                    <span>{pt}</span>
                  </li>
                ))}
              </ul>
              <div className="pt-3 border-t border-slate-200/80 dark:border-slate-800 text-xs font-mono text-slate-500 dark:text-slate-400">
                {currentStep.previewFooter}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 3. Asymmetric Capabilities Bento Grid */}
      <section
        aria-labelledby="capabilities-heading"
        className="max-w-5xl mx-auto px-4 sm:px-6 py-10 sm:py-12 border-t border-slate-200/80 dark:border-slate-800/80"
      >
        <div className="max-w-2xl space-y-2 mb-6 sm:mb-8">
          <p className="text-xs font-semibold text-[#2563EB] dark:text-blue-400">
            Built for Test-on-Test Survival
          </p>
          <h2
            id="capabilities-heading"
            className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100 text-balance"
          >
            Everything you need to pass, organized cleanly
          </h2>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-5">
          {/* 01. Spans 2 columns */}
          <article className="lg:col-span-2 kv-card-interactive rounded-3xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-[#111827] kv-surface overflow-hidden flex flex-col sm:flex-row">
            <div className="p-6 sm:p-7 flex-1 flex flex-col justify-between space-y-4">
              <div className="space-y-2.5">
                <span className="inline-flex items-center gap-1.5 text-xs font-mono text-[#2563EB] dark:text-blue-400">
                  <Share2 className="w-3.5 h-3.5 shrink-0" />
                  <span>01. Multi-Source Transfer</span>
                </span>
                <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                  WhatsApp, Google Drive &amp; Phone Files
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  Install KlasVault to share handouts directly from WhatsApp or Telegram, or batch-import files saved in Google Drive, Downloads, or iPhone Files. Text and exact [Page N] / [Slide N] citations extract right inside your browser.
                </p>
              </div>
              <button
                type="button"
                onClick={onStartHandout}
                className="kv-pressable min-h-[44px] self-start inline-flex items-center gap-1.5 text-xs font-semibold text-[#2563EB] dark:text-blue-400 hover:underline cursor-pointer"
              >
                <span>Open Transfer Hub</span>
                <ArrowRight className="w-3.5 h-3.5 shrink-0" />
              </button>
            </div>
            <div className="sm:w-56 md:w-64 shrink-0 bg-slate-100 dark:bg-[#0B1120] border-t sm:border-t-0 sm:border-l border-slate-200/80 dark:border-slate-800">
              {!campusImgFailed ? (
                <img
                  src="/src/assets/images/klasvault_mobile_campus_1797516599037.jpg"
                  alt="University students studying lecture notes together on phone and tablet in a campus library"
                  referrerPolicy="no-referrer"
                  onError={() => setCampusImgFailed(true)}
                  className="w-full h-48 sm:h-full object-cover"
                />
              ) : (
                <div className="w-full h-48 sm:h-full p-5 flex flex-col justify-center items-center text-center gap-2">
                  <FileUp className="w-6 h-6 text-[#2563EB] dark:text-blue-400" />
                  <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                    PDF · DOCX · PPTX
                  </span>
                </div>
              )}
            </div>
          </article>

          {/* 02. Spans 1 column */}
          <article className="kv-card-interactive rounded-3xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-[#111827] kv-surface p-6 sm:p-7 flex flex-col justify-between space-y-4">
            <div className="space-y-2.5">
              <span className="inline-flex items-center gap-1.5 text-xs font-mono text-[#2563EB] dark:text-blue-400">
                <Award className="w-3.5 h-3.5 shrink-0" />
                <span>02. University Difficulty</span>
              </span>
              <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                Complex Question-by-Question Practice
              </h3>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                Every single question from Q1 to Q5 tests multi-step reasoning, calculations, and lecturer traps across 100L–500L+ courses.
              </p>
            </div>
            <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
              All Faculties · Zero Fluff
            </p>
          </article>

          {/* 03. Spans 1 column */}
          <article className="kv-card-interactive rounded-3xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-[#111827] kv-surface p-6 sm:p-7 flex flex-col justify-between space-y-4">
            <div className="space-y-2.5">
              <span className="inline-flex items-center gap-1.5 text-xs font-mono text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>03. Airplane Mode</span>
              </span>
              <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                Offline-First Revision Vault
              </h3>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                Handouts, cited breakdowns, flashcards, 5-Q quizzes, inline AI chat logs, and study countdown checklists stay cached offline in IndexedDB.
              </p>
            </div>
            <p className="text-xs font-mono text-emerald-600 dark:text-emerald-400">
              Saved Offline · Auto Sync
            </p>
          </article>

          {/* 04. Spans 2 columns */}
          <article className="lg:col-span-2 kv-card-interactive rounded-3xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-[#111827] kv-surface p-6 sm:p-7 flex flex-col justify-between space-y-4">
            <div className="space-y-2.5">
              <span className="inline-flex items-center gap-1.5 text-xs font-mono text-[#2563EB] dark:text-blue-400">
                <Layers className="w-3.5 h-3.5 shrink-0" />
                <span>04. Complete Study Suite</span>
              </span>
              <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                Grounded Ask AI, Study Planner, Math Solver &amp; Gradebook
              </h3>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                Ask questions strictly grounded in your uploaded slides with exact page references, build a daily countdown revision schedule, solve equations step by step, and track your weighted course grades.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={onOpenAskAi}
                className="kv-pressable min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-full text-xs font-medium border border-slate-200 dark:border-slate-700 bg-[#F7F8FD] dark:bg-[#0B1120] text-slate-800 dark:text-slate-200 hover:border-[#2563EB]/50 cursor-pointer whitespace-nowrap"
              >
                <MessageSquareText className="w-3.5 h-3.5 text-[#2563EB] dark:text-blue-400 shrink-0" />
                <span>Open Ask AI</span>
              </button>
              <button
                type="button"
                onClick={onOpenPlanner}
                className="kv-pressable min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-full text-xs font-medium border border-slate-200 dark:border-slate-700 bg-[#F7F8FD] dark:bg-[#0B1120] text-slate-800 dark:text-slate-200 hover:border-emerald-500/50 cursor-pointer whitespace-nowrap"
              >
                <Calendar className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                <span>Open Study Plan</span>
              </button>
              <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 px-1">
                <Calculator className="w-3.5 h-3.5 shrink-0" />
                <span>Math Solver &amp; Gradebook inside Tools</span>
              </span>
            </div>
          </article>
        </div>
      </section>

      {/* 4. Student FAQs (Synced 1:1 with FAQPage Schema.org JSON-LD) */}
      <section
        aria-labelledby="faq-heading"
        className="max-w-5xl mx-auto px-4 sm:px-6 py-10 sm:py-12 border-t border-slate-200/80 dark:border-slate-800/80"
      >
        <div className="max-w-2xl space-y-2 mb-6">
          <p className="text-xs font-semibold text-[#2563EB] dark:text-blue-400">
            Common Questions
          </p>
          <h2
            id="faq-heading"
            className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100"
          >
            How KlasVault works on campus
          </h2>
        </div>

        <div className="divide-y divide-slate-200/80 dark:divide-slate-800 rounded-3xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-[#111827] kv-surface overflow-hidden">
          {LANDING_FAQS.map((faq, idx) => {
            const isOpen = openFaqIndex === idx;
            return (
              <div key={faq.question}>
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => setOpenFaqIndex((prev) => (prev === idx ? null : idx))}
                  className="w-full min-h-[56px] px-5 sm:px-6 py-4 flex items-center justify-between gap-4 text-left hover:bg-[#F7F8FD] dark:hover:bg-slate-800/40 transition-colors cursor-pointer"
                >
                  <span className="text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-100">
                    {faq.question}
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 text-slate-400 shrink-0 transition-transform duration-150 ${
                      isOpen ? 'rotate-180 text-[#2563EB] dark:text-blue-400' : ''
                    }`}
                  />
                </button>
                {isOpen && (
                  <div className="kv-tab-enter px-5 sm:px-6 pb-5 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                    {faq.answer}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* 5. Conversion Band & Quiet Footer */}
      <section className="max-w-5xl mx-auto px-4 sm:px-6 pb-10">
        <div className="rounded-3xl bg-gradient-to-br from-[#2563EB] to-[#1D4ED8] text-white p-7 sm:p-10 flex flex-col sm:flex-row sm:items-center justify-between gap-6 shadow-lg shadow-blue-600/15">
          <div className="space-y-2 max-w-xl">
            <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
              Ready for your next test or exam?
            </h2>
            <p className="text-sm text-blue-100 leading-relaxed">
              Bring in a lecture handout now to generate your exam breakdown, active-recall flashcards, and 5-question quiz in seconds.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={onStartHandout}
              className="kv-pressable min-h-[46px] inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-full text-sm font-semibold bg-white text-[#2563EB] hover:bg-blue-50 transition-colors cursor-pointer whitespace-nowrap"
            >
              <span>Upload Your First Handout</span>
              <ArrowRight className="w-4 h-4 shrink-0" />
            </button>
          </div>
        </div>
      </section>

      <footer className="border-t border-slate-200/80 dark:border-slate-800 py-7 px-4 sm:px-6">
        <div className="max-w-5xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-slate-800 dark:text-slate-200">KlasVault</span>
            <span aria-hidden="true">·</span>
            <span>Built by Bisola Balogun · McPherson University &amp; Beyond</span>
          </div>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={onStartHandout}
              className="min-h-[44px] px-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
            >
              Handouts
            </button>
            <button
              type="button"
              onClick={onOpenAskAi}
              className="min-h-[44px] px-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
            >
              Ask AI
            </button>
            <button
              type="button"
              onClick={onOpenPlanner}
              className="min-h-[44px] px-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
            >
              Study Plan
            </button>
            <button
              type="button"
              onClick={onOpenFeedbackContact}
              className="min-h-[44px] px-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
            >
              Contact Creator
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
