import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);

interface ExtractRequestBody {
  fileName?: string;
  mimeType?: string;
  title?: string;
  contentText?: string;
  base64Data?: string;
}

interface ChatAttachmentInput {
  id: string;
  title: string;
  courseCode?: string;
  fileName: string;
  mimeType: string;
  contentText?: string;
  base64Data?: string;
}

interface ChatMessageInput {
  role: 'user' | 'assistant';
  text: string;
}

interface ChatRequestBody {
  messages?: ChatMessageInput[];
  attachments?: ChatAttachmentInput[];
  examCramMode?: boolean;
}

interface PracticeNoteRequestBody {
  title?: string;
  courseCode?: string;
  fileName?: string;
  mimeType?: string;
  contentText?: string;
  base64Data?: string;
  focusFormula?: string;
  previousPrompt?: string;
}

function getGenAIClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in server environment.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

const MODEL_FALLBACK_CHAIN = [
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
] as const;

const BACKOFF_DELAYS_MS = [1500, 3000] as const;

function isModelNotFoundError(error: unknown): boolean {
  const raw = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return raw.includes('404') || raw.includes('not_found');
}

function isRetryableQuotaOrDemandError(error: unknown): boolean {
  const raw = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return (
    raw.includes('503') ||
    raw.includes('unavailable') ||
    raw.includes('high demand') ||
    raw.includes('429') ||
    raw.includes('resource_exhausted') ||
    raw.includes('502') ||
    raw.includes('504') ||
    raw.includes('econnreset') ||
    raw.includes('fetch failed')
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runWithGeminiRetryAndFallback<T>(
  operation: (model: string) => Promise<T>,
  onRetryStatus?: (status: string) => void
): Promise<T> {
  let retryIndex = 0;
  let lastError: unknown;

  for (let i = 0; i < MODEL_FALLBACK_CHAIN.length; i++) {
    const model = MODEL_FALLBACK_CHAIN[i];
    let attemptsOnModel = 0;

    while (attemptsOnModel <= BACKOFF_DELAYS_MS.length) {
      try {
        return await operation(model);
      } catch (err) {
        lastError = err;

        if (isModelNotFoundError(err)) {
          // Unsupported model name: advance silently to next model in chain without backoff delay
          break;
        }

        if (!isRetryableQuotaOrDemandError(err)) {
          throw err;
        }

        // On 503 or 429: notify UI, apply exponential backoff (1.5s then 3s), and fall back if needed
        if (retryIndex < BACKOFF_DELAYS_MS.length) {
          const waitMs = BACKOFF_DELAYS_MS[retryIndex];
          retryIndex++;
          attemptsOnModel++;
          onRetryStatus?.('Connecting to AI tutor...');
          await sleep(waitMs);
          // After first 503/429 wait on primary model, advance to fallback model
          if (i < MODEL_FALLBACK_CHAIN.length - 1) {
            break;
          }
        } else {
          // Already completed 1.5s and 3s retries; advance to next fallback model once
          break;
        }
      }
    }
  }

  throw lastError;
}

function formatGeminiError(error: unknown): { status: number; message: string } {
  const raw = error instanceof Error ? error.message : String(error);
  const lower = raw.toLowerCase();

  if (lower.includes('api_key_invalid') || lower.includes('400')) {
    return {
      status: 400,
      message: 'Invalid Gemini API key or unsupported file payload. Check Settings > Secrets.',
    };
  }
  if (lower.includes('permission_denied') || lower.includes('403')) {
    return {
      status: 403,
      message: 'Gemini API permission denied. Please verify your API key in Settings > Secrets.',
    };
  }
  if (lower.includes('resource_exhausted') || lower.includes('429')) {
    return {
      status: 429,
      message: 'Gemini API rate limit reached. Please try again in a few seconds.',
    };
  }
  if (lower.includes('503') || lower.includes('unavailable') || lower.includes('high demand')) {
    return {
      status: 503,
      message: 'Gemini is temporarily experiencing high demand. Please retry in a moment.',
    };
  }
  if (lower.includes('not_found') || lower.includes('404')) {
    return {
      status: 404,
      message: 'Requested Gemini model was not found.',
    };
  }
  return {
    status: 500,
    message: raw || 'Unexpected server error while communicating with Gemini.',
  };
}

/**
 * Pure Node.js DOCX XML text extractor using built-in zlib (no third-party parsers).
 */
function extractDocxTextFromBase64(base64Data: string): string {
  try {
    const buf = Buffer.from(base64Data, 'base64');
    let offset = 0;
    while (offset + 30 <= buf.length) {
      if (
        buf[offset] !== 0x50 ||
        buf[offset + 1] !== 0x4b ||
        buf[offset + 2] !== 0x03 ||
        buf[offset + 3] !== 0x04
      ) {
        break;
      }
      const compression = buf.readUInt16LE(offset + 8);
      const compressedSize = buf.readUInt32LE(offset + 18);
      const fileNameLength = buf.readUInt16LE(offset + 26);
      const extraLength = buf.readUInt16LE(offset + 28);
      const nameStart = offset + 30;
      const nameEnd = nameStart + fileNameLength;
      const entryName = buf.toString('utf8', nameStart, nameEnd);
      const dataStart = nameEnd + extraLength;
      const dataEnd = dataStart + compressedSize;

      if (entryName === 'word/document.xml' && compressedSize > 0 && dataEnd <= buf.length) {
        const compressedSlice = buf.subarray(dataStart, dataEnd);
        const xmlBuf =
          compression === 0 ? compressedSlice : zlib.inflateRawSync(compressedSlice);
        const xml = xmlBuf.toString('utf8');
        return xml
          .replace(/<\/w:p>/g, '\n')
          .replace(/<w:tab\/>/g, '\t')
          .replace(/<[^>]+>/g, '')
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&apos;/g, "'")
          .replace(/\n{3,}/g, '\n\n')
          .trim();
      }

      if (compressedSize === 0 && (buf.readUInt16LE(offset + 6) & 0x08) !== 0) {
        break;
      }
      offset = dataEnd;
    }
  } catch {
    // Ignore malformed zip structures
  }
  return '';
}

function buildAttachmentParts(
  attachments: ChatAttachmentInput[]
): Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> {
  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
  const perNoteCharLimit = Math.max(
    8000,
    Math.min(45000, Math.floor(140000 / Math.max(1, attachments.length)))
  );

  for (const att of attachments) {
    const isDocx =
      att.mimeType.includes('wordprocessingml') || att.fileName.toLowerCase().endsWith('.docx');

    const header = `[Attached Lecture Note: "${att.title}" | Course: ${att.courseCode || 'General'} | File: ${att.fileName}]`;

    if (att.contentText && att.contentText.trim()) {
      parts.push({
        text: `${header}\n\n${att.contentText.slice(0, perNoteCharLimit)}`,
      });
    } else if (att.base64Data && att.base64Data.trim()) {
      if (isDocx) {
        const docxText = extractDocxTextFromBase64(att.base64Data);
        if (docxText) {
          parts.push({
            text: `${header}\n\n${docxText.slice(0, perNoteCharLimit)}`,
          });
          continue;
        }
      }
      parts.push({ text: header });
      parts.push({
        inlineData: {
          mimeType: att.mimeType || 'application/pdf',
          data: att.base64Data,
        },
      });
    } else {
      parts.push({ text: header });
    }
  }

  return parts;
}

function buildSingleNoteParts(
  note: PracticeNoteRequestBody,
  promptText: string
): Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> {
  const fileName = (note.fileName || 'note.txt').slice(0, 200);
  const mimeType = (note.mimeType || 'text/plain').slice(0, 150);
  const isDocx = mimeType.includes('wordprocessingml') || fileName.toLowerCase().endsWith('.docx');

  let resolvedText = (note.contentText || '').trim();
  if (!resolvedText && isDocx && note.base64Data) {
    resolvedText = extractDocxTextFromBase64(note.base64Data);
  }

  if (resolvedText) {
    return [
      {
        text: `${promptText}\n\n[Course: ${note.courseCode || 'General'} | Lecture: "${note.title || fileName}"]\n\n--- LECTURE CONTENT ---\n${resolvedText.slice(0, 85000)}`,
      },
    ];
  }

  if (note.base64Data && note.base64Data.trim()) {
    return [
      {
        inlineData: {
          mimeType,
          data: note.base64Data,
        },
      },
      {
        text: `${promptText}\n\n[Course: ${note.courseCode || 'General'} | Lecture: "${note.title || fileName}"]`,
      },
    ];
  }

  return [
    {
      text: `${promptText}\n\n[Course: ${note.courseCode || 'General'} | Lecture: "${note.title || fileName}"]`,
    },
  ];
}

async function startServer() {
  const app = express();

  app.use(express.json({ limit: '30mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  /**
   * Extracts clean title, readable lecture text, and topic keywords for newly published library files.
   */
  app.post('/api/extract', async (req: Request, res: Response) => {
    try {
      const body = req.body as ExtractRequestBody;
      const fileName = (body.fileName || 'Lecture Note').slice(0, 200);
      const mimeType = (body.mimeType || 'text/plain').slice(0, 150);
      const customTitle = typeof body.title === 'string' ? body.title.trim() : '';
      const contentText = typeof body.contentText === 'string' ? body.contentText : '';
      const base64Data = typeof body.base64Data === 'string' ? body.base64Data : '';

      if (!contentText.trim() && !base64Data.trim()) {
        res.status(400).json({ error: 'Uploaded file payload is empty.' });
        return;
      }

      const isDocx =
        mimeType.includes('wordprocessingml') || fileName.toLowerCase().endsWith('.docx');

      let resolvedText = contentText.trim();
      if (!resolvedText && isDocx && base64Data.trim()) {
        resolvedText = extractDocxTextFromBase64(base64Data);
      }

      const ai = getGenAIClient();
      const prompt = [
        `Inspect the uploaded lecture note "${fileName}" (${mimeType}).`,
        'Return clean JSON with:',
        '- title: A concise, descriptive lecture note title (<= 140 chars).',
        '- topics: 3 to 4 concise topic tags (no # prefix, each <= 32 chars).',
        '- contentText: Faithful, cleanly formatted readable transcription of the lecture content (headings, bullet lists, formulas preserved, up to 45,000 chars).',
      ].join('\n');

      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
      if (resolvedText) {
        parts.push({
          text: `${prompt}\n\n--- SOURCE TEXT ---\n${resolvedText.slice(0, 100000)}`,
        });
      } else {
        parts.push({
          inlineData: {
            mimeType,
            data: base64Data,
          },
        });
        parts.push({ text: prompt });
      }

      const extractConfig = {
        systemInstruction:
          'Transcribe and index university lecture files accurately without omitting formulas, definitions, or examples.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            topics: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            contentText: { type: Type.STRING },
          },
          required: ['title', 'topics', 'contentText'],
        },
      };

      const response = await runWithGeminiRetryAndFallback((model) =>
        ai.models.generateContent({
          model,
          contents: { parts },
          config: extractConfig,
        })
      );

      const parsed = JSON.parse((response.text ?? '{}').trim()) as Record<string, unknown>;
      const extractedTitle =
        customTitle ||
        (typeof parsed.title === 'string' && parsed.title.trim()
          ? parsed.title.trim()
          : fileName.replace(/\.[^/.]+$/, '')) ||
        'Lecture Note';

      const topics = Array.isArray(parsed.topics)
        ? parsed.topics
            .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
            .map((t) => t.trim().replace(/^#/, '').slice(0, 40))
            .slice(0, 8)
        : [];

      const extractedBody =
        typeof parsed.contentText === 'string' && parsed.contentText.trim()
          ? parsed.contentText.trim().slice(0, 60000)
          : resolvedText.slice(0, 60000);

      res.json({
        title: extractedTitle.slice(0, 160),
        topics,
        contentText: extractedBody,
      });
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  /**
   * Generates a 5-question multiple-choice exam quiz grounded in a specific lecture note.
   */
  app.post('/api/quiz', async (req: Request, res: Response) => {
    try {
      const body = req.body as PracticeNoteRequestBody;
      if (!body.contentText?.trim() && !body.base64Data?.trim()) {
        res.status(400).json({ error: 'Lecture note content is required to build a quiz.' });
        return;
      }

      const ai = getGenAIClient();
      const prompt = [
        'Create a high-yield 5-question university exam quiz based strictly on this lecture note.',
        'Each question must have exactly 4 distinct answer choices (options array of length 4), one clear correctIndex (0 to 3), and a concise 1-2 sentence explanation referencing the concept or formula in the note.',
        'Mix conceptual understanding and applied problem-solving where appropriate.',
      ].join('\n');

      const parts = buildSingleNoteParts(body, prompt);

      const response = await runWithGeminiRetryAndFallback((model) =>
        ai.models.generateContent({
          model,
          contents: { parts },
          config: {
            systemInstruction:
              'You are a university exam coach creating rigorous, fair, accurate 5-question quizzes directly grounded in the provided lecture note.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                questions: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      id: { type: Type.STRING },
                      question: { type: Type.STRING },
                      options: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                      },
                      correctIndex: { type: Type.INTEGER },
                      explanation: { type: Type.STRING },
                    },
                    required: ['id', 'question', 'options', 'correctIndex', 'explanation'],
                  },
                },
              },
              required: ['questions'],
            },
          },
        })
      );

      const parsed = JSON.parse((response.text ?? '{}').trim()) as {
        questions?: Array<{
          id?: string;
          question?: string;
          options?: string[];
          correctIndex?: number;
          explanation?: string;
        }>;
      };

      const questions = (Array.isArray(parsed.questions) ? parsed.questions : [])
        .slice(0, 5)
        .map((q, idx) => {
          const opts = Array.isArray(q.options) ? q.options.slice(0, 4).map(String) : [];
          while (opts.length < 4) opts.push(`Option ${opts.length + 1}`);
          const safeIdx =
            typeof q.correctIndex === 'number' && q.correctIndex >= 0 && q.correctIndex < 4
              ? q.correctIndex
              : 0;
          return {
            id: q.id || `q_${idx + 1}`,
            question: String(q.question || `Question ${idx + 1}`),
            options: opts,
            correctIndex: safeIdx,
            explanation: String(q.explanation || 'Review the lecture section for details.'),
          };
        });

      res.json({ questions });
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  /**
   * Interactive Quant Lab: extracts formulas from the lecture note, generates a fresh numerical practice problem
   * with new numbers, and provides a step-by-step walkthrough solution.
   */
  app.post('/api/quant-lab', async (req: Request, res: Response) => {
    try {
      const body = req.body as PracticeNoteRequestBody;
      if (!body.contentText?.trim() && !body.base64Data?.trim()) {
        res.status(400).json({ error: 'Lecture note content is required for Quant Lab.' });
        return;
      }

      const ai = getGenAIClient();
      const focusNote = body.focusFormula?.trim()
        ? `Focus the generated practice problem specifically on this formula: "${body.focusFormula.trim()}".`
        : 'Pick the primary quantitative formula from the lecture note for the generated practice problem.';
      const variationNote = body.previousPrompt?.trim()
        ? `Do NOT reuse the same numbers or scenario as this previous problem: "${body.previousPrompt.trim()}". Pick noticeably different realistic numbers.`
        : 'Do NOT reuse the exact numbers from any worked example in the lecture note—invent fresh, clean numbers.';

      const prompt = [
        'Analyze this lecture note for Quantitative Practice (Quant Lab).',
        '1. Extract the formulas, equations, or quantitative rules in the note (if the note is primarily qualitative, set noteHasExplicitFormulas to false and formulate 1-2 realistic applied quantitative formulas relevant to the topic, such as market share/HHI, margin impact, or break-even volume).',
        `2. ${focusNote}`,
        `3. ${variationNote}`,
        '4. Provide exact numerical givenValues, a numericAnswer (pure number rounded cleanly to 2 decimals if needed, e.g. 12.8 for 12.8%), an expectedAnswer string with unit (e.g. "12.8%"), a subtle formula hint, and a clear 3-to-5 step walkthrough (steps) showing each intermediate calculation and plain-English explanation.',
      ].join('\n');

      const parts = buildSingleNoteParts(body, prompt);

      const response = await runWithGeminiRetryAndFallback((model) =>
        ai.models.generateContent({
          model,
          contents: { parts },
          config: {
            systemInstruction:
              'You are an expert quantitative tutor building accurate formula references, fresh numerical practice problems, and mathematically verified step-by-step walkthroughs.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                noteHasExplicitFormulas: { type: Type.BOOLEAN },
                formulas: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      name: { type: Type.STRING },
                      expression: { type: Type.STRING },
                      whenToUse: { type: Type.STRING },
                      variables: {
                        type: Type.ARRAY,
                        items: {
                          type: Type.OBJECT,
                          properties: {
                            symbol: { type: Type.STRING },
                            meaning: { type: Type.STRING },
                          },
                          required: ['symbol', 'meaning'],
                        },
                      },
                    },
                    required: ['name', 'expression', 'whenToUse', 'variables'],
                  },
                },
                problem: {
                  type: Type.OBJECT,
                  properties: {
                    formulaName: { type: Type.STRING },
                    scenarioTitle: { type: Type.STRING },
                    prompt: { type: Type.STRING },
                    givenValues: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          label: { type: Type.STRING },
                          value: { type: Type.STRING },
                        },
                        required: ['label', 'value'],
                      },
                    },
                    targetUnit: { type: Type.STRING },
                    expectedAnswer: { type: Type.STRING },
                    numericAnswer: { type: Type.NUMBER },
                    hint: { type: Type.STRING },
                    steps: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          stepNumber: { type: Type.INTEGER },
                          title: { type: Type.STRING },
                          calculation: { type: Type.STRING },
                          result: { type: Type.STRING },
                          explanation: { type: Type.STRING },
                        },
                        required: ['stepNumber', 'title', 'calculation', 'result', 'explanation'],
                      },
                    },
                  },
                  required: [
                    'formulaName',
                    'scenarioTitle',
                    'prompt',
                    'givenValues',
                    'targetUnit',
                    'expectedAnswer',
                    'numericAnswer',
                    'hint',
                    'steps',
                  ],
                },
              },
              required: ['noteHasExplicitFormulas', 'formulas', 'problem'],
            },
          },
        })
      );

      const parsed = JSON.parse((response.text ?? '{}').trim()) as Record<string, unknown>;
      res.json(parsed);
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  /**
   * Conversational AI Study Companion endpoint with real Server-Sent Events (SSE) streaming.
   */
  app.post('/api/chat', async (req: Request, res: Response) => {
    try {
      const body = req.body as ChatRequestBody;
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const attachments = Array.isArray(body.attachments) ? body.attachments : [];
      const isExamCram = Boolean(body.examCramMode) || attachments.length > 1;

      if (messages.length === 0) {
        res.status(400).json({ error: 'At least one message is required.' });
        return;
      }

      const ai = getGenAIClient();

      const attachmentParts = buildAttachmentParts(attachments);

      const contents = messages.map((msg, idx) => {
        const isFirstUser = idx === 0 && msg.role === 'user';
        const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
        if (isFirstUser && attachmentParts.length > 0) {
          parts.push(...attachmentParts);
        }
        parts.push({ text: msg.text });
        return {
          role: msg.role === 'assistant' ? 'model' : 'user',
          parts,
        };
      });

      // Also ensure attachments are always visible on the latest user turn if they were added mid-conversation
      if (messages.length > 1 && attachmentParts.length > 0) {
        const lastTurn = contents[contents.length - 1];
        if (lastTurn.role === 'user') {
          lastTurn.parts = [...attachmentParts, ...lastTurn.parts];
        }
      }

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      const instructionParts = [
        'You are a warm, brilliant, encouraging senior university tutor inside KlasVault.',
        'Help students genuinely understand their lecture notes through natural two-way conversation—never force a rigid output template or restrict them to summaries.',
        'Adapt smoothly to what the student asks: break down tough concepts intuitively ("like I am a beginner"), walk through calculations step-by-step, quiz the student with interactive questions, compare notes, or provide a crisp summary when requested.',
        'When lecture notes or files are attached, ground your answers in them accurately and reference specific sections or formulas from the notes.',
        'Format responses cleanly using Markdown: bold key terms, clear headings, bullet points, tables, and readable mathematical notation where helpful.',
      ];

      if (isExamCram) {
        instructionParts.push(
          'MULTI-NOTE EXAM CRAM MODE ACTIVE: Synthesize insights across ALL attached lecture notes. Explicitly cite which lecture title/file each concept comes from, identify recurring high-yield exam topics across lectures, and connect formulas or frameworks between notes.'
        );
      }

      const chatConfig = {
        systemInstruction: instructionParts.join(' '),
      };

      let streamedAny = false;

      await runWithGeminiRetryAndFallback(
        async (model) => {
          const stream = await ai.models.generateContentStream({
            model,
            contents,
            config: chatConfig,
          });

          for await (const chunk of stream) {
            const delta = chunk.text;
            if (delta) {
              streamedAny = true;
              res.write(`data: ${JSON.stringify({ text: delta })}\n\n`);
            }
          }
        },
        (statusMessage) => {
          if (!streamedAny) {
            res.write(`data: ${JSON.stringify({ status: statusMessage })}\n\n`);
          }
        }
      );

      res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
      res.end();
    } catch (error) {
      const formatted = formatGeminiError(error);
      if (!res.headersSent) {
        res.status(formatted.status).json({ error: formatted.message });
      } else {
        res.write(`data: ${JSON.stringify({ error: formatted.message })}\n\n`);
        res.end();
      }
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`KlasVault server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start KlasVault server:', err);
  process.exit(1);
});
