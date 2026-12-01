import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Calculator,
  Check,
  Copy,
  Delete,
  Image as ImageIcon,
  Loader2,
  MessageSquareText,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { compressImageFile } from '../lib/fileProcessor';
import { solveMathViaApi } from '../lib/vaultService';
import type { MathSolverResponse } from '../types/vault';

interface CalculatorDrawerProps {
  open: boolean;
  onClose: () => void;
  onAskTutor?: (questionText: string) => void;
}

interface CalcHistoryEntry {
  id: string;
  expression: string;
  result: string;
}

// Safe recursive-descent math parser (no eval or dynamic Function)
function evaluateMathExpression(rawInput: string, ansValue: number, useDegrees: boolean): number {
  const normalized = rawInput
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/−/g, '-')
    .replace(/π/g, 'pi')
    .replace(/√\(/g, 'sqrt(')
    .replace(/√(\d+(\.\d+)?)/g, 'sqrt($1)')
    .replace(/\bANS\b/gi, `(${ansValue})`)
    .trim();

  if (!normalized) {
    throw new Error('Enter an expression to calculate.');
  }

  type Token =
    | { type: 'num'; value: number }
    | { type: 'id'; value: string }
    | { type: 'op'; value: string }
    | { type: 'lparen' }
    | { type: 'rparen' };

  const tokens: Token[] = [];
  let i = 0;

  while (i < normalized.length) {
    const ch = normalized[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/\d|\./.test(ch)) {
      let numStr = '';
      let dotCount = 0;
      while (i < normalized.length && /[\d.]/.test(normalized[i])) {
        if (normalized[i] === '.') dotCount++;
        if (dotCount > 1) throw new Error('Invalid decimal number.');
        numStr += normalized[i];
        i++;
      }
      const num = Number(numStr);
      if (!Number.isFinite(num)) throw new Error('Invalid number.');
      tokens.push({ type: 'num', value: num });
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) {
      let id = '';
      while (i < normalized.length && /[a-zA-Z]/.test(normalized[i])) {
        id += normalized[i].toLowerCase();
        i++;
      }
      tokens.push({ type: 'id', value: id });
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i++;
      continue;
    }
    if ('+-*/^%'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    throw new Error(`Unsupported character "${ch}".`);
  }

  // Insert implicit multiplication tokens for natural student math like 2(3+4), 2pi, 3sin(30), (2)(3), 2ANS
  const expandedTokens: Token[] = [];
  const startsValue = (tok: Token) => tok.type === 'num' || tok.type === 'id' || tok.type === 'lparen';
  const endsValue = (tok: Token) =>
    tok.type === 'num' ||
    tok.type === 'rparen' ||
    (tok.type === 'id' && (tok.value === 'pi' || tok.value === 'e')) ||
    (tok.type === 'op' && tok.value === '%');

  for (let tIdx = 0; tIdx < tokens.length; tIdx++) {
    const curr = tokens[tIdx];
    const prev = expandedTokens[expandedTokens.length - 1];
    if (prev && endsValue(prev) && startsValue(curr)) {
      expandedTokens.push({ type: 'op', value: '*' });
    }
    expandedTokens.push(curr);
  }

  let pos = 0;
  const peek = () => expandedTokens[pos];
  const consume = () => expandedTokens[pos++];

  const toRad = (v: number) => (useDegrees ? (v * Math.PI) / 180 : v);

  function parseExpression(): number {
    let left = parseTerm();
    while (peek()?.type === 'op' && (peek() as { type: 'op'; value: string }).value.match(/^[+-]$/)) {
      const op = (consume() as { type: 'op'; value: string }).value;
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  function parseTerm(): number {
    let left = parsePower();
    while (
      peek()?.type === 'op' &&
      ((peek() as { type: 'op'; value: string }).value === '*' ||
        (peek() as { type: 'op'; value: string }).value === '/')
    ) {
      const op = (consume() as { type: 'op'; value: string }).value;
      const right = parsePower();
      if (op === '*') left *= right;
      else {
        if (right === 0) throw new Error('Cannot divide by zero.');
        left /= right;
      }
    }
    return left;
  }

  function parsePower(): number {
    let base = parseUnary();
    if (peek()?.type === 'op' && (peek() as { type: 'op'; value: string }).value === '^') {
      consume();
      const exp = parsePower();
      base = Math.pow(base, exp);
    }
    return base;
  }

  function parseUnary(): number {
    if (peek()?.type === 'op') {
      const op = (peek() as { type: 'op'; value: string }).value;
      if (op === '+' || op === '-') {
        consume();
        const val = parseUnary();
        return op === '-' ? -val : val;
      }
    }
    return parsePostfix();
  }

  function parsePostfix(): number {
    let val = parsePrimary();
    while (peek()?.type === 'op' && (peek() as { type: 'op'; value: string }).value === '%') {
      consume();
      val /= 100;
    }
    return val;
  }

  function parsePrimary(): number {
    const t = peek();
    if (!t) throw new Error('Unexpected end of expression.');

    if (t.type === 'num') {
      consume();
      return t.value;
    }

    if (t.type === 'id') {
      consume();
      if (t.value === 'pi') return Math.PI;
      if (t.value === 'e') return Math.E;

      if (peek()?.type !== 'lparen') {
        throw new Error(`Unknown symbol "${t.value}".`);
      }
      consume(); // (
      const arg = parseExpression();
      if (peek()?.type !== 'rparen') {
        throw new Error('Missing closing parenthesis.');
      }
      consume(); // )

      switch (t.value) {
        case 'sqrt':
          if (arg < 0) throw new Error('Square root of negative number.');
          return Math.sqrt(arg);
        case 'sin':
          return Math.sin(toRad(arg));
        case 'cos':
          return Math.cos(toRad(arg));
        case 'tan':
          return Math.tan(toRad(arg));
        case 'log':
          if (arg <= 0) throw new Error('log() requires a positive number.');
          return Math.log10(arg);
        case 'ln':
          if (arg <= 0) throw new Error('ln() requires a positive number.');
          return Math.log(arg);
        case 'abs':
          return Math.abs(arg);
        default:
          throw new Error(`Unsupported function "${t.value}".`);
      }
    }

    if (t.type === 'lparen') {
      consume();
      const val = parseExpression();
      if (peek()?.type !== 'rparen') {
        throw new Error('Missing closing parenthesis.');
      }
      consume();
      return val;
    }

    throw new Error('Invalid expression syntax.');
  }

  const finalVal = parseExpression();
  if (pos < expandedTokens.length) {
    throw new Error('Unexpected trailing input.');
  }
  if (!Number.isFinite(finalVal)) {
    throw new Error('Result is out of numeric range.');
  }
  return Math.round(finalVal * 1e10) / 1e10;
}

const FORMULA_PRESETS = [
  { label: 'Present Value', expr: '1000 / (1 + 0.08)^3' },
  { label: 'Compound Growth', expr: '5000 * (1 + 0.06)^5' },
  { label: 'Quadratic Root', expr: '(-(-5) + sqrt((-5)^2 - 4*1*6)) / (2*1)' },
  { label: '% Change', expr: '((125 - 100) / 100) * 100' },
];

export function CalculatorDrawer({ open, onClose, onAskTutor }: CalculatorDrawerProps) {
  const [tab, setTab] = useState<'calc' | 'solver'>('calc');

  // Scientific calculator state
  const [expression, setExpression] = useState('');
  const [displayResult, setDisplayResult] = useState<string>('0');
  const [calcError, setCalcError] = useState<string | null>(null);
  const [ansValue, setAnsValue] = useState<number>(0);
  const [useDegrees, setUseDegrees] = useState<boolean>(true);
  const [history, setHistory] = useState<CalcHistoryEntry[]>([]);

  // AI Math Solver state
  const [problemInput, setProblemInput] = useState('');
  const [imagePreview, setImagePreview] = useState<{
    dataUrl: string;
    base64: string;
    mimeType: string;
    name: string;
  } | null>(null);
  const [solving, setSolving] = useState(false);
  const [solveStatus, setSolveStatus] = useState('Solving step-by-step...');
  const [solveError, setSolveError] = useState<string | null>(null);
  const [solution, setSolution] = useState<MathSolverResponse | null>(null);
  const [copiedAnswer, setCopiedAnswer] = useState(false);

  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const solveAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        solveAbortRef.current?.abort();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const handleEvaluate = useCallback(() => {
    const target = expression.trim();
    if (!target) return;
    setCalcError(null);
    try {
      const value = evaluateMathExpression(target, ansValue, useDegrees);
      const formatted = String(value);
      setDisplayResult(formatted);
      setAnsValue(value);
      setHistory((prev) => [
        { id: `h_${Date.now()}`, expression: target, result: formatted },
        ...prev.slice(0, 14),
      ]);
    } catch (err) {
      setCalcError(err instanceof Error ? err.message : 'Invalid expression.');
    }
  }, [expression, ansValue, useDegrees]);

  const appendToken = (tok: string) => {
    setCalcError(null);
    setExpression((prev) => prev + tok);
  };

  const handleImagePick = async (file: File) => {
    setSolveError(null);
    try {
      const compressed = await compressImageFile(file);
      setImagePreview({
        dataUrl: compressed.dataUrl,
        base64: compressed.base64Data,
        mimeType: compressed.mimeType,
        name: compressed.file.name,
      });
    } catch (err) {
      setSolveError(err instanceof Error ? err.message : 'Unable to process the selected image.');
    }
  };

  const handleSolveMath = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if ((!problemInput.trim() && !imagePreview) || solving) return;

    const controller = new AbortController();
    solveAbortRef.current = controller;

    setSolving(true);
    setSolveError(null);
    setSolveStatus('Solving step-by-step...');
    const slowTimer = window.setTimeout(() => {
      setSolveStatus('Verifying final steps...');
    }, 2200);

    try {
      const result = await solveMathViaApi(
        {
          expressionText: problemInput.trim() || undefined,
          imageBase64: imagePreview?.base64,
          mimeType: imagePreview?.mimeType,
        },
        controller.signal
      );
      setSolution(result);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setSolveError(err instanceof Error ? err.message : 'Unable to solve problem.');
      }
    } finally {
      window.clearTimeout(slowTimer);
      solveAbortRef.current = null;
      setSolving(false);
    }
  };

  const handleCopyFinalAnswer = async () => {
    if (!solution?.finalAnswer) return;
    try {
      await navigator.clipboard.writeText(solution.finalAnswer);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = solution.finalAnswer;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      textarea.remove();
    }
    setCopiedAnswer(true);
    window.setTimeout(() => setCopiedAnswer(false), 1800);
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/50 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Calculator and Math Solver"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md h-full bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-blue-600/10 border border-blue-600/20 flex items-center justify-center">
              <Calculator className="w-4 h-4 text-blue-600 dark:text-blue-400" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Calculator &amp; Math Solver
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Quick calculations or step-by-step problem solving
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close calculator"
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Switch */}
        <div className="px-5 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 shrink-0">
          <div className="grid grid-cols-2 p-1 rounded-lg bg-slate-200/70 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => setTab('calc')}
              className={`inline-flex items-center justify-center gap-1.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                tab === 'calc'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Calculator className="w-3.5 h-3.5" />
              <span>Scientific Calc</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('solver')}
              className={`inline-flex items-center justify-center gap-1.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                tab === 'solver'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              <span>AI Step-by-Step</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
          {tab === 'calc' ? (
            <>
              {/* Display Screen */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 space-y-2">
                <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  <button
                    type="button"
                    onClick={() => setUseDegrees((d) => !d)}
                    className="px-2 py-0.5 rounded bg-slate-200/70 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-semibold cursor-pointer"
                  >
                    {useDegrees ? 'DEG' : 'RAD'}
                  </button>
                  <span>ANS = {ansValue}</span>
                </div>

                <input
                  type="text"
                  value={expression}
                  onChange={(e) => {
                    setCalcError(null);
                    setExpression(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleEvaluate();
                    }
                  }}
                  placeholder="Type e.g. 1000 / (1 + 0.08)^3"
                  aria-label="Calculator expression"
                  className="w-full bg-transparent text-right font-mono text-sm text-slate-700 dark:text-slate-300 focus:outline-none"
                />

                <div className="text-right font-mono tabular-nums text-2xl font-bold text-slate-900 dark:text-slate-100 truncate">
                  {displayResult}
                </div>

                {calcError && (
                  <p className="text-xs text-red-600 dark:text-red-400 text-right">{calcError}</p>
                )}
              </div>

              {/* Formula Presets */}
              <div className="space-y-1.5">
                <span className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Quick Student Formulas
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {FORMULA_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        setCalcError(null);
                        setExpression(preset.expr);
                      }}
                      className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-blue-50 dark:hover:bg-blue-950/60 hover:text-blue-600 dark:hover:text-blue-400 transition-colors cursor-pointer"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Scientific Keypad */}
              <div className="grid grid-cols-5 gap-2 font-mono text-sm">
                {[
                  { label: 'sin', insert: 'sin(' },
                  { label: 'cos', insert: 'cos(' },
                  { label: 'tan', insert: 'tan(' },
                  { label: 'log', insert: 'log(' },
                  { label: 'ln', insert: 'ln(' },
                  { label: '√', insert: 'sqrt(' },
                  { label: '^', insert: '^' },
                  { label: '(', insert: '(' },
                  { label: ')', insert: ')' },
                  { label: 'π', insert: 'pi' },
                  { label: '7', insert: '7' },
                  { label: '8', insert: '8' },
                  { label: '9', insert: '9' },
                  { label: '÷', insert: '/' },
                  { label: 'DEL', action: 'del' },
                  { label: '4', insert: '4' },
                  { label: '5', insert: '5' },
                  { label: '6', insert: '6' },
                  { label: '×', insert: '*' },
                  { label: 'C', action: 'clear' },
                  { label: '1', insert: '1' },
                  { label: '2', insert: '2' },
                  { label: '3', insert: '3' },
                  { label: '−', insert: '-' },
                  { label: 'ANS', insert: 'ANS' },
                  { label: '0', insert: '0' },
                  { label: '.', insert: '.' },
                  { label: '%', insert: '%' },
                  { label: '+', insert: '+' },
                  { label: '=', action: 'eq' },
                ].map((btn) => {
                  const isEq = btn.action === 'eq';
                  const isClear = btn.action === 'clear' || btn.action === 'del';
                  return (
                    <button
                      key={btn.label}
                      type="button"
                      onClick={() => {
                        if (btn.action === 'eq') handleEvaluate();
                        else if (btn.action === 'clear') {
                          setExpression('');
                          setDisplayResult('0');
                          setCalcError(null);
                        } else if (btn.action === 'del') {
                          setExpression((p) => p.slice(0, -1));
                        } else if (btn.insert) {
                          appendToken(btn.insert);
                        }
                      }}
                      className={`h-11 rounded-lg font-medium flex items-center justify-center transition-colors cursor-pointer ${
                        isEq
                          ? 'bg-blue-600 text-white hover:bg-blue-700 font-semibold'
                          : isClear
                            ? 'bg-red-500/10 text-red-600 dark:text-red-400 hover:bg-red-500/20'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 hover:bg-slate-200 dark:hover:bg-slate-700'
                      }`}
                    >
                      {btn.action === 'del' ? <Delete className="w-4 h-4" /> : btn.label}
                    </button>
                  );
                })}
              </div>

              {/* Calculation Tape / History */}
              {history.length > 0 && (
                <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Recent Calculations
                    </span>
                    <button
                      type="button"
                      onClick={() => setHistory([])}
                      className="text-[11px] text-slate-400 hover:text-red-500 cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                  <div className="space-y-1.5 max-h-40 overflow-y-auto">
                    {history.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setExpression((prev) => prev + item.result)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 hover:border-blue-500/50 flex items-center justify-between gap-2 text-left cursor-pointer"
                      >
                        <span className="text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
                          {item.expression}
                        </span>
                        <span className="text-xs font-mono font-bold text-slate-900 dark:text-slate-100 shrink-0">
                          = {item.result}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          ) : (
            <form onSubmit={(e) => void handleSolveMath(e)} className="space-y-4">
              <div className="space-y-2">
                <label
                  htmlFor="math-solver-input"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Type a math, finance, or stats problem (or attach a photo)
                </label>
                <textarea
                  id="math-solver-input"
                  rows={3}
                  value={problemInput}
                  onChange={(e) => setProblemInput(e.target.value)}
                  placeholder="e.g., Solve 3x^2 - 12x + 9 = 0, or Find NPV of -$5,000 today and +$2,400/yr for 3 years at 8%"
                  className="w-full px-3 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600 resize-none"
                />
              </div>

              <div className="flex items-center justify-between gap-2">
                <input
                  ref={imageInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleImagePick(f);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  disabled={solving}
                  onClick={() => imageInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  <span>{imagePreview ? 'Change Photo' : 'Photo of Problem'}</span>
                </button>

                <div className="flex items-center gap-2">
                  {solving && (
                    <button
                      type="button"
                      onClick={() => solveAbortRef.current?.abort()}
                      className="px-3 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      Cancel
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={solving || (!problemInput.trim() && !imagePreview)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40 cursor-pointer"
                  >
                    {solving ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>{solveStatus}</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>Solve Step-by-Step</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {imagePreview && (
                <div className="relative rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden bg-slate-50 dark:bg-slate-950 p-2 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <img
                      src={imagePreview.dataUrl}
                      alt="Uploaded problem"
                      className="w-12 h-12 rounded object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                    />
                    <span className="text-xs text-slate-600 dark:text-slate-300 truncate">
                      {imagePreview.name}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setImagePreview(null)}
                    aria-label="Remove problem image"
                    className="p-1 text-slate-400 hover:text-red-500 cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {solveError && (
                <div
                  role="alert"
                  className="px-3.5 py-2.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300"
                >
                  {solveError}
                </div>
              )}

              {solution && (
                <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">
                        Final Answer · {solution.conceptUsed}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopyFinalAnswer()}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 hover:underline cursor-pointer"
                      >
                        {copiedAnswer ? (
                          <>
                            <Check className="w-3 h-3" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                    </div>
                    <p className="text-lg font-bold font-mono text-slate-900 dark:text-slate-100">
                      {solution.finalAnswer}
                    </p>
                    <p className="text-xs text-slate-600 dark:text-slate-300">
                      {solution.problemSummary}
                    </p>
                  </div>

                  <div className="space-y-2">
                    {solution.steps.map((step) => (
                      <div
                        key={step.stepNumber}
                        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3.5 space-y-1"
                      >
                        <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          Step {step.stepNumber}: {step.title}
                        </p>
                        <p className="text-xs font-mono text-blue-600 dark:text-blue-400 break-words">
                          {step.expression}
                        </p>
                        <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                          {step.explanation}
                        </p>
                      </div>
                    ))}
                  </div>

                  {solution.verifyTip && (
                    <p className="text-xs text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800/70 rounded-lg px-3 py-2">
                      Check: {solution.verifyTip}
                    </p>
                  )}

                  {onAskTutor && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onAskTutor(
                          `Can you help me understand this math problem further?\n\nProblem: ${solution.problemSummary}\nFinal Answer: ${solution.finalAnswer}`
                        );
                      }}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <MessageSquareText className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                      <span>Ask AI Tutor About This Solution</span>
                    </button>
                  )}
                </div>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
