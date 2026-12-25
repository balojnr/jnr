import {
  getTodayDateKey,
  type QuizResponse,
  type StudyPackFlashcard,
  type StudyPackPlanTask,
} from '../types/vault';

export interface SampleHandoutAsset {
  courseCode: string;
  courseName: string;
  title: string;
  fileName: string;
  mimeType: string;
  slideCount?: number;
  topics: string[];
  examBreakdown: string;
  handoutText: string;
  flashcards: StudyPackFlashcard[];
  quiz: QuizResponse;
}

export const SAMPLE_FINANCE_HANDOUT: SampleHandoutAsset = {
  courseCode: 'FIN 301',
  courseName: 'Corporate Finance',
  title: 'Capital Budgeting: NPV, IRR & Payback Rules',
  fileName: 'FIN301_Capital_Budgeting_Handout.txt',
  mimeType: 'text/plain',
  slideCount: 4,
  topics: [
    'Net Present Value',
    'Internal Rate of Return',
    'Payback Period',
    'Profitability Index',
    'Incremental Cash Flows',
  ],
  handoutText: [
    '[Page 1] FIN 301: CORPORATE FINANCE — LECTURE 4: CAPITAL BUDGETING TECHNIQUES',
    '',
    '1. Incremental Cash Flows (The Foundation)',
    'Capital budgeting evaluates long-term investment projects based strictly on incremental after-tax cash flows—never accounting net income.',
    '- Include: Initial capital outlay (CF0), installation/shipping costs, change in net working capital (ΔNWC at t = 0, recovered in the terminal year), and opportunity costs of existing assets.',
    '- Exclude: Sunk costs (money already spent on feasibility studies or market research before the decision date) and interest/financing charges (already priced into WACC).',
    '',
    '[Page 2] 2. Net Present Value (NPV) & Worked Computation',
    'Definition lecturers grade on: Net Present Value (NPV) is the present value of all expected future after-tax cash inflows discounted at the firm’s cost of capital (r = WACC), minus the initial investment outlay (CF0).',
    'Formula: NPV = Σ [ CFt ÷ (1 + r)ᵗ ] − CF0   (for t = 1 to n)',
    'Decision Rule: Accept independent projects if NPV > 0. For mutually exclusive projects, ALWAYS choose the project with the higher positive NPV.',
    '',
    'Worked Example (Project Alpha):',
    'A firm evaluates a machine costing ₦100,000 today (t = 0) with a 10% WACC (r = 0.10).',
    'Expected net cash inflows: Year 1 = ₦45,000; Year 2 = ₦55,000; Year 3 = ₦40,000.',
    'Step 1: PV(Year 1) = 45,000 ÷ (1.10)¹ = ₦40,909.09',
    'Step 2: PV(Year 2) = 55,000 ÷ (1.10)² = 55,000 ÷ 1.21 = ₦45,454.55',
    'Step 3: PV(Year 3) = 40,000 ÷ (1.10)³ = 40,000 ÷ 1.331 = ₦30,052.59',
    'Step 4: Total PV of inflows = 40,909.09 + 45,454.55 + 30,052.59 = ₦116,416.23',
    'Step 5: NPV = 116,416.23 − 100,000 = +₦16,416.23 (Accept: adds ₦16,416.23 in shareholder wealth).',
    '',
    '[Page 3] 3. Internal Rate of Return (IRR) & Profitability Index (PI)',
    'Definition: IRR is the discount rate at which a project’s Net Present Value equals zero (NPV = 0).',
    'Decision Rule: Accept an independent project if IRR > Cost of Capital (WACC).',
    'Why NPV beats IRR on mutually exclusive projects:',
    '- Scale problem: IRR measures percentage return, not absolute Naira wealth created.',
    '- Reinvestment assumption: NPV assumes interim cash flows are reinvested at WACC (realistic), whereas IRR implicitly assumes reinvestment at the project’s own IRR (often unrealistic).',
    '- Multiple IRRs: Non-conventional cash flows (more than one sign change, such as mining decommissioning costs at end of life) produce multiple IRRs.',
    'Profitability Index (PI) = PV of Future Cash Flows ÷ Initial Outlay (CF0). Under capital rationing, rank divisible projects by PI, not IRR or Payback.',
    '',
    '[Page 4] 4. Payback Period vs. Discounted Payback',
    'Payback Period = Number of years required to recover initial cash outlay from undiscounted cash inflows.',
    'Worked Check (Project Alpha): Year 1 recovers ₦45,000 (₦55,000 left). Year 2 brings ₦55,000 -> Exact Payback = 2.00 years.',
    'Key Exam Weaknesses of Simple Payback: (1) Ignores the Time Value of Money; (2) Ignores all cash flows occurring after the cutoff/payback date; (3) Cutoff period is arbitrary.',
  ].join('\n'),
  examBreakdown: [
    '## Core Concepts',
    '',
    '- **Incremental Cash Flows Only [Page 1]:** Capital budgeting scores projects on after-tax incremental cash flows—including opportunity costs and changes in net working capital (ΔNWC)—never accounting profit.',
    '- **NPV Wealth Maximisation Rule [Page 2]:** NPV directly measures the exact Naira increase in shareholder wealth above the firm’s Weighted Average Cost of Capital (WACC). Always choose the higher NPV for mutually exclusive projects.',
    '- **Why NPV Overrides IRR [Page 3]:** When ranking mutually exclusive projects of different sizes or cash-flow timings, IRR can rank the smaller project higher even when the larger project adds more total Naira value (the **scale problem**). NPV also assumes realistic reinvestment at **WACC**, whereas IRR assumes reinvestment at the IRR itself.',
    '- **Capital Rationing & Profitability Index [Page 3]:** When budget is capped across divisible projects, rank by **Profitability Index (PI)** rather than raw NPV to maximise total NPV per Naira invested.',
    '- **Payback Limitations [Page 4]:** Simple payback measures liquidity speed only; it ignores both the **time value of money** and any cash flows arriving after the payback date.',
    '',
    '## Key Formulas & Definitions',
    '',
    '- **Net Present Value (Graded Definition) [Page 2]:** Present value of all expected future after-tax cash inflows discounted at WACC (`r`), minus the initial cash outlay (`CF₀`).',
    '  - Formula: `NPV = Σ [ CFₜ ÷ (1 + r)ᵗ ] − CF₀` (Accept if `NPV > 0`).',
    '- **Worked Step-by-Step Calculation (Project Alpha) [Page 2]:** Initial cost `CF₀ = ₦100,000`, `r = 10% (0.10)`, `CF₁ = ₦45,000`, `CF₂ = ₦55,000`, `CF₃ = ₦40,000`.',
    '  1. Discount Year 1: `45,000 ÷ 1.10¹ = ₦40,909.09`',
    '  2. Discount Year 2: `55,000 ÷ 1.10² = 55,000 ÷ 1.21 = ₦45,454.55`',
    '  3. Discount Year 3: `40,000 ÷ 1.10³ = 40,000 ÷ 1.331 = ₦30,052.59`',
    '  4. Sum Present Values: `40,909.09 + 45,454.55 + 30,052.59 = ₦116,416.23`',
    '  5. Subtract Outlay: `NPV = 116,416.23 − 100,000 = +₦16,416.23` (Accept).',
    '- **Internal Rate of Return (IRR) [Page 3]:** The discount rate `r*` where `NPV = 0` (i.e., PV of inflows equals `CF₀`). Accept independent projects when `IRR > WACC`.',
    '- **Profitability Index (PI) [Page 3]:** `PI = PV of Future Cash Flows ÷ CF₀`. For Project Alpha: `116,416.23 ÷ 100,000 = 1.164`. Accept when `PI > 1.0`.',
    '',
    '## Common Exam Traps',
    '',
    '- **Trap 1 — Including Sunk Costs or Interest Expense [Page 1]:** Lecturers love adding a ₦2,500,000 "feasibility study already paid last year" or annual loan interest to project costs. **Both must be excluded:** sunk costs are irrecoverable, and financing costs are already inside WACC.',
    '- **Trap 2 — Forgetting to Subtract `CF₀` or Using `(1 + r)` Twice [Page 2]:** Students often compute Total PV (`₦116,416.23`) and circle it as NPV, forgetting `− CF₀` (`₦100,000`). Also verify `t = 0` flows are NOT discounted.',
    '- **Trap 3 — Working Capital Sign Mistake [Page 1]:** An initial increase in Net Working Capital (`ΔNWC`) is a **cash outflow at `t = 0`**, and it must be **added back as an inflow** in the terminal year—not expensed repeatedly.',
    '- **Trap 4 — Mutually Exclusive IRR Illusion [Page 3]:** Choosing Project X (IRR 28%, NPV ₦4m) over Project Y (IRR 21%, NPV ₦11m) loses ₦7m of firm value. **Always break mutually exclusive ties with NPV.**',
  ].join('\n'),
  flashcards: [
    {
      front: 'State the exact Net Present Value (NPV) formula and acceptance rule.',
      back: 'NPV = Σ [ CFₜ ÷ (1 + r)ᵗ ] − CF₀ (for t = 1 to n), where r is WACC and CF₀ is initial outlay. Accept an independent project when NPV > 0; among mutually exclusive projects, choose the highest positive NPV [Page 2].',
    },
    {
      front: 'Why must a ₦3M feasibility study paid 6 months ago be excluded from project cash flows?',
      back: 'It is a sunk cost—an irrecoverable past expenditure that remains unchanged whether the project is accepted or rejected. Only future incremental cash flows affect NPV [Page 1].',
    },
    {
      front: 'Why are loan interest payments excluded when discounting project cash flows at WACC?',
      back: 'The cost of debt financing is already embedded inside the Weighted Average Cost of Capital (WACC). Deducting interest from cash flows too would double-count the financing cost [Page 1].',
    },
    {
      front: 'How is an initial Net Working Capital (ΔNWC) investment treated across a project’s life?',
      back: 'It is recorded as a cash outflow at t = 0 and recovered as a cash inflow in the final (terminal) year of the project [Page 1].',
    },
    {
      front: 'Define Internal Rate of Return (IRR) and give two situations where IRR fails.',
      back: 'IRR is the discount rate that makes NPV = 0. It fails when (1) comparing mutually exclusive projects of different scales/timings (scale problem), and (2) cash flows change sign more than once, creating multiple IRRs [Page 3].',
    },
    {
      front: 'Which reinvestment rate does NPV assume vs. what IRR implicitly assumes?',
      back: 'NPV assumes interim cash inflows are reinvested at the firm’s WACC (realistic market opportunity cost), whereas IRR implicitly assumes reinvestment at the project’s own IRR [Page 3].',
    },
    {
      front: 'What is the Profitability Index (PI) formula and when should it override raw NPV?',
      back: 'PI = PV of Future Cash Flows ÷ CF₀ (Accept if PI > 1.0). Under capital rationing with divisible projects, rank by PI to maximize total NPV earned per Naira of budget [Page 3].',
    },
    {
      front: 'Name the three classic exam weaknesses of the Simple Payback Period.',
      back: '(1) Ignores the Time Value of Money; (2) ignores all cash flows after the payback date; (3) relies on an arbitrary cutoff period [Page 4].',
    },
  ],
  quiz: {
    questions: [
      {
        id: 'fin301_q1',
        question:
          'Before voting on a factory expansion, Management paid ₦4,000,000 last quarter for an environmental impact audit. In computing Year 0 incremental cash outflow (CF₀), how should the ₦4,000,000 audit fee and a ₦6,000,000 warehouse owned by the firm (which could otherwise be rented out for ₦900,000/yr) be treated?',
        options: [
          'Exclude the ₦4M audit fee as a sunk cost, but include the ₦900,000/yr foregone rent as an opportunity cost.',
          'Include both the ₦4M audit fee and the ₦6M warehouse purchase price inside CF₀.',
          'Exclude both the ₦4M audit fee and the ₦900,000/yr foregone rent because neither involves a new cash cheque.',
          'Amortize the ₦4M audit fee over the project life to reduce annual tax liability.',
        ],
        correctIndex: 0,
        sourceRef: 'Page 1',
        explanation:
          'Option A is correct because past audit fees are irrecoverable sunk costs (excluded), whereas foregone rental income on an existing asset is a real incremental opportunity cost (included). Option B wrongly capitalizes both a sunk cost and an asset’s historical cost; Option C wrongly omits opportunity cost; Option D turns an already-incurred sunk cost into a future incremental flow.',
      },
      {
        id: 'fin301_q2',
        question:
          'A project requires CF₀ = ₦50,000 today and yields ₦33,000 at Year 1 and ₦36,300 at Year 2. If the firm’s WACC is 10%, what is the project’s NPV and Profitability Index (PI)?',
        options: [
          'NPV = +₦10,000; PI = 1.20',
          'NPV = +₦60,000; PI = 1.20',
          'NPV = +₦19,300; PI = 1.39',
          'NPV = −₦10,000; PI = 0.80',
        ],
        correctIndex: 0,
        sourceRef: 'Page 2 & Page 3',
        explanation:
          'Option A is correct: PV(Y1) = 33,000 ÷ 1.10 = ₦30,000, and PV(Y2) = 36,300 ÷ 1.10² (1.21) = ₦30,000, giving Total PV = ₦60,000; subtracting CF₀ = ₦50,000 yields NPV = +₦10,000 and PI = 60,000 ÷ 50,000 = 1.20. Option B forgets to subtract CF₀; Option C fails to discount cash flows at 10%; Option D reverses the subtraction (CF₀ − PV).',
      },
      {
        id: 'fin301_q3',
        question:
          'Mutually exclusive Project M requires ₦10M and has IRR = 26% and NPV = +₦2.1M. Project L requires ₦40M and has IRR = 19% and NPV = +₦5.4M. At a 12% WACC with no capital rationing, which project should the firm accept and why?',
        options: [
          'Accept Project L, because NPV measures total Naira shareholder wealth added and avoids the IRR scale bias.',
          'Accept Project M, because its 26% IRR gives a higher percentage safety margin above the 12% WACC.',
          'Accept both projects, since both have IRR > 12% and positive NPV.',
          'Accept Project M, because NPV implicitly assumes reinvestment at 26% while IRR assumes reinvestment at WACC.',
        ],
        correctIndex: 0,
        sourceRef: 'Page 3',
        explanation:
          'Option A is correct because for mutually exclusive projects without capital rationing, wealth maximization requires picking the higher positive NPV (+₦5.4M beats +₦2.1M), avoiding IRR’s scale problem. Option B falls for the scale trap; Option C forgets the projects are mutually exclusive; Option D flips the reinvestment assumptions of NPV and IRR backwards.',
      },
      {
        id: 'fin301_q4',
        question:
          'A mining project has an initial cost at Year 0, strong positive net inflows in Years 1–4, and a heavy environmental land-reclamation cash outflow in Year 5. What capital budgeting problem arises if you rely on IRR?',
        options: [
          'Multiple sign changes in the cash flow stream can produce more than one mathematical IRR.',
          'IRR will always equal zero whenever Year 5 cash flow is negative.',
          'The WACC automatically doubles in Year 5.',
          'Profitability Index becomes identical to Simple Payback.',
        ],
        correctIndex: 0,
        sourceRef: 'Page 3',
        explanation:
          'Option A is correct: non-conventional cash flows (−, +, +, +, +, −) exhibit two sign changes, yielding up to two distinct discount rates where NPV = 0, making the standard IRR rule ambiguous. Option B is false because negative terminal flows do not force IRR to 0%; Option C invents a rule about WACC; Option D confuses a discounted ratio with an undiscounted time metric.',
      },
      {
        id: 'fin301_q5',
        question:
          'At a 10% WACC, two mutually exclusive projects cost ₦100,000 each. Project S returns ₦66,000 (Y1), ₦36,300 (Y2), and ₦0 (Y3). Project T returns ₦22,000 (Y1), ₦36,300 (Y2), and ₦93,170 (Y3). Under a strict 2.0-year simple payback cutoff vs. the NPV rule, what happens if management chooses Project S?',
        options: [
          'Simple payback picks Project S (1.94 yrs vs. 2.45 yrs), destroying firm value because Project S has NPV = −₦10,000 while Project T yields NPV = +₦20,000.',
          'Simple payback rejects Project S because its Year 1 cash flow alone does not recover ₦100,000.',
          'Both simple payback and NPV rank Project S above Project T because Project S collects ₦66,000 faster in Year 1.',
          'NPV selects Project S once financing interest is deducted from Project T’s Year 3 cash inflow.',
        ],
        correctIndex: 0,
        sourceRef: 'Page 2 & Page 4',
        explanation:
          'Option A is correct: Project S recovers ₦100,000 in 1.94 yrs undiscounted, yet its discounted PV is 66,000÷1.10 + 36,300÷1.21 = ₦60,000 + ₦30,000 = ₦90,000 (NPV = −₦10,000); Project T recovers in 2.45 yrs undiscounted, yet its PV is 20,000 + 30,000 + 70,000 = ₦120,000 (NPV = +₦20,000). Option B wrongly assumes payback must occur in Year 1; Option C forgets that simple payback ignores both time-value discounting and Year 3’s ₦93,170 inflow; Option D double-counts debt interest that is already inside the 10% WACC.',
      },
    ],
  },
};

export function buildSampleStudyPlanTasks(todayDate = getTodayDateKey()): StudyPackPlanTask[] {
  const baseDate = new Date(`${todayDate}T00:00:00`);
  const formatOffset = (days: number) => {
    const copy = new Date(baseDate.getTime());
    copy.setDate(copy.getDate() + days);
    return getTodayDateKey(copy);
  };

  return [
    {
      title: 'Master FIN 301 Exam Breakdown & Sunk Cost Traps',
      notes: 'Read Core Concepts & Formulas [Pages 1–3] and rework Project Alpha NPV step by step.',
      scheduledDate: todayDate,
      timeSlot: 'morning',
      durationMinutes: 35,
      priority: 'high',
      completed: false,
    },
    {
      title: 'Drill 8 FIN 301 Active-Recall Flashcards',
      notes: 'Self-test NPV vs IRR conflicts, PI ranking, and ΔNWC terminal recovery without notes.',
      scheduledDate: formatOffset(1),
      timeSlot: 'afternoon',
      durationMinutes: 25,
      priority: 'high',
      completed: false,
    },
    {
      title: 'Timed 5-Q Capital Budgeting Survival Quiz (Score 4/5+)',
      notes: 'Switch on Timed Mode (10:00) and verify every distractor trap explanation.',
      scheduledDate: formatOffset(2),
      timeSlot: 'evening',
      durationMinutes: 20,
      priority: 'medium',
      completed: false,
    },
  ];
}
