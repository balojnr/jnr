// server/createApiApp.ts
import "dotenv/config";
import express from "express";
import compression from "compression";
import mammoth from "mammoth";
import { GoogleGenAI, Type } from "@google/genai";

// server/geminiConfig.ts
import { ThinkingLevel } from "@google/genai";
var FAST_MODEL_CHAIN = [
  "gemini-4-hydrogen",
  "gemini-3.5-flash-lite"
];
var FAST_LITE_FIRST_CHAIN = [
  "gemini-3.5-flash-lite",
  "gemini-4-hydrogen"
];
var REASONING_MODEL_CHAIN = [
  "gemini-4-hydrogen",
  "gemini-3.5-flash-lite"
];
var BACKOFF_BASE_DELAYS_MS = [1200, 2600];
function computeJitteredBackoffMs(retryIndex, randomFn = Math.random) {
  const base = BACKOFF_BASE_DELAYS_MS[Math.min(retryIndex, BACKOFF_BASE_DELAYS_MS.length - 1)] ?? 2600;
  const jitter = Math.round(Math.max(0, Math.min(1, randomFn())) * 650);
  return base + jitter;
}
function buildThinkingConfig(model, preferredLevel) {
  if (model === "gemini-3.5-flash-lite") {
    return {
      thinkingLevel: preferredLevel === "medium" ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW
    };
  }
  return {
    thinkingLevel: preferredLevel === "medium" ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW
  };
}

// server/authMiddleware.ts
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
var FIREBASE_CERTS_URL = "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
var CLOCK_SKEW_SECONDS = 300;
var MIN_CACHE_TTL_MS = 6e4;
var DEFAULT_CACHE_TTL_MS = 36e5;
var cachedCertStore = null;
var inflightCertFetch = null;
function resolveServerFirebaseProjectId() {
  const fromEnv = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT;
  if (fromEnv && fromEnv.trim()) {
    return fromEnv.trim();
  }
  const candidatePaths = [
    path.resolve(process.cwd(), "firebase-applet-config.json"),
    path.resolve(process.cwd(), "..", "firebase-applet-config.json")
  ];
  if (typeof process.argv[1] === "string" && process.argv[1]) {
    candidatePaths.push(path.resolve(path.dirname(process.argv[1]), "firebase-applet-config.json"));
    candidatePaths.push(
      path.resolve(path.dirname(process.argv[1]), "..", "firebase-applet-config.json")
    );
  }
  for (const configPath of candidatePaths) {
    try {
      const raw = readFileSync(configPath, "utf8");
      const parsed = JSON.parse(raw);
      if (typeof parsed.projectId === "string" && parsed.projectId.trim()) {
        return parsed.projectId.trim();
      }
    } catch {
    }
  }
  return void 0;
}
function parseCacheMaxAgeMs(cacheControlHeader) {
  if (!cacheControlHeader) return DEFAULT_CACHE_TTL_MS;
  const match = /max-age=(\d+)/i.exec(cacheControlHeader);
  if (!match) return DEFAULT_CACHE_TTL_MS;
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds) || seconds <= 0) return DEFAULT_CACHE_TTL_MS;
  return Math.max(MIN_CACHE_TTL_MS, seconds * 1e3);
}
async function fetchGoogleFirebaseCerts(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedCertStore && now < cachedCertStore.expiresAtMs) {
    return cachedCertStore.certs;
  }
  if (inflightCertFetch) {
    return inflightCertFetch;
  }
  inflightCertFetch = (async () => {
    try {
      const response = await fetch(FIREBASE_CERTS_URL, {
        headers: { Accept: "application/json" }
      });
      if (!response.ok) {
        throw new Error(`Failed to fetch Firebase public keys (${response.status}).`);
      }
      const certs = await response.json();
      if (!certs || typeof certs !== "object" || Object.keys(certs).length === 0) {
        throw new Error("Firebase public key response was empty.");
      }
      const ttlMs = parseCacheMaxAgeMs(response.headers.get("cache-control"));
      const fetchedAtMs = Date.now();
      cachedCertStore = {
        certs,
        fetchedAtMs,
        expiresAtMs: fetchedAtMs + ttlMs
      };
      return certs;
    } finally {
      inflightCertFetch = null;
    }
  })();
  return inflightCertFetch;
}
function decodeBase64UrlJson(segment) {
  const json = Buffer.from(segment, "base64url").toString("utf8");
  return JSON.parse(json);
}
async function verifyFirebaseIdToken(idToken, expectedProjectId, options) {
  const parts = idToken.split(".");
  if (parts.length !== 3) {
    throw new Error("Malformed Firebase ID token.");
  }
  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  if (!encodedHeader || !encodedPayload || !encodedSignature) {
    throw new Error("Malformed Firebase ID token segments.");
  }
  const header = decodeBase64UrlJson(encodedHeader);
  if (header.alg !== "RS256") {
    throw new Error("Unsupported Firebase ID token algorithm.");
  }
  if (typeof header.kid !== "string" || !header.kid) {
    throw new Error("Firebase ID token missing key ID.");
  }
  const payload = decodeBase64UrlJson(encodedPayload);
  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1e3);
  if (typeof payload.exp !== "number" || payload.exp <= nowSec) {
    throw new Error("Firebase ID token expired.");
  }
  if (typeof payload.iat !== "number" || payload.iat > nowSec + CLOCK_SKEW_SECONDS) {
    throw new Error("Firebase ID token issued-at timestamp is invalid.");
  }
  if (payload.auth_time !== void 0 && (typeof payload.auth_time !== "number" || payload.auth_time > nowSec + CLOCK_SKEW_SECONDS)) {
    throw new Error("Firebase ID token auth_time is invalid.");
  }
  if (typeof payload.sub !== "string" || payload.sub.length === 0 || payload.sub.length > 128) {
    throw new Error("Firebase ID token subject (uid) is invalid.");
  }
  if (payload.aud !== expectedProjectId) {
    throw new Error("Firebase ID token audience mismatch.");
  }
  if (payload.iss !== `https://securetoken.google.com/${expectedProjectId}`) {
    throw new Error("Firebase ID token issuer mismatch.");
  }
  const getCerts = options?.getCerts ?? fetchGoogleFirebaseCerts;
  let certs = await getCerts(false);
  let pem = certs[header.kid];
  if (!pem) {
    certs = await getCerts(true);
    pem = certs[header.kid];
  }
  if (typeof pem !== "string" || !pem.trim()) {
    throw new Error("Unable to find matching Firebase signing certificate.");
  }
  const signingInput = Buffer.from(`${encodedHeader}.${encodedPayload}`, "utf8");
  const signature = Buffer.from(encodedSignature, "base64url");
  const verifier = crypto.createVerify("RSA-SHA256");
  verifier.update(signingInput);
  verifier.end();
  if (!verifier.verify(pem, signature)) {
    throw new Error("Firebase ID token signature verification failed.");
  }
  return {
    uid: payload.sub,
    email: typeof payload.email === "string" ? payload.email : void 0,
    emailVerified: Boolean(payload.email_verified)
  };
}
async function verifyApiAuthMiddleware(req, res, next) {
  const authReq = req;
  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    const idToken = authHeader.slice(7).trim();
    if (!idToken) {
      res.status(401).json({
        error: "Missing authentication token. Please sign in again.",
        code: "MISSING_AUTH_TOKEN"
      });
      return;
    }
    const projectId = resolveServerFirebaseProjectId();
    if (!projectId) {
      res.status(500).json({
        error: "Firebase project ID is not configured on the server.",
        code: "FIREBASE_PROJECT_NOT_CONFIGURED"
      });
      return;
    }
    try {
      const decoded = await verifyFirebaseIdToken(idToken, projectId);
      authReq.authUser = {
        uid: decoded.uid,
        email: decoded.email,
        emailVerified: decoded.emailVerified,
        isGuest: false
      };
      next();
      return;
    } catch {
      res.status(401).json({
        error: "Your sign-in session expired or is invalid. Please sign in again.",
        code: "INVALID_AUTH_TOKEN"
      });
      return;
    }
  }
  const guestHeader = req.headers["x-klasvault-guest"];
  if (guestHeader === "1") {
    authReq.authUser = {
      uid: "guest",
      emailVerified: false,
      isGuest: true
    };
    next();
    return;
  }
  res.status(401).json({
    error: "Authentication required. Sign in or switch to Demo / Guest Mode.",
    code: "UNAUTHORIZED"
  });
}

// server/security.ts
import helmet from "helmet";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
function getAllowedOrigins(env = process.env) {
  const origins = /* @__PURE__ */ new Set([
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "https://localhost:3000",
    "https://klasvault.vercel.app",
    "https://klasvault.ai.studio"
  ]);
  const candidates = [
    env.APP_URL,
    env.ALLOWED_ORIGINS,
    env.VITE_APP_URL,
    env.VERCEL_URL ? `https://${env.VERCEL_URL}` : void 0,
    env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : void 0
  ];
  for (const raw of candidates) {
    if (!raw) continue;
    for (const part of raw.split(",")) {
      const trimmed = part.trim().replace(/\/+$/, "");
      if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
        origins.add(trimmed);
      }
    }
  }
  return origins;
}
function isOriginAllowed(origin, reqHostHeader, allowedOrigins) {
  if (!origin) return true;
  const cleanOrigin = origin.trim().replace(/\/+$/, "");
  if (allowedOrigins.has(cleanOrigin)) return true;
  if (reqHostHeader) {
    const firstHost = reqHostHeader.split(",")[0]?.trim().toLowerCase();
    try {
      const parsed = new URL(cleanOrigin);
      if (parsed.host.toLowerCase() === firstHost) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}
function createCorsMiddleware(allowedOrigins = getAllowedOrigins()) {
  return (req, res, next) => {
    const origin = req.headers.origin;
    const reqHost = typeof req.headers["x-forwarded-host"] === "string" && req.headers["x-forwarded-host"] || req.headers.host;
    if (origin) {
      if (!isOriginAllowed(origin, reqHost, allowedOrigins)) {
        res.status(403).json({ error: "Origin not permitted." });
        return;
      }
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Content-Type, Authorization, X-KlasVault-Guest"
      );
      res.setHeader("Access-Control-Max-Age", "600");
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  };
}
function createSecurityHeadersMiddleware() {
  return helmet({
    // Keep AI Studio preview iframe, Google Search Console live test, and Firebase Google Sign-In popup functional
    frameguard: false,
    contentSecurityPolicy: false,
    crossOriginOpenerPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: false,
    referrerPolicy: { policy: "strict-origin-when-cross-origin" }
  });
}
function getRateLimitKey(req) {
  const authReq = req;
  if (authReq.authUser?.uid && !authReq.authUser.isGuest) {
    return `uid:${authReq.authUser.uid}`;
  }
  const ip = req.ip || req.socket?.remoteAddress || "0.0.0.0";
  return `ip:${ipKeyGenerator(ip)}`;
}
function createAiRateLimiter() {
  return rateLimit({
    windowMs: 60 * 1e3,
    limit: (req) => {
      const authReq = req;
      return authReq.authUser && !authReq.authUser.isGuest ? 25 : 10;
    },
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: getRateLimitKey,
    handler: (_req, res) => {
      res.status(429).json({
        error: "Too many AI requests right now. Please wait a few seconds and try again."
      });
    }
  });
}
function createSubmissionRateLimiter() {
  return rateLimit({
    windowMs: 60 * 1e3,
    limit: 120,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: getRateLimitKey,
    handler: (_req, res) => {
      res.status(429).json({
        error: "Submission rate limit reached. Your answers are saved safely on your device and will retry automatically."
      });
    }
  });
}

// server/submissions.ts
import crypto2 from "crypto";
var EPHEMERAL_FALLBACK_SECRET = crypto2.randomBytes(32).toString("hex");
var QUIZ_TOKEN_TTL_MS = 6 * 60 * 60 * 1e3;
var RECEIPT_CACHE_TTL_MS = 24 * 60 * 60 * 1e3;
var RECEIPT_CACHE_MAX_ENTRIES = 5e4;
var SubmissionStore = class {
  constructor() {
    this.cache = /* @__PURE__ */ new Map();
  }
  prune(nowMs) {
    for (const [key, entry] of this.cache.entries()) {
      if (entry.expiresAtMs <= nowMs) {
        this.cache.delete(key);
      }
    }
    while (this.cache.size > RECEIPT_CACHE_MAX_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (!oldestKey) break;
      this.cache.delete(oldestKey);
    }
  }
  get(uid, attemptId, nowMs = Date.now()) {
    const key = `${uid}:${attemptId}`;
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs <= nowMs) {
      this.cache.delete(key);
      return null;
    }
    return { ...entry.receipt, deduplicated: true };
  }
  set(uid, attemptId, receipt, nowMs = Date.now()) {
    this.prune(nowMs);
    const key = `${uid}:${attemptId}`;
    this.cache.set(key, {
      receipt,
      expiresAtMs: nowMs + RECEIPT_CACHE_TTL_MS
    });
  }
};
var defaultSubmissionStore = new SubmissionStore();
function resolveSecret(customSecret) {
  if (customSecret && customSecret.trim()) return customSecret.trim();
  const envSecret = process.env.SUBMISSION_SIGNING_SECRET?.trim();
  if (envSecret) return envSecret;
  return EPHEMERAL_FALLBACK_SECRET;
}
function hmacSignBase64Url(data, secret) {
  return crypto2.createHmac("sha256", secret).update(data).digest("base64url");
}
function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto2.timingSafeEqual(bufA, bufB);
}
function signQuizAnswerKey(input, customSecret) {
  const secret = resolveSecret(customSecret);
  const nowMs = input.issuedAtMs ?? Date.now();
  const payload = {
    uid: input.uid || "guest",
    noteId: (input.noteId || "note").slice(0, 128),
    courseCode: (input.courseCode || "GENERAL").slice(0, 32),
    correctIndices: input.correctIndices.map(
      (idx) => Number.isInteger(idx) && idx >= 0 && idx < 4 ? idx : 0
    ),
    issuedAtMs: nowMs,
    expAtMs: nowMs + QUIZ_TOKEN_TTL_MS
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = hmacSignBase64Url(encodedPayload, secret);
  return `${encodedPayload}.${signature}`;
}
function verifyQuizToken(token, expectedUid, nowMs = Date.now(), customSecret) {
  if (typeof token !== "string" || !token.includes(".")) {
    throw new Error("Invalid quiz token format.");
  }
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error("Malformed quiz token.");
  }
  const [encodedPayload, providedSig] = parts;
  const secret = resolveSecret(customSecret);
  const expectedSig = hmacSignBase64Url(encodedPayload, secret);
  if (!timingSafeEqualStr(providedSig, expectedSig)) {
    throw new Error("Quiz token signature verification failed.");
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
  } catch {
    throw new Error("Quiz token payload could not be decoded.");
  }
  if (parsed.uid !== expectedUid) {
    throw new Error("Quiz token does not belong to the active user.");
  }
  if (typeof parsed.expAtMs !== "number" || nowMs > parsed.expAtMs) {
    throw new Error("Quiz session expired. Please generate a fresh quiz.");
  }
  if (!Array.isArray(parsed.correctIndices) || parsed.correctIndices.length === 0) {
    throw new Error("Quiz answer key is empty.");
  }
  return parsed;
}
function gradeAndRecordSubmission(input, options) {
  const nowMs = options?.nowMs ?? Date.now();
  const store = options?.store ?? defaultSubmissionStore;
  const secret = resolveSecret(options?.secret);
  const attemptId = typeof input.attemptId === "string" ? input.attemptId.trim() : "";
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(attemptId)) {
    throw new Error("Invalid attemptId format.");
  }
  const existing = store.get(input.uid, attemptId, nowMs);
  if (existing) {
    return existing;
  }
  const tokenPayload = verifyQuizToken(input.quizToken, input.uid, nowMs, secret);
  const noteId = (input.noteId || tokenPayload.noteId || "note").trim().slice(0, 128);
  if (tokenPayload.noteId && input.noteId && tokenPayload.noteId !== input.noteId.trim()) {
    throw new Error("Quiz token does not match this lecture note.");
  }
  const rawAnswers = Array.isArray(input.answers) ? input.answers : [];
  const total = tokenPayload.correctIndices.length;
  let score = 0;
  const results = tokenPayload.correctIndices.map((correctIdx, qIdx) => {
    const rawChoice = rawAnswers[qIdx];
    const selectedIndex = typeof rawChoice === "number" && Number.isInteger(rawChoice) && rawChoice >= 0 && rawChoice < 4 ? rawChoice : null;
    const isCorrect = selectedIndex !== null && selectedIndex === correctIdx;
    if (isCorrect) score++;
    return {
      questionIndex: qIdx,
      selectedIndex,
      correctIndex: correctIdx,
      isCorrect
    };
  });
  const passed = total > 0 && score / total >= 0.6;
  const courseCode = (input.courseCode || tokenPayload.courseCode || "GENERAL").trim().slice(0, 32).toUpperCase();
  const verified = !input.isGuest;
  const canonicalSummary = `${attemptId}:${input.uid}:${noteId}:${courseCode}:${score}:${total}:${passed}:${nowMs}`;
  const receiptSignature = hmacSignBase64Url(canonicalSummary, secret);
  const receipt = {
    attemptId,
    uid: input.uid,
    noteId,
    courseCode,
    score,
    total,
    passed,
    verified,
    gradedAtMs: nowMs,
    deduplicated: false,
    receiptSignature,
    results
  };
  store.set(input.uid, attemptId, receipt, nowMs);
  return receipt;
}

// server/firestoreFeedback.ts
import { readFileSync as readFileSync2 } from "node:fs";
import path2 from "node:path";
var VALID_FEEDBACK_CATEGORIES = /* @__PURE__ */ new Set([
  "Bug Report",
  "Feature Request",
  "Study Content",
  "General"
]);
function resolveServerFirebaseTarget(env = process.env) {
  let fileConfig = {};
  const candidatePaths = [
    path2.resolve(process.cwd(), "firebase-applet-config.json"),
    path2.resolve(process.cwd(), "..", "firebase-applet-config.json")
  ];
  if (typeof process.argv[1] === "string" && process.argv[1]) {
    candidatePaths.push(path2.resolve(path2.dirname(process.argv[1]), "firebase-applet-config.json"));
    candidatePaths.push(
      path2.resolve(path2.dirname(process.argv[1]), "..", "firebase-applet-config.json")
    );
  }
  for (const configPath of candidatePaths) {
    try {
      const raw = readFileSync2(configPath, "utf8");
      fileConfig = JSON.parse(raw);
      break;
    } catch {
    }
  }
  const projectId = (env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || env.VITE_FIREBASE_PROJECT_ID || env.FIREBASE_PROJECT_ID || (typeof fileConfig.projectId === "string" ? fileConfig.projectId : "")).trim();
  if (!projectId) {
    return void 0;
  }
  const databaseId = (env.NEXT_PUBLIC_FIREBASE_DATABASE_ID || env.VITE_FIREBASE_DATABASE_ID || (typeof fileConfig.firestoreDatabaseId === "string" ? fileConfig.firestoreDatabaseId : "") || "(default)").trim();
  const apiKey = (env.NEXT_PUBLIC_FIREBASE_API_KEY || env.VITE_FIREBASE_API_KEY || (typeof fileConfig.apiKey === "string" ? fileConfig.apiKey : "")).trim();
  return {
    projectId,
    databaseId,
    apiKey: apiKey || void 0
  };
}
function sanitizeFeedbackId(rawId) {
  const cleaned = (rawId || "").trim().replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128);
  if (cleaned) return cleaned;
  return `fb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}
function buildFirestoreFeedbackCommitBody(target, input) {
  const feedbackId = sanitizeFeedbackId(input.feedbackId);
  const safeUid = sanitizeFeedbackId(input.uid);
  const safeCategory = VALID_FEEDBACK_CATEGORIES.has(input.category) ? input.category : "General";
  const cleanMessage = input.message.trim().slice(0, 1e3);
  if (!cleanMessage) {
    throw new Error("Feedback message is required.");
  }
  const timestampMs = Math.max(
    0,
    Math.round(
      typeof input.clientTimestampMs === "number" && Number.isFinite(input.clientTimestampMs) ? input.clientTimestampMs : Date.now()
    )
  );
  const fields = {
    uid: { stringValue: safeUid },
    category: { stringValue: safeCategory },
    message: { stringValue: cleanMessage },
    userAgent: { stringValue: (input.userAgent || "unknown").slice(0, 500) },
    currentRoute: { stringValue: (input.currentRoute || "/").slice(0, 200) },
    clientTimestampMs: { integerValue: String(timestampMs) }
  };
  const cleanEmail = input.email?.trim();
  if (cleanEmail) {
    fields.email = { stringValue: cleanEmail.slice(0, 320) };
  }
  const cleanCourse = input.courseDepartment?.trim();
  if (cleanCourse) {
    fields.courseDepartment = { stringValue: cleanCourse.slice(0, 120) };
  }
  const documentName = `projects/${target.projectId}/databases/${target.databaseId}/documents/feedback/${feedbackId}`;
  return {
    feedbackId,
    body: {
      writes: [
        {
          update: {
            name: documentName,
            fields
          },
          updateTransforms: [
            {
              fieldPath: "createdAt",
              setToServerValue: "REQUEST_TIME"
            }
          ],
          currentDocument: {
            exists: false
          }
        }
      ]
    }
  };
}
async function writeFeedbackToFirestoreRest(idToken, input, env = process.env) {
  const target = resolveServerFirebaseTarget(env);
  if (!target) {
    throw new Error("Firebase Firestore project is not configured on the server.");
  }
  const { feedbackId, body } = buildFirestoreFeedbackCommitBody(target, input);
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    target.projectId
  )}/databases/${encodeURIComponent(target.databaseId)}/documents:commit`;
  const url = target.apiKey ? `${baseUrl}?key=${encodeURIComponent(target.apiKey)}` : baseUrl;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${idToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(
      `Failed to save feedback to Firestore (${response.status}): ${errText.slice(0, 200)}`
    );
  }
  return { feedbackId };
}

// server/zipSafety.ts
import zlib from "zlib";
var MAX_DOCX_COMPRESSED_BYTES = 10 * 1024 * 1024;
var MAX_DOCX_UNCOMPRESSED_BYTES = 10 * 1024 * 1024;
function cleanWordDocumentXml(xml) {
  return xml.replace(/<\/w:p>/g, "\n").replace(/<w:tab\/>/g, "	").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/\n{3,}/g, "\n\n").trim();
}
function inflateRawCapped(compressedSlice, maxBytes = MAX_DOCX_UNCOMPRESSED_BYTES) {
  return new Promise((resolve, reject) => {
    if (compressedSlice.length > MAX_DOCX_COMPRESSED_BYTES) {
      reject(new Error("Compressed DOCX entry exceeds safe limit."));
      return;
    }
    const inflater = zlib.createInflateRaw({ maxOutputLength: maxBytes });
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      inflater.destroy();
      reject(err);
    };
    inflater.on("data", (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        fail(new Error("Decompressed DOCX XML exceeds safe 10 MB limit."));
        return;
      }
      chunks.push(chunk);
    });
    inflater.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, totalBytes));
    });
    inflater.on("error", (err) => {
      fail(err instanceof Error ? err : new Error(String(err)));
    });
    inflater.end(compressedSlice);
  });
}
async function extractDocxTextFromZipBuffer(buf, maxUncompressedBytes = MAX_DOCX_UNCOMPRESSED_BYTES) {
  try {
    if (buf.length < 30 || buf.length > MAX_DOCX_COMPRESSED_BYTES * 2) return "";
    const searchStart = Math.max(0, buf.length - 65558);
    let eocdOffset = -1;
    for (let pos = buf.length - 22; pos >= searchStart; pos--) {
      if (buf[pos] === 80 && buf[pos + 1] === 75 && buf[pos + 2] === 5 && buf[pos + 3] === 6) {
        eocdOffset = pos;
        break;
      }
    }
    if (eocdOffset >= 0) {
      const cdSize = buf.readUInt32LE(eocdOffset + 12);
      const cdOffset = buf.readUInt32LE(eocdOffset + 16);
      const cdEnd = Math.min(buf.length, cdOffset + cdSize);
      let cursor = cdOffset;
      while (cursor + 46 <= cdEnd) {
        if (buf[cursor] !== 80 || buf[cursor + 1] !== 75 || buf[cursor + 2] !== 1 || buf[cursor + 3] !== 2) {
          break;
        }
        const compression2 = buf.readUInt16LE(cursor + 10);
        const compressedSize = buf.readUInt32LE(cursor + 20);
        const nameLen = buf.readUInt16LE(cursor + 28);
        const extraLen = buf.readUInt16LE(cursor + 30);
        const commentLen = buf.readUInt16LE(cursor + 32);
        const localHeaderOffset = buf.readUInt32LE(cursor + 42);
        const entryName = buf.toString("utf8", cursor + 46, cursor + 46 + nameLen);
        if (entryName === "word/document.xml" && compressedSize > 0 && compressedSize <= MAX_DOCX_COMPRESSED_BYTES && localHeaderOffset + 30 <= buf.length) {
          const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
          const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
          const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
          const dataEnd = dataStart + compressedSize;
          if (dataEnd <= buf.length) {
            const compressedSlice = buf.subarray(dataStart, dataEnd);
            const xmlBuf = compression2 === 0 ? compressedSlice.subarray(0, maxUncompressedBytes) : await inflateRawCapped(compressedSlice, maxUncompressedBytes);
            return cleanWordDocumentXml(xmlBuf.toString("utf8"));
          }
        }
        cursor += 46 + nameLen + extraLen + commentLen;
      }
    }
    let offset = 0;
    while (offset + 30 <= buf.length) {
      if (buf[offset] !== 80 || buf[offset + 1] !== 75 || buf[offset + 2] !== 3 || buf[offset + 3] !== 4) {
        break;
      }
      const compression2 = buf.readUInt16LE(offset + 8);
      const compressedSize = buf.readUInt32LE(offset + 18);
      const fileNameLength = buf.readUInt16LE(offset + 26);
      const extraLength = buf.readUInt16LE(offset + 28);
      const nameStart = offset + 30;
      const nameEnd = nameStart + fileNameLength;
      const entryName = buf.toString("utf8", nameStart, nameEnd);
      const dataStart = nameEnd + extraLength;
      const dataEnd = dataStart + compressedSize;
      if (entryName === "word/document.xml" && compressedSize > 0 && compressedSize <= MAX_DOCX_COMPRESSED_BYTES && dataEnd <= buf.length) {
        const compressedSlice = buf.subarray(dataStart, dataEnd);
        const xmlBuf = compression2 === 0 ? compressedSlice.subarray(0, maxUncompressedBytes) : await inflateRawCapped(compressedSlice, maxUncompressedBytes);
        return cleanWordDocumentXml(xmlBuf.toString("utf8"));
      }
      if (compressedSize === 0 && (buf.readUInt16LE(offset + 6) & 8) !== 0) {
        break;
      }
      offset = dataEnd;
    }
  } catch {
  }
  return "";
}

// src/types/vault.ts
var VAULT_LIMITS = {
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
  CONTENT_TEXT_MAX: 6e4,
  PERSONAL_NOTES_MAX: 2e4,
  TOPICS_MAX_COUNT: 8,
  TOPIC_MAX_LENGTH: 40,
  CHAT_MESSAGES_MAX: 100,
  TODO_NOTES_MAX: 500,
  FLASHCARD_FRONT_MAX: 1e3,
  FLASHCARD_BACK_MAX: 4e3,
  ASSESSMENT_TITLE_MAX: 120,
  MAX_FILE_BYTES: 20 * 1024 * 1024
  // 20 MB per local handout
};

// src/lib/textNormalization.ts
function normalizeExtractedText(raw) {
  if (!raw) return "";
  let text = raw.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ");
  text = text.replace(/([a-zA-Z]{2,})-\n([a-z]{2,})/g, "$1$2");
  const cleanedLines = text.split("\n").map((line) => {
    const normalizedTrailing = line.replace(/[\t\u00A0]+/g, " ").trimEnd();
    if (!normalizedTrailing.trim()) return "";
    const bulletMatch = normalizedTrailing.match(/^([ ]{2,4})([-*•]\s+.*)$/);
    if (bulletMatch) {
      return `${bulletMatch[1]}${bulletMatch[2].replace(/[ ]{2,}/g, " ").trim()}`;
    }
    return normalizedTrailing.replace(/[ ]{2,}/g, " ").trim();
  });
  const out = [];
  let consecutiveBlank = 0;
  for (const line of cleanedLines) {
    if (!line) {
      consecutiveBlank++;
      if (consecutiveBlank <= 1 && out.length > 0) {
        out.push("");
      }
      continue;
    }
    consecutiveBlank = 0;
    out.push(line);
  }
  return out.join("\n").trim();
}
var SECTION_MARKER_REGEX = /^\[(?:Page|Slide)\s+\d+(?:[^\]]*)\]/i;
var PAGE_NUMBER_LINE_REGEX = /^(?:page|slide)?\s*\d+(?:\s*(?:\/|of)\s*\d+)?$/i;
function normalizeHeaderFooterKey(line) {
  return line.toLowerCase().replace(/\b\d+\b/g, "#").replace(/\s+/g, " ").trim();
}
function stripDuplicateHeadersAndFooters(pagesOrSlides) {
  if (!Array.isArray(pagesOrSlides) || pagesOrSlides.length < 3) {
    return pagesOrSlides.map((block) => normalizeExtractedText(block));
  }
  const parsedBlocks = pagesOrSlides.map((block) => {
    const lines = normalizeExtractedText(block).split("\n").map((l) => l.trimEnd()).filter((l, idx, arr) => l.trim().length > 0 || idx > 0 && idx < arr.length - 1);
    return lines;
  });
  const edgeFreq = /* @__PURE__ */ new Map();
  for (const lines of parsedBlocks) {
    const nonEmptyIndices = [];
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].length > 0) nonEmptyIndices.push(i);
    }
    if (nonEmptyIndices.length === 0) continue;
    const firstNonMarkerIdx = nonEmptyIndices.find(
      (idx) => !SECTION_MARKER_REGEX.test(lines[idx])
    );
    const lastNonMarkerIdx = [...nonEmptyIndices].reverse().find((idx) => !SECTION_MARKER_REGEX.test(lines[idx]));
    const candidates = /* @__PURE__ */ new Set();
    if (firstNonMarkerIdx !== void 0) {
      const candidate = lines[firstNonMarkerIdx];
      if (candidate.length >= 2 && candidate.length <= 120) {
        candidates.add(normalizeHeaderFooterKey(candidate));
      }
    }
    if (lastNonMarkerIdx !== void 0 && lastNonMarkerIdx !== firstNonMarkerIdx) {
      const candidate = lines[lastNonMarkerIdx];
      if (candidate.length >= 2 && candidate.length <= 120) {
        candidates.add(normalizeHeaderFooterKey(candidate));
      }
    }
    for (const key of candidates) {
      edgeFreq.set(key, (edgeFreq.get(key) || 0) + 1);
    }
  }
  const minRepeatCount = Math.max(2, Math.ceil(parsedBlocks.length * 0.4));
  return parsedBlocks.map((lines) => {
    const nonEmptyIndices = [];
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].length > 0) nonEmptyIndices.push(i);
    }
    if (nonEmptyIndices.length === 0) return "";
    const firstNonMarkerIdx = nonEmptyIndices.find(
      (idx) => !SECTION_MARKER_REGEX.test(lines[idx])
    );
    const lastNonMarkerIdx = [...nonEmptyIndices].reverse().find((idx) => !SECTION_MARKER_REGEX.test(lines[idx]));
    const dropIndices = /* @__PURE__ */ new Set();
    for (const edgeIdx of [firstNonMarkerIdx, lastNonMarkerIdx]) {
      if (edgeIdx === void 0) continue;
      const rawLine = lines[edgeIdx];
      if (!rawLine || SECTION_MARKER_REGEX.test(rawLine)) continue;
      const key = normalizeHeaderFooterKey(rawLine);
      const freq = edgeFreq.get(key) || 0;
      if (PAGE_NUMBER_LINE_REGEX.test(rawLine) || freq >= minRepeatCount && rawLine.length <= 120) {
        dropIndices.add(edgeIdx);
      }
    }
    return lines.filter((_, idx) => !dropIndices.has(idx)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }).filter(Boolean);
}

// src/lib/pptxParser.ts
var IMAGE_HEAVY_PPTX_WARNING = "This PowerPoint contains mostly scanned images\u2014export as PDF or add text notes for best AI quiz results";
var MAX_EXTRACTED_CHARS = VAULT_LIMITS.CONTENT_TEXT_MAX;
var MIN_SELECTABLE_PPTX_CHARS = 100;
function getLocalName(tagName) {
  const idx = tagName.indexOf(":");
  return idx >= 0 ? tagName.slice(idx + 1) : tagName;
}
function decodeXmlEntities(raw) {
  return raw.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_m, dec) => {
    const code = Number(dec);
    return Number.isFinite(code) ? String.fromCodePoint(code) : "";
  }).replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
    const code = Number.parseInt(hex, 16);
    return Number.isFinite(code) ? String.fromCodePoint(code) : "";
  });
}
function domElementToXmlNode(el) {
  const attrs = {};
  for (let i = 0; i < el.attributes.length; i++) {
    const attr = el.attributes[i];
    attrs[attr.name] = attr.value;
    const local = getLocalName(attr.name);
    if (!(local in attrs)) {
      attrs[local] = attr.value;
    }
  }
  const children = [];
  let text = "";
  for (let i = 0; i < el.childNodes.length; i++) {
    const child = el.childNodes[i];
    if (child.nodeType === 1) {
      children.push(domElementToXmlNode(child));
    } else if (child.nodeType === 3 || child.nodeType === 4) {
      text += child.nodeValue || "";
    }
  }
  return {
    tagName: el.tagName,
    localName: el.localName || getLocalName(el.tagName),
    attrs,
    children,
    text
  };
}
function parseXmlFallback(xml) {
  const root = {
    tagName: "__root__",
    localName: "__root__",
    attrs: {},
    children: [],
    text: ""
  };
  const stack = [root];
  const attrRegex = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let cursor = 0;
  while (cursor < xml.length) {
    const lt = xml.indexOf("<", cursor);
    if (lt < 0) {
      const trailing = decodeXmlEntities(xml.slice(cursor));
      if (trailing) stack[stack.length - 1].text += trailing;
      break;
    }
    if (lt > cursor) {
      const textChunk = decodeXmlEntities(xml.slice(cursor, lt));
      if (textChunk) stack[stack.length - 1].text += textChunk;
    }
    if (xml.startsWith("<!--", lt)) {
      const endComment = xml.indexOf("-->", lt + 4);
      cursor = endComment >= 0 ? endComment + 3 : xml.length;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const endCdata = xml.indexOf("]]>", lt + 9);
      if (endCdata >= 0) {
        stack[stack.length - 1].text += xml.slice(lt + 9, endCdata);
        cursor = endCdata + 3;
      } else {
        cursor = xml.length;
      }
      continue;
    }
    if (xml.startsWith("<?", lt) || xml.startsWith("<!", lt)) {
      const endPi = xml.indexOf(">", lt + 2);
      cursor = endPi >= 0 ? endPi + 1 : xml.length;
      continue;
    }
    const gt = xml.indexOf(">", lt + 1);
    if (gt < 0) break;
    const rawTag = xml.slice(lt + 1, gt).trim();
    cursor = gt + 1;
    if (!rawTag) continue;
    if (rawTag.startsWith("/")) {
      const closingName = rawTag.slice(1).trim();
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tagName === closingName || stack[i].localName === getLocalName(closingName)) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const selfClosing = rawTag.endsWith("/");
    const tagBody = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const spaceIdx = tagBody.search(/\s/);
    const tagName = spaceIdx >= 0 ? tagBody.slice(0, spaceIdx) : tagBody;
    const attrStr = spaceIdx >= 0 ? tagBody.slice(spaceIdx + 1) : "";
    const attrs = {};
    attrRegex.lastIndex = 0;
    let m;
    while ((m = attrRegex.exec(attrStr)) !== null) {
      const key = m[1];
      const val = decodeXmlEntities(m[2] ?? m[3] ?? "");
      attrs[key] = val;
      const local = getLocalName(key);
      if (!(local in attrs)) attrs[local] = val;
    }
    const node = {
      tagName,
      localName: getLocalName(tagName),
      attrs,
      children: [],
      text: ""
    };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }
  return root.children[0] || null;
}
function parseXmlDocument(xmlString) {
  if (!xmlString || !xmlString.trim()) return null;
  if (typeof DOMParser !== "undefined") {
    try {
      const doc = new DOMParser().parseFromString(xmlString, "application/xml");
      const parserErrors = doc.getElementsByTagName("parsererror");
      if (parserErrors.length === 0 && doc.documentElement) {
        return domElementToXmlNode(doc.documentElement);
      }
    } catch {
    }
  }
  return parseXmlFallback(xmlString);
}
function findDirectChild(node, localName) {
  return node.children.find((c) => c.localName === localName);
}
function unwrapChildren(children) {
  const out = [];
  for (const child of children) {
    if (child.localName === "AlternateContent") {
      const choice = findDirectChild(child, "Choice") || findDirectChild(child, "Fallback");
      if (choice) {
        out.push(...unwrapChildren(choice.children));
      }
    } else {
      out.push(child);
    }
  }
  return out;
}
function findAllByLocalName(node, localName) {
  const results = [];
  const visit = (current) => {
    for (const child of unwrapChildren(current.children)) {
      if (child.localName === localName) {
        results.push(child);
      }
      visit(child);
    }
  };
  visit(node);
  return results;
}
function collectRunText(node) {
  if (node.localName === "t") {
    return node.text;
  }
  if (node.localName === "br") {
    return "\n";
  }
  if (node.localName === "tab") {
    return " ";
  }
  let out = "";
  for (const child of unwrapChildren(node.children)) {
    if (child.localName === "rPr" || child.localName === "pPr" || child.localName === "endParaRPr") {
      continue;
    }
    out += collectRunText(child);
  }
  return out;
}
function extractParagraphsFromContainer(container, defaultBodyBullets) {
  const paragraphs = findAllByLocalName(container, "p");
  const results = [];
  for (const p of paragraphs) {
    let rawText = "";
    for (const child of unwrapChildren(p.children)) {
      if (child.localName === "pPr" || child.localName === "endParaRPr") continue;
      rawText += collectRunText(child);
    }
    const cleaned = rawText.split("\n").map((line) => line.replace(/[ \t]+/g, " ").trim()).filter(Boolean).join(" ").trim();
    if (!cleaned) continue;
    const pPr = findDirectChild(p, "pPr");
    const buNone = pPr ? Boolean(findDirectChild(pPr, "buNone")) : false;
    const hasExplicitBullet = pPr ? Boolean(findDirectChild(pPr, "buChar") || findDirectChild(pPr, "buAutoNum")) : false;
    const rawLevel = pPr?.attrs.lvl ? Number(pPr.attrs.lvl) : 0;
    const level = Number.isFinite(rawLevel) && rawLevel > 0 ? Math.min(3, Math.round(rawLevel)) : 0;
    const isBullet = !buNone && (hasExplicitBullet || level > 0 || defaultBodyBullets);
    results.push({ text: cleaned, isBullet, level });
  }
  return results;
}
function extractTableLines(tblNode) {
  const lines = [];
  let rawChars = 0;
  const rows = unwrapChildren(tblNode.children).filter((c) => c.localName === "tr");
  for (const row of rows) {
    const cells = unwrapChildren(row.children).filter((c) => c.localName === "tc");
    const rowCells = [];
    for (const cell of cells) {
      const cellParagraphs = extractParagraphsFromContainer(cell, false);
      const cellText = cellParagraphs.map((cp) => cp.text).join(" ").replace(/\|/g, "/").replace(/\s+/g, " ").trim();
      rowCells.push(cellText);
      rawChars += cellText.length;
    }
    if (rowCells.some((c) => c.length > 0)) {
      lines.push(rowCells.join(" | "));
    }
  }
  return { lines, rawChars };
}
function getPlaceholderType(spNode) {
  const nvSpPr = findDirectChild(spNode, "nvSpPr");
  const nvPr = nvSpPr ? findDirectChild(nvSpPr, "nvPr") : void 0;
  const ph = nvPr ? findDirectChild(nvPr, "ph") : void 0;
  return (ph?.attrs.type || "").toLowerCase();
}
var SKIP_PLACEHOLDER_TYPES = /* @__PURE__ */ new Set(["sldnum", "ftr", "dt", "hdr", "sldimg"]);
function parseSlideXmlContent(slideXml, slideNumber, notesXml) {
  const slideRoot = parseXmlDocument(slideXml);
  let explicitTitle = "";
  const bodyLines = [];
  let selectableChars = 0;
  const processShapeTree = (treeNode) => {
    for (const child of unwrapChildren(treeNode.children)) {
      if (child.localName === "grpSp") {
        processShapeTree(child);
        continue;
      }
      if (child.localName === "sp") {
        const phType = getPlaceholderType(child);
        if (SKIP_PLACEHOLDER_TYPES.has(phType)) continue;
        const txBody = findDirectChild(child, "txBody");
        if (!txBody) continue;
        if (phType === "title" || phType === "ctrtitle") {
          const titleParas = extractParagraphsFromContainer(txBody, false);
          const candidateTitle = titleParas.map((p) => p.text).join(" ").trim();
          if (candidateTitle) {
            selectableChars += candidateTitle.length;
            if (!explicitTitle) {
              explicitTitle = candidateTitle;
            } else {
              bodyLines.push(candidateTitle);
            }
          }
          continue;
        }
        const isBodyPh = phType === "body" || phType === "obj" || phType === "subtitle";
        const paras = extractParagraphsFromContainer(txBody, isBodyPh && phType !== "subtitle");
        for (const para of paras) {
          selectableChars += para.text.length;
          if (para.isBullet) {
            const indent = "  ".repeat(para.level);
            bodyLines.push(`${indent}- ${para.text}`);
          } else {
            bodyLines.push(para.text);
          }
        }
        continue;
      }
      if (child.localName === "graphicFrame") {
        const tables = findAllByLocalName(child, "tbl");
        if (tables.length > 0) {
          for (const tbl of tables) {
            const { lines, rawChars } = extractTableLines(tbl);
            selectableChars += rawChars;
            bodyLines.push(...lines);
          }
        } else {
          const fallbackParas = extractParagraphsFromContainer(child, false);
          for (const para of fallbackParas) {
            selectableChars += para.text.length;
            bodyLines.push(para.text);
          }
        }
      }
    }
  };
  if (slideRoot) {
    const cSld = findDirectChild(slideRoot, "cSld");
    const spTree = cSld ? findDirectChild(cSld, "spTree") : void 0;
    if (spTree) {
      processShapeTree(spTree);
    } else {
      const paras = extractParagraphsFromContainer(slideRoot, false);
      for (const para of paras) {
        selectableChars += para.text.length;
        bodyLines.push(para.text);
      }
    }
  }
  let notesText = "";
  if (notesXml) {
    const notesRoot = parseXmlDocument(notesXml);
    if (notesRoot) {
      const notesLines = [];
      const shapes = findAllByLocalName(notesRoot, "sp");
      for (const sp of shapes) {
        const phType = getPlaceholderType(sp);
        if (SKIP_PLACEHOLDER_TYPES.has(phType)) continue;
        const txBody = findDirectChild(sp, "txBody");
        if (!txBody) continue;
        const paras = extractParagraphsFromContainer(txBody, false);
        for (const p of paras) {
          selectableChars += p.text.length;
          notesLines.push(p.text);
        }
      }
      notesText = notesLines.join("\n").trim();
    }
  }
  let resolvedTitle = explicitTitle;
  if (!resolvedTitle && bodyLines.length > 1) {
    const first = bodyLines[0];
    if (!first.startsWith("- ") && !first.includes(" | ") && first.length <= 100) {
      resolvedTitle = first;
      bodyLines.shift();
    }
  }
  const displayTitle = resolvedTitle || "Untitled Slide";
  const sectionLines = [`[Slide ${slideNumber}] ${displayTitle}`];
  if (bodyLines.length > 0) {
    sectionLines.push(bodyLines.join("\n"));
  } else if (!notesText && !explicitTitle) {
    sectionLines.push("[Visual / image slide]");
  }
  if (notesText) {
    sectionLines.push(`Speaker Notes: ${notesText}`);
  }
  return {
    slideNumber,
    title: displayTitle,
    formattedBlock: sectionLines.join("\n"),
    selectableChars
  };
}
function resolveNotesPathFromRels(relsXml) {
  const relsRoot = parseXmlDocument(relsXml);
  if (!relsRoot) return null;
  const relationships = findAllByLocalName(relsRoot, "Relationship");
  for (const rel of relationships) {
    const type = rel.attrs.Type || "";
    const target = rel.attrs.Target || "";
    if (type.toLowerCase().includes("/notesslide") && target) {
      const normalized = target.replace(/\\/g, "/").replace(/^\/+/, "");
      if (normalized.startsWith("../")) {
        return `ppt/${normalized.slice(3)}`;
      }
      if (normalized.startsWith("ppt/")) {
        return normalized;
      }
      return `ppt/slides/${normalized}`;
    }
  }
  return null;
}
async function extractPptxSlidesFromBuffer(buffer, options) {
  if (options?.signal?.aborted) {
    throw new DOMException("Operation aborted", "AbortError");
  }
  const { default: JSZip } = await import("jszip");
  if (options?.signal?.aborted) {
    throw new DOMException("Operation aborted", "AbortError");
  }
  const zip = await JSZip.loadAsync(buffer);
  const slideEntries = [];
  for (const entryPath of Object.keys(zip.files)) {
    const entry = zip.files[entryPath];
    if (entry.dir) continue;
    const match = entryPath.match(/^ppt\/slides\/slide(\d+)\.xml$/i);
    if (match) {
      const num = Number(match[1]);
      if (Number.isFinite(num) && num > 0) {
        slideEntries.push({ num, path: entryPath });
      }
    }
  }
  slideEntries.sort((a, b) => a.num - b.num);
  const slideCount = slideEntries.length;
  options?.onProgress?.(slideCount);
  if (slideCount === 0) {
    const label = options?.fileName || "presentation.pptx";
    return {
      slideCount: 0,
      selectableCharCount: 0,
      warning: IMAGE_HEAVY_PPTX_WARNING,
      contentText: `PowerPoint presentation "${label}" saved in your Private Vault. No slide text layers were found.`
    };
  }
  const slideBlocks = [];
  let selectableCharCount = 0;
  for (const slideEntry of slideEntries) {
    if (options?.signal?.aborted) {
      throw new DOMException("Operation aborted", "AbortError");
    }
    const slideXml = await zip.file(slideEntry.path).async("string");
    let notesXml = null;
    const relsPath = `ppt/slides/_rels/slide${slideEntry.num}.xml.rels`;
    const relsFile = zip.file(relsPath);
    if (relsFile) {
      const relsXml = await relsFile.async("string");
      const targetNotesPath = resolveNotesPathFromRels(relsXml);
      if (targetNotesPath && zip.file(targetNotesPath)) {
        notesXml = await zip.file(targetNotesPath).async("string");
      }
    }
    if (!notesXml) {
      const fallbackNotesFile = zip.file(`ppt/notesSlides/notesSlide${slideEntry.num}.xml`);
      if (fallbackNotesFile) {
        notesXml = await fallbackNotesFile.async("string");
      }
    }
    const parsed = parseSlideXmlContent(slideXml, slideEntry.num, notesXml);
    selectableCharCount += parsed.selectableChars;
    slideBlocks.push(parsed.formattedBlock);
  }
  const cleanedBlocks = stripDuplicateHeadersAndFooters(slideBlocks);
  const joinedSlides = normalizeExtractedText(cleanedBlocks.join("\n\n"));
  if (selectableCharCount < MIN_SELECTABLE_PPTX_CHARS) {
    const label = options?.fileName || "presentation.pptx";
    const header = `PowerPoint presentation "${label}" (${slideCount} ${slideCount === 1 ? "slide" : "slides"}) saved in your Private Vault.
${IMAGE_HEAVY_PPTX_WARNING}`;
    const combined = joinedSlides ? `${header}

${joinedSlides}` : header;
    return {
      slideCount,
      selectableCharCount,
      warning: IMAGE_HEAVY_PPTX_WARNING,
      contentText: combined.slice(0, MAX_EXTRACTED_CHARS).trim()
    };
  }
  if (joinedSlides.length > MAX_EXTRACTED_CHARS) {
    const suffix = `

[Truncated after 60,000 characters \u2014 ${slideCount} ${slideCount === 1 ? "slide" : "slides"} total]`;
    const sliced = joinedSlides.slice(0, MAX_EXTRACTED_CHARS - suffix.length).trimEnd();
    return {
      slideCount,
      selectableCharCount,
      contentText: `${sliced}${suffix}`
    };
  }
  return {
    slideCount,
    selectableCharCount,
    contentText: joinedSlides.trim()
  };
}

// server/createApiApp.ts
function getGenAIClient() {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured in server environment.");
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build"
      }
    }
  });
}
var modelCooldownUntil = /* @__PURE__ */ new Map();
function isRateLimitError(error) {
  const raw = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return raw.includes("429") || raw.includes("resource_exhausted") || raw.includes("rate limit");
}
function isTimeoutOrAbortError(error) {
  const name = error instanceof Error ? error.name.toLowerCase() : "";
  const raw = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return name === "aborterror" || raw.includes("aborted") || raw.includes("timeout") || raw.includes("timed out");
}
function isModelNotFoundError(error) {
  const raw = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return raw.includes("404") || raw.includes("not_found");
}
function isRetryableQuotaOrDemandError(error) {
  const raw = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return isTimeoutOrAbortError(error) || raw.includes("503") || raw.includes("unavailable") || raw.includes("high demand") || raw.includes("429") || raw.includes("resource_exhausted") || raw.includes("rate limit") || raw.includes("502") || raw.includes("504") || raw.includes("econnreset") || raw.includes("fetch failed");
}
function isModelConfigFallbackError(error) {
  const raw = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return (raw.includes("thinking") || raw.includes("budget") || raw.includes("config")) && raw.includes("400") || raw.includes("400") && raw.includes("invalid_argument");
}
function markModelCooldown(model, error) {
  if (isRateLimitError(error)) {
    modelCooldownUntil.set(model, Date.now() + 6e4);
  } else if (isRetryableQuotaOrDemandError(error)) {
    modelCooldownUntil.set(model, Date.now() + 25e3);
  }
}
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
async function runWithGeminiRetryAndFallback(operation, onRetryStatus, modelChain = FAST_MODEL_CHAIN, shouldAbortRetry, options) {
  const startedAt = Date.now();
  const attemptTimeoutMs = options?.attemptTimeoutMs ?? 15e3;
  const totalBudgetMs = options?.totalBudgetMs ?? 3e4;
  let lastError;
  const invokeModel = async (model, disableThinking) => {
    const controller = new AbortController();
    let timedOut = false;
    const remainingBudget = Math.max(4e3, totalBudgetMs - (Date.now() - startedAt));
    const effectiveTimeout = Math.min(attemptTimeoutMs, remainingBudget);
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, effectiveTimeout);
    const clearAttemptTimeout = () => {
      clearTimeout(timer);
    };
    try {
      const result = await operation(model, disableThinking, controller.signal, clearAttemptTimeout);
      modelCooldownUntil.delete(model);
      return result;
    } catch (err) {
      if (timedOut) {
        const timeoutErr = new Error(
          `504 AI model "${model}" timed out after ${Math.round(effectiveTimeout / 1e3)}s.`
        );
        markModelCooldown(model, timeoutErr);
        throw timeoutErr;
      }
      markModelCooldown(model, err);
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };
  const now = Date.now();
  const readyModels = modelChain.filter((m) => (modelCooldownUntil.get(m) ?? 0) <= now);
  const coolingModels = modelChain.filter((m) => (modelCooldownUntil.get(m) ?? 0) > now);
  const orderedChain = [...readyModels, ...coolingModels];
  for (let i = 0; i < orderedChain.length; i++) {
    if (shouldAbortRetry?.() || Date.now() - startedAt >= totalBudgetMs) break;
    const model = orderedChain[i];
    try {
      return await invokeModel(model, false);
    } catch (err) {
      lastError = err;
      if (shouldAbortRetry?.()) {
        throw err;
      }
      if (isModelConfigFallbackError(err)) {
        try {
          return await invokeModel(model, true);
        } catch (retryNoThinkingErr) {
          lastError = retryNoThinkingErr;
          if (shouldAbortRetry?.()) {
            throw retryNoThinkingErr;
          }
          const canContinueAfterConfigRetry = isModelNotFoundError(retryNoThinkingErr) || isRetryableQuotaOrDemandError(retryNoThinkingErr) || isModelConfigFallbackError(retryNoThinkingErr);
          if (!canContinueAfterConfigRetry) {
            throw retryNoThinkingErr;
          }
          continue;
        }
      }
      const canFallback = isModelNotFoundError(err) || isRetryableQuotaOrDemandError(err);
      if (!canFallback) {
        throw err;
      }
      if (i < orderedChain.length - 1 && isRetryableQuotaOrDemandError(err)) {
        onRetryStatus?.("Switching to fast AI backup...");
      }
    }
  }
  const maxRetries = Math.min(1, BACKOFF_BASE_DELAYS_MS.length);
  for (let retryIndex = 0; retryIndex < maxRetries; retryIndex++) {
    if (shouldAbortRetry?.() || Date.now() - startedAt > totalBudgetMs - 7500) break;
    const waitMs = Math.min(1500, computeJitteredBackoffMs(retryIndex));
    onRetryStatus?.("Reconnecting to KlasVault AI...");
    await sleep(waitMs);
    for (const model of orderedChain) {
      if (shouldAbortRetry?.() || Date.now() - startedAt >= totalBudgetMs) break;
      try {
        return await invokeModel(model, false);
      } catch (err) {
        lastError = err;
        if (shouldAbortRetry?.()) {
          throw err;
        }
        if (isModelConfigFallbackError(err)) {
          try {
            return await invokeModel(model, true);
          } catch (retryNoThinkingErr) {
            lastError = retryNoThinkingErr;
            if (shouldAbortRetry?.()) {
              throw retryNoThinkingErr;
            }
            continue;
          }
        }
        const canFallback = isModelNotFoundError(err) || isRetryableQuotaOrDemandError(err);
        if (!canFallback) {
          throw err;
        }
      }
    }
  }
  throw lastError;
}
function formatGeminiError(error) {
  const raw = error instanceof Error ? error.message : String(error);
  const lower = raw.toLowerCase();
  if (lower.includes("gemini_api_key is not configured")) {
    return {
      status: 503,
      code: "AI_NOT_CONFIGURED",
      message: "AI tutor service is not configured on the server. Add GEMINI_API_KEY in server environment settings."
    };
  }
  if (lower.includes("api_key_invalid") || lower.includes("api key not valid")) {
    return {
      status: 400,
      code: "API_KEY_INVALID",
      message: "AI service key is invalid. Please contact the KlasVault team."
    };
  }
  if (lower.includes("400") || lower.includes("invalid_argument")) {
    return {
      status: 400,
      code: "INVALID_ARGUMENT",
      message: "Unsupported request or file payload. Please try a smaller file or plain text."
    };
  }
  if (lower.includes("permission_denied") || lower.includes("403")) {
    return {
      status: 403,
      code: "PERMISSION_DENIED",
      message: "AI service permission denied. Please verify server credentials."
    };
  }
  if (lower.includes("504") || isTimeoutOrAbortError(error)) {
    return {
      status: 504,
      code: "AI_TIMEOUT",
      message: "KlasVault AI took too long to respond. Please tap Retry for a fresh fast response."
    };
  }
  if (lower.includes("resource_exhausted") || lower.includes("429") || lower.includes("rate limit")) {
    return {
      status: 429,
      code: "RATE_LIMIT_EXCEEDED",
      message: "KlasVault AI is handling high traffic right now. Please wait a few seconds and retry."
    };
  }
  if (lower.includes("503") || lower.includes("unavailable") || lower.includes("high demand")) {
    return {
      status: 503,
      code: "SERVICE_UNAVAILABLE",
      message: "KlasVault AI is temporarily busy. Please tap Retry in a moment."
    };
  }
  if (lower.includes("not_found") || lower.includes("404")) {
    return {
      status: 404,
      code: "MODEL_NOT_FOUND",
      message: "The AI tutor model is temporarily unavailable. Please retry."
    };
  }
  return {
    status: 500,
    code: "INTERNAL_ERROR",
    message: "Unexpected error while contacting KlasVault AI. Please retry."
  };
}
function parseGeminiJson(rawText, contextLabel) {
  const cleaned = (rawText ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  if (!cleaned) {
    throw new Error(`503 Empty response from AI while generating ${contextLabel}. Please retry.`);
  }
  try {
    return JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
      } catch {
      }
    }
    throw new Error(
      `503 AI response format was incomplete while generating ${contextLabel}. Please retry.`
    );
  }
}
function evaluateSafeMathFormula(rawExpr) {
  try {
    const normalized = rawExpr.replace(/×/g, "*").replace(/÷/g, "/").replace(/−/g, "-").replace(/π/g, "pi").replace(/,/g, "").replace(/√\(/g, "sqrt(").replace(/√(\d+(\.\d+)?)/g, "sqrt($1)").trim();
    if (!normalized || normalized.length > 400) return null;
    const tokens = [];
    let i = 0;
    while (i < normalized.length) {
      const ch = normalized[i];
      if (/\s/.test(ch)) {
        i++;
        continue;
      }
      if (/\d|\./.test(ch)) {
        let numStr = "";
        let dots = 0;
        while (i < normalized.length && /[\d.]/.test(normalized[i])) {
          if (normalized[i] === ".") dots++;
          if (dots > 1) return null;
          numStr += normalized[i++];
        }
        const n = Number(numStr);
        if (!Number.isFinite(n)) return null;
        tokens.push({ type: "num", value: n });
        continue;
      }
      if (/[a-zA-Z]/.test(ch)) {
        let id = "";
        while (i < normalized.length && /[a-zA-Z]/.test(normalized[i])) {
          id += normalized[i++].toLowerCase();
        }
        tokens.push({ type: "id", value: id });
        continue;
      }
      if (ch === "(") {
        tokens.push({ type: "lparen" });
        i++;
        continue;
      }
      if (ch === ")") {
        tokens.push({ type: "rparen" });
        i++;
        continue;
      }
      if ("+-*/^%".includes(ch)) {
        tokens.push({ type: "op", value: ch });
        i++;
        continue;
      }
      return null;
    }
    const expanded = [];
    const startsVal = (t) => t.type === "num" || t.type === "id" || t.type === "lparen";
    const endsVal = (t) => t.type === "num" || t.type === "rparen" || t.type === "id" && (t.value === "pi" || t.value === "e") || t.type === "op" && t.value === "%";
    for (const curr of tokens) {
      const prev = expanded[expanded.length - 1];
      if (prev && endsVal(prev) && startsVal(curr)) {
        expanded.push({ type: "op", value: "*" });
      }
      expanded.push(curr);
    }
    let pos = 0;
    const peek = () => expanded[pos];
    const consume = () => expanded[pos++];
    const parseExpr = () => {
      let left = parseTerm();
      while (peek()?.type === "op" && (peek().value === "+" || peek().value === "-")) {
        const op = consume().value;
        const right = parseTerm();
        left = op === "+" ? left + right : left - right;
      }
      return left;
    };
    const parseTerm = () => {
      let left = parsePow();
      while (peek()?.type === "op" && (peek().value === "*" || peek().value === "/")) {
        const op = consume().value;
        const right = parsePow();
        if (op === "*") left *= right;
        else {
          if (right === 0) throw new Error("div0");
          left /= right;
        }
      }
      return left;
    };
    const parsePow = () => {
      let base = parseUnary();
      if (peek()?.type === "op" && peek().value === "^") {
        consume();
        base = Math.pow(base, parsePow());
      }
      return base;
    };
    const parseUnary = () => {
      if (peek()?.type === "op") {
        const op = peek().value;
        if (op === "+" || op === "-") {
          consume();
          const v = parseUnary();
          return op === "-" ? -v : v;
        }
      }
      return parsePostfix();
    };
    const parsePostfix = () => {
      let v = parsePrimary();
      while (peek()?.type === "op" && peek().value === "%") {
        consume();
        v /= 100;
      }
      return v;
    };
    const parsePrimary = () => {
      const t = peek();
      if (!t) throw new Error("eof");
      if (t.type === "num") {
        consume();
        return t.value;
      }
      if (t.type === "id") {
        consume();
        if (t.value === "pi") return Math.PI;
        if (t.value === "e") return Math.E;
        if (peek()?.type !== "lparen") throw new Error("fn");
        consume();
        const arg = parseExpr();
        if (peek()?.type !== "rparen") throw new Error("rparen");
        consume();
        switch (t.value) {
          case "sqrt":
            return Math.sqrt(arg);
          case "abs":
            return Math.abs(arg);
          case "log":
            return Math.log10(arg);
          case "ln":
            return Math.log(arg);
          case "sin":
            return Math.sin(arg);
          case "cos":
            return Math.cos(arg);
          case "tan":
            return Math.tan(arg);
          default:
            throw new Error("unsupported");
        }
      }
      if (t.type === "lparen") {
        consume();
        const v = parseExpr();
        if (peek()?.type !== "rparen") throw new Error("rparen");
        consume();
        return v;
      }
      throw new Error("unexpected");
    };
    const result = parseExpr();
    if (pos !== expanded.length || !Number.isFinite(result)) return null;
    return result;
  } catch {
    return null;
  }
}
function formatVerifiedNumber(val, isCurrency) {
  const decimals = isCurrency ? 2 : Math.abs(val) < 10 ? 4 : 2;
  const rounded = Number(val.toFixed(decimals));
  return rounded.toLocaleString("en-US", {
    minimumFractionDigits: isCurrency ? 2 : 0,
    maximumFractionDigits: decimals
  });
}
async function extractDocxTextFromBase64(base64Data) {
  try {
    const buf = Buffer.from(base64Data, "base64");
    if (buf.length < 30 || buf.length > 20 * 1024 * 1024) return "";
    try {
      const mammothResult = await mammoth.extractRawText({ buffer: buf });
      const cleaned = (mammothResult.value || "").replace(/\n{3,}/g, "\n\n").trim();
      if (cleaned) return cleaned;
    } catch {
    }
    return await extractDocxTextFromZipBuffer(buf);
  } catch {
    return "";
  }
}
async function extractPptxTextFromBase64(base64Data, fileName) {
  try {
    const buf = Buffer.from(base64Data, "base64");
    if (buf.length < 30 || buf.length > 20 * 1024 * 1024) return "";
    const parsed = await extractPptxSlidesFromBuffer(buf, { fileName });
    return parsed.contentText;
  } catch {
    return "";
  }
}
var SERVER_MIME_BY_EXTENSION = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ppt: "application/vnd.ms-powerpoint",
  txt: "text/plain",
  log: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif"
};
function inferServerMimeType(fileName, rawMime) {
  const trimmed = (rawMime || "").trim();
  if (trimmed && trimmed !== "application/octet-stream") {
    return trimmed;
  }
  const ext = fileName.split(".").pop()?.toLowerCase() || "";
  return SERVER_MIME_BY_EXTENSION[ext] || "application/octet-stream";
}
var INLINE_BASE64_THRESHOLD = 185e5;
async function buildGeminiBinaryPart(mimeType, base64Data, fileName) {
  if (base64Data.length <= INLINE_BASE64_THRESHOLD) {
    return {
      inlineData: {
        mimeType,
        data: base64Data
      }
    };
  }
  const ai = getGenAIClient();
  const bytes = Buffer.from(base64Data, "base64");
  const blob = new Blob([bytes], { type: mimeType });
  const uploaded = await ai.files.upload({
    file: blob,
    config: {
      mimeType,
      displayName: (fileName || "lecture-file").slice(0, 120)
    }
  });
  if (!uploaded.uri) {
    throw new Error("Failed to obtain uploaded Gemini file URI.");
  }
  return {
    fileData: {
      fileUri: uploaded.uri,
      mimeType: uploaded.mimeType || mimeType
    }
  };
}
var CHAT_CONTEXT_CACHE_MAX_SESSIONS = 150;
var CHAT_CONTEXT_CACHE_TTL_MS = 2 * 60 * 60 * 1e3;
var chatContextCache = /* @__PURE__ */ new Map();
function pruneChatContextCache() {
  const now = Date.now();
  for (const [key, entry] of chatContextCache.entries()) {
    if (now - entry.updatedAt > CHAT_CONTEXT_CACHE_TTL_MS) {
      chatContextCache.delete(key);
    }
  }
  while (chatContextCache.size > CHAT_CONTEXT_CACHE_MAX_SESSIONS) {
    const oldestKey = chatContextCache.keys().next().value;
    if (!oldestKey) break;
    chatContextCache.delete(oldestKey);
  }
}
async function buildSingleAttachmentParts(att, perNoteCharLimit) {
  const parts = [];
  const resolvedMime = inferServerMimeType(att.fileName || "", att.mimeType);
  const lowerName = (att.fileName || "").toLowerCase();
  const isDocx = resolvedMime.includes("wordprocessingml") || lowerName.endsWith(".docx");
  const isPptx = resolvedMime.includes("presentationml") || lowerName.endsWith(".pptx");
  const header = `[Attached Lecture Note: "${att.title}" | Course: ${att.courseCode || "General"} | File: ${att.fileName}]`;
  if (att.contentText && att.contentText.trim()) {
    parts.push({
      text: `${header}

${att.contentText.slice(0, perNoteCharLimit)}`
    });
  } else if (att.base64Data && att.base64Data.trim()) {
    if (isDocx) {
      const docxText = await extractDocxTextFromBase64(att.base64Data);
      if (docxText) {
        parts.push({
          text: `${header}

${docxText.slice(0, perNoteCharLimit)}`
        });
      } else {
        parts.push({
          text: `${header}

[Note: This Word document could not be parsed automatically because its internal XML was unreadable or password-protected.]`
        });
      }
      return parts;
    }
    if (isPptx) {
      const pptxText = await extractPptxTextFromBase64(att.base64Data, att.fileName);
      if (pptxText) {
        parts.push({
          text: `${header}

${pptxText.slice(0, perNoteCharLimit)}`
        });
      } else {
        parts.push({
          text: `${header}

[${IMAGE_HEAVY_PPTX_WARNING}]`
        });
      }
      return parts;
    }
    if (resolvedMime === "application/octet-stream") {
      try {
        const decoded = Buffer.from(att.base64Data, "base64").toString("utf8").trim();
        if (decoded) {
          parts.push({
            text: `${header}

${decoded.slice(0, perNoteCharLimit)}`
          });
          return parts;
        }
      } catch {
      }
    }
    const safeBinaryMime = resolvedMime === "application/octet-stream" ? "application/pdf" : resolvedMime;
    parts.push({ text: header });
    parts.push(await buildGeminiBinaryPart(safeBinaryMime, att.base64Data, att.fileName));
  } else {
    parts.push({ text: header });
  }
  return parts;
}
async function resolveChatAttachmentParts(sessionId, attachments) {
  pruneChatContextCache();
  const perNoteCharLimit = Math.max(
    8e3,
    Math.min(45e3, Math.floor(14e4 / Math.max(1, attachments.length)))
  );
  const cleanSessionId = typeof sessionId === "string" && sessionId.trim() ? sessionId.trim().slice(0, 128) : "";
  let sessionEntry = cleanSessionId ? chatContextCache.get(cleanSessionId) : void 0;
  if (sessionEntry && Date.now() - sessionEntry.updatedAt > CHAT_CONTEXT_CACHE_TTL_MS) {
    chatContextCache.delete(cleanSessionId);
    sessionEntry = void 0;
  }
  const allParts = [];
  const missingIds = [];
  const cachedAttachmentIds = [];
  for (const att of attachments) {
    if (att.cached) {
      const cached = sessionEntry?.attachments.get(att.id);
      const signatureMatches = !att.signature || cached && cached.signature === att.signature;
      if (cached && signatureMatches) {
        allParts.push(...cached.parts);
        cachedAttachmentIds.push(att.id);
      } else {
        missingIds.push(att.id);
      }
      continue;
    }
    const builtParts = await buildSingleAttachmentParts(att, perNoteCharLimit);
    allParts.push(...builtParts);
    if (cleanSessionId && (att.contentText?.trim() || att.base64Data?.trim())) {
      if (!sessionEntry) {
        sessionEntry = { updatedAt: Date.now(), attachments: /* @__PURE__ */ new Map() };
        chatContextCache.set(cleanSessionId, sessionEntry);
      } else {
        sessionEntry.updatedAt = Date.now();
      }
      const sig = att.signature || `${att.id}:${att.fileName}:${att.contentText?.length || 0}:${att.base64Data?.length || 0}`;
      sessionEntry.attachments.set(att.id, {
        signature: sig,
        parts: builtParts
      });
      cachedAttachmentIds.push(att.id);
    }
  }
  return { parts: allParts, missingIds, cachedAttachmentIds };
}
async function buildSingleNoteParts(note, promptText) {
  const fileName = (note.fileName || "note.txt").slice(0, 200);
  const mimeType = inferServerMimeType(fileName, note.mimeType).slice(0, 150);
  const lowerName = fileName.toLowerCase();
  const isDocx = mimeType.includes("wordprocessingml") || lowerName.endsWith(".docx");
  const isPptx = mimeType.includes("presentationml") || lowerName.endsWith(".pptx");
  let resolvedText = (note.contentText || "").trim();
  if (!resolvedText && isDocx && note.base64Data) {
    resolvedText = await extractDocxTextFromBase64(note.base64Data);
  } else if (!resolvedText && isPptx && note.base64Data) {
    resolvedText = await extractPptxTextFromBase64(note.base64Data, fileName);
  }
  if (resolvedText) {
    return [
      {
        text: `${promptText}

[Course: ${note.courseCode || "General"} | Lecture: "${note.title || fileName}"]

--- LECTURE CONTENT ---
${resolvedText.slice(0, 85e3)}`
      }
    ];
  }
  if (!isDocx && !isPptx && note.base64Data && note.base64Data.trim()) {
    const safeMime = mimeType === "application/octet-stream" ? "application/pdf" : mimeType;
    return [
      await buildGeminiBinaryPart(safeMime, note.base64Data, fileName),
      {
        text: `${promptText}

[Course: ${note.courseCode || "General"} | Lecture: "${note.title || fileName}"]`
      }
    ];
  }
  return [
    {
      text: `${promptText}

[Course: ${note.courseCode || "General"} | Lecture: "${note.title || fileName}"]`
    }
  ];
}
function createApiApp() {
  const app = express();
  app.set("trust proxy", 1);
  app.use(createSecurityHeadersMiddleware());
  app.use(
    compression({
      filter: (req, res) => {
        if (req.path === "/api/chat") return false;
        return compression.filter(req, res);
      }
    })
  );
  app.use("/api", createCorsMiddleware());
  const aiRateLimiter = createAiRateLimiter();
  const submissionRateLimiter = createSubmissionRateLimiter();
  app.use(
    [
      "/api/extract",
      "/api/study-pack",
      "/api/quiz",
      "/api/quant-lab",
      "/api/solve-math",
      "/api/study-plan",
      "/api/chat",
      "/api/submissions",
      "/api/feedback"
    ],
    verifyApiAuthMiddleware
  );
  app.use(
    [
      "/api/extract",
      "/api/study-pack",
      "/api/quiz",
      "/api/quant-lab",
      "/api/solve-math",
      "/api/study-plan",
      "/api/chat"
    ],
    aiRateLimiter
  );
  const parseSmallJson = express.json({ limit: "2mb" });
  const parseMediumJson = express.json({ limit: "6mb" });
  const parseUploadJson = express.json({ limit: "22mb" });
  app.use((req, res, next) => {
    if (req.path === "/api/extract" || req.path === "/api/study-pack" || req.path === "/api/chat") {
      parseUploadJson(req, res, next);
    } else if (req.path === "/api/quiz" || req.path === "/api/quant-lab" || req.path === "/api/solve-math") {
      parseMediumJson(req, res, next);
    } else {
      parseSmallJson(req, res, next);
    }
  });
  app.get("/api/health", (_req, res) => {
    const mem = process.memoryUsage();
    res.json({
      ok: true,
      aiConfigured: Boolean((process.env.GEMINI_API_KEY || "").trim()),
      uptimeSec: Math.round(process.uptime()),
      heapUsedMb: Math.round(mem.heapUsed / (1024 * 1024))
    });
  });
  app.post("/api/extract", async (req, res) => {
    let clientClosed = false;
    res.on("close", () => {
      if (!res.writableFinished) clientClosed = true;
    });
    try {
      const body = req.body;
      const fileName = (body.fileName || "Lecture Note").slice(0, 200);
      const mimeType = inferServerMimeType(fileName, body.mimeType).slice(0, 150);
      const customTitle = typeof body.title === "string" ? body.title.trim() : "";
      const contentText = typeof body.contentText === "string" ? body.contentText : "";
      const base64Data = typeof body.base64Data === "string" ? body.base64Data : "";
      if (!contentText.trim() && !base64Data.trim()) {
        res.status(400).json({ error: "Uploaded file payload is empty." });
        return;
      }
      const lowerName = fileName.toLowerCase();
      const isDocx = mimeType.includes("wordprocessingml") || lowerName.endsWith(".docx");
      const isPptx = mimeType.includes("presentationml") || lowerName.endsWith(".pptx");
      let resolvedText = contentText.trim();
      if (!resolvedText && isDocx && base64Data.trim()) {
        resolvedText = await extractDocxTextFromBase64(base64Data);
      } else if (!resolvedText && isPptx && base64Data.trim()) {
        resolvedText = await extractPptxTextFromBase64(base64Data, fileName);
      }
      const fallbackTitle = customTitle || fileName.replace(/\.[^/.]+$/, "").trim() || "Lecture Note";
      if (isDocx && !resolvedText) {
        res.json({
          title: fallbackTitle.slice(0, 160),
          topics: [],
          contentText: "Word document saved in your private Vault. No plain XML text could be extracted automatically (the file may be scanned or password-protected)."
        });
        return;
      }
      if (isPptx && !resolvedText) {
        res.json({
          title: fallbackTitle.slice(0, 160),
          topics: [],
          contentText: `PowerPoint presentation "${fileName}" saved in your Private Vault. ${IMAGE_HEAVY_PPTX_WARNING}`
        });
        return;
      }
      let extractedTitle = fallbackTitle;
      let topics = [];
      let extractedBody = resolvedText.slice(0, 6e4);
      if (resolvedText) {
        try {
          const ai = getGenAIClient();
          const metadataPrompt = [
            `Analyze this university lecture note "${fileName}" and generate metadata.`,
            "Return clean JSON with:",
            "- title: A concise, descriptive lecture note title (<= 140 chars).",
            "- topics: 3 to 4 concise topic tags (no # prefix, each <= 32 chars).",
            "",
            "--- LECTURE EXCERPT ---",
            resolvedText.slice(0, 16e3)
          ].join("\n");
          const response = await runWithGeminiRetryAndFallback(
            (model, disableThinking, attemptSignal) => ai.models.generateContent({
              model,
              contents: metadataPrompt,
              config: {
                abortSignal: attemptSignal,
                thinkingConfig: disableThinking ? void 0 : buildThinkingConfig(model, "low"),
                systemInstruction: "Generate an accurate, concise lecture title and 3-4 topic tags.",
                responseMimeType: "application/json",
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    topics: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING }
                    }
                  },
                  required: ["title", "topics"]
                }
              }
            }),
            void 0,
            FAST_LITE_FIRST_CHAIN,
            () => clientClosed,
            { attemptTimeoutMs: 1e4, totalBudgetMs: 18e3 }
          );
          const parsed = parseGeminiJson(response.text, "note metadata");
          extractedTitle = customTitle || (typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim() : fallbackTitle);
          topics = Array.isArray(parsed.topics) ? parsed.topics.filter((t) => typeof t === "string" && t.trim().length > 0).map((t) => t.trim().replace(/^#/, "").slice(0, 40)).slice(0, 8) : [];
        } catch {
        }
      } else {
        const ai = getGenAIClient();
        const safeInlineMime = mimeType === "application/octet-stream" ? "application/pdf" : mimeType;
        const prompt = [
          `Inspect the uploaded lecture note "${fileName}" (${safeInlineMime}).`,
          "Return clean JSON with:",
          "- title: A concise, descriptive lecture note title (<= 140 chars).",
          "- topics: 3 to 4 concise topic tags (no # prefix, each <= 32 chars).",
          "- contentText: Faithful, cleanly formatted readable transcription of the lecture content (headings, bullet lists, formulas preserved, up to 35,000 chars)."
        ].join("\n");
        const binaryPart = await buildGeminiBinaryPart(safeInlineMime, base64Data, fileName);
        const parts = [binaryPart, { text: prompt }];
        const response = await runWithGeminiRetryAndFallback(
          (model, disableThinking, attemptSignal) => ai.models.generateContent({
            model,
            contents: { parts },
            config: {
              abortSignal: attemptSignal,
              thinkingConfig: disableThinking ? void 0 : buildThinkingConfig(model, "low"),
              systemInstruction: "Transcribe and index university lecture files accurately without omitting formulas, definitions, or examples.",
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  topics: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING }
                  },
                  contentText: { type: Type.STRING }
                },
                required: ["title", "topics", "contentText"]
              }
            }
          }),
          void 0,
          FAST_MODEL_CHAIN,
          () => clientClosed,
          { attemptTimeoutMs: 18e3, totalBudgetMs: 32e3 }
        );
        const parsed = parseGeminiJson(response.text, "note transcription");
        extractedTitle = customTitle || (typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim() : fallbackTitle);
        topics = Array.isArray(parsed.topics) ? parsed.topics.filter((t) => typeof t === "string" && t.trim().length > 0).map((t) => t.trim().replace(/^#/, "").slice(0, 40)).slice(0, 8) : [];
        extractedBody = typeof parsed.contentText === "string" && parsed.contentText.trim() ? parsed.contentText.trim().slice(0, 6e4) : "";
      }
      res.json({
        title: extractedTitle.slice(0, 160),
        topics,
        contentText: extractedBody
      });
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });
  app.post("/api/study-pack", async (req, res) => {
    let clientClosed = false;
    res.on("close", () => {
      if (!res.writableFinished) clientClosed = true;
    });
    try {
      const body = req.body;
      const fileName = (body.fileName || "Lecture Handout").slice(0, 200);
      const mimeType = inferServerMimeType(fileName, body.mimeType).slice(0, 150);
      const customTitle = typeof body.title === "string" ? body.title.trim() : "";
      const courseCode = typeof body.courseCode === "string" && body.courseCode.trim() ? body.courseCode.trim().toUpperCase().slice(0, 32) : "GENERAL";
      const contentText = typeof body.contentText === "string" ? body.contentText : "";
      const base64Data = typeof body.base64Data === "string" ? body.base64Data : "";
      if (!contentText.trim() && !base64Data.trim()) {
        res.status(400).json({ error: "Uploaded handout payload is empty." });
        return;
      }
      const lowerName = fileName.toLowerCase();
      const isDocx = mimeType.includes("wordprocessingml") || lowerName.endsWith(".docx");
      const isPptx = mimeType.includes("presentationml") || lowerName.endsWith(".pptx");
      let resolvedText = contentText.trim();
      if (!resolvedText && isDocx && base64Data.trim()) {
        resolvedText = await extractDocxTextFromBase64(base64Data);
      } else if (!resolvedText && isPptx && base64Data.trim()) {
        resolvedText = await extractPptxTextFromBase64(base64Data, fileName);
      }
      const fallbackTitle = customTitle || fileName.replace(/\.[^/.]+$/, "").trim() || "Lecture Handout";
      if ((isDocx || isPptx) && !resolvedText) {
        res.status(422).json({
          error: isPptx ? `No selectable text found inside "${fileName}". Export it as PDF so visual slides can be analyzed.` : `Could not extract text from "${fileName}". Try exporting as PDF or removing password protection.`,
          code: "UNREADABLE_HANDOUT"
        });
        return;
      }
      const ai = getGenAIClient();
      const safeInlineMime = mimeType === "application/octet-stream" ? "application/pdf" : mimeType;
      const instructions = [
        `Analyze the university lecture handout "${fileName}" (Course: ${courseCode}).`,
        "Adapt intelligently to the exact academic level and discipline of the uploaded handout across ALL university levels (100L foundation, 200L\u2013400L core, 500L honours/engineering/law, or postgraduate \u2014 covering Sciences, Engineering, Medicine, Law, Arts, Humanities, Economics, Finance, Accounting, and Management Sciences).",
        "Notice the handout may include page or slide markers like [Page N] or [Slide N]. Cite exact page or slide numbers wherever present.",
        "Return clean JSON matching these strict university exam standards:",
        "- title: Concise lecture handout title (<= 140 chars).",
        "- topics: 3 to 5 concise exam topic tags (no # prefix, each <= 32 chars).",
        '- examBreakdown: High-signal Test-on-Test Survival guide in Markdown using EXACTLY these three sections: "## Core Concepts", "## Key Formulas & Definitions", and "## Common Exam Traps".',
        '  * Inside "## Core Concepts": focus on testable principles, causal mechanisms, legal/theoretical rules, and lecturer-emphasized distinctions with exact [Page N] or [Slide N] citations.',
        '  * Inside "## Key Formulas & Definitions": state exact definitions/theorems lecturers grade word-for-word, list every key formula with variable definitions and units, AND include at least one complete worked step-by-step calculation when quantitative methods appear in the handout.',
        '  * Inside "## Common Exam Traps": highlight classic test trick questions (e.g., sign errors, boundary conditions, exception clauses, unit mismatches, conflated concepts) citing exact [Page N] or [Slide N] markers.',
        "  * Use clean Unicode math notation (\xD7, \xF7, \u2212, \xB2, \u221A, \u2265, \u2264) and NEVER output raw $ LaTeX.",
        resolvedText ? "" : "- transcribedText: Cleanly formatted readable transcription of the key lecture content from the uploaded whiteboard/image (up to 25,000 chars).",
        "- flashcards: Generate between 8 and 12 concise active-recall flashcards (aim for 10). Focus on exact graded definitions, worked formula steps, mechanisms, and edge-case traps\u2014avoid shallow trivia.",
        "- questions: Generate EXACTLY 5 complex, multi-step university exam-difficulty MCQs (EVERY single question Q1 through Q5 must be genuinely challenging \u2014 zero easy 1-step recall). Question-by-question structure:",
        "  * Q1: Multi-step numerical computation OR formal multi-condition rule evaluation.",
        "  * Q2: Real-world or laboratory/legal/financial scenario analysis with competing variables and an embedded distractor.",
        "  * Q3: Edge-case / exception trap (testing where a textbook formula, theorem, or principle breaks down or flips sign).",
        "  * Q4: Comparative synthesis combining two or more concepts/sections from the handout (e.g., trade-off, mechanism comparison, or sequential deduction).",
        "  * Q5: Integrative mastery problem requiring careful elimination of plausible university exam traps.",
        '  * Every question MUST include: id ("q1".."q5"), clear exam stem, options (exactly 4 plausible, distinct choices engineered from real calculation slips or conceptual misconceptions), correctIndex (0-3), exact sourceRef ("Slide N" / "Page N"), and explanation (3-4 sentences detailing BOTH the exact step-by-step proof/calculation for why the correct option holds AND specifically why EACH of the other 3 distractors fails as a trap).'
      ].filter(Boolean).join("\n");
      const parts = resolvedText ? [
        {
          text: `${instructions}

--- HANDOUT CONTENT ---
${resolvedText.slice(0, 65e3)}`
        }
      ] : [
        await buildGeminiBinaryPart(safeInlineMime, base64Data, fileName),
        { text: instructions }
      ];
      const schemaProps = {
        title: { type: Type.STRING },
        topics: {
          type: Type.ARRAY,
          items: { type: Type.STRING }
        },
        examBreakdown: { type: Type.STRING },
        flashcards: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              front: { type: Type.STRING },
              back: { type: Type.STRING }
            },
            required: ["front", "back"]
          }
        },
        questions: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              question: { type: Type.STRING },
              options: {
                type: Type.ARRAY,
                items: { type: Type.STRING }
              },
              correctIndex: { type: Type.INTEGER },
              sourceRef: { type: Type.STRING },
              explanation: { type: Type.STRING }
            },
            required: ["id", "question", "options", "correctIndex", "sourceRef", "explanation"]
          }
        }
      };
      const requiredFields = ["title", "topics", "examBreakdown", "flashcards", "questions"];
      if (!resolvedText) {
        schemaProps.transcribedText = { type: Type.STRING };
        requiredFields.push("transcribedText");
      }
      const response = await runWithGeminiRetryAndFallback(
        (model, disableThinking, attemptSignal) => ai.models.generateContent({
          model,
          contents: { parts },
          config: {
            abortSignal: attemptSignal,
            thinkingConfig: disableThinking ? void 0 : buildThinkingConfig(model, "low"),
            systemInstruction: "You are a rigorous senior university professor and exam coach supporting ALL undergraduate and postgraduate levels (100L\u2013500L+, across Sciences, Engineering, Medicine, Law, Humanities, Economics, Finance, Accounting, and Management). Prioritize worked step-by-step reasoning, exact lecturer-graded definitions, and complex question-by-question exam problems. Every single quiz question (Q1\u2013Q5) must be multi-step, analytical, or scenario-based \u2014 never trivial 1-step recall. Always cite exact [Page N]/[Slide N] markers, explain BOTH why the right option holds AND why every distractor fails, use clean Unicode math notation, and never output raw LaTeX dollar signs.",
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: schemaProps,
              required: requiredFields
            }
          }
        }),
        void 0,
        FAST_MODEL_CHAIN,
        () => clientClosed,
        { attemptTimeoutMs: 18e3, totalBudgetMs: 36e3 }
      );
      const parsed = parseGeminiJson(response.text, "study pack");
      const finalTitle = customTitle || (typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim() : fallbackTitle);
      const topics = Array.isArray(parsed.topics) ? parsed.topics.filter((t) => typeof t === "string" && t.trim().length > 0).map((t) => t.trim().replace(/^#/, "").slice(0, 40)).slice(0, 8) : [];
      const examBreakdown = typeof parsed.examBreakdown === "string" && parsed.examBreakdown.trim() ? parsed.examBreakdown.trim().slice(0, 2e4) : `## Core Concepts

Key exam concepts extracted from **${finalTitle}**.

## Key Formulas & Definitions

Review handout equations and terms.

## Common Exam Traps

Double-check assumptions and boundary cases.`;
      const finalContentText = (resolvedText || (typeof parsed.transcribedText === "string" ? parsed.transcribedText.trim() : "") || examBreakdown).slice(0, 6e4);
      const flashcards = (Array.isArray(parsed.flashcards) ? parsed.flashcards : []).slice(0, 12).filter((c) => c && (c.front || c.back)).map((c) => ({
        front: String(c.front || "Key Concept").trim().slice(0, 1e3),
        back: String(c.back || "Review handout section.").trim().slice(0, 4e3)
      }));
      const questions = (Array.isArray(parsed.questions) ? parsed.questions : []).slice(0, 5).map((q, idx) => {
        const opts = Array.isArray(q.options) ? q.options.slice(0, 4).map(String) : [];
        while (opts.length < 4) opts.push(`Option ${opts.length + 1}`);
        const safeIdx = typeof q.correctIndex === "number" && q.correctIndex >= 0 && q.correctIndex < 4 ? q.correctIndex : 0;
        const sourceRef = typeof q.sourceRef === "string" && q.sourceRef.trim() ? q.sourceRef.trim().slice(0, 80) : void 0;
        return {
          id: q.id || `q_${idx + 1}`,
          question: String(q.question || `Question ${idx + 1}`),
          options: opts,
          correctIndex: safeIdx,
          ...sourceRef ? { sourceRef } : {},
          explanation: String(q.explanation || "Review the lecture breakdown for details.")
        };
      });
      const authUser = req.authUser;
      const quizToken = questions.length > 0 ? signQuizAnswerKey({
        uid: authUser?.uid || "guest",
        noteId: (body.noteId || finalTitle || "note").slice(0, 128),
        courseCode,
        correctIndices: questions.map((q) => q.correctIndex)
      }) : void 0;
      res.json({
        title: finalTitle.slice(0, 160),
        topics,
        examBreakdown,
        contentText: finalContentText,
        flashcards,
        quiz: {
          questions,
          quizToken
        }
      });
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });
  app.post("/api/quiz", async (req, res) => {
    let clientClosed = false;
    res.on("close", () => {
      if (!res.writableFinished) clientClosed = true;
    });
    try {
      const body = req.body;
      if (!body.contentText?.trim() && !body.base64Data?.trim()) {
        res.status(400).json({ error: "Lecture note content is required to build a quiz." });
        return;
      }
      const ai = getGenAIClient();
      const prompt = [
        "Create a rigorous 5-question university exam quiz grounded strictly in this lecture handout, calibrated to the level of the material (100L through 500L/PG across any academic discipline).",
        "CRITICAL COMPLEXITY RULE: EVERY SINGLE QUESTION (Q1 through Q5, question by question) MUST be complex, multi-step, and exam-worthy \u2014 NO easy single-fact definitions or obvious throwaway options:",
        "- Q1: Multi-step numerical problem OR formal multi-condition conceptual evaluation.",
        "- Q2: Scenario/case/experimental-design analysis with competing data and subtle traps.",
        "- Q3: Boundary condition / exception rule test (where a standard formula, doctrine, or assumption fails).",
        "- Q4: Cross-section synthesis combining at least two distinct principles, equations, or clauses from the handout.",
        "- Q5: Integrative judgment problem testing the exact calculation slips or conceptual traps lecturers grade harshly on.",
        "Every question MUST include:",
        '- id: short identifier (e.g. "q1")',
        "- question: rich, unambiguous university exam stem",
        "- options: array of exactly 4 plausible, distinct choices engineered from real student mistakes",
        "- correctIndex: integer 0-3",
        '- sourceRef: exact page/slide or section reference (e.g. "Slide 14", "Page 3")',
        "- explanation: 3-4 sentences explaining BOTH why the correct option is right (showing exact steps if numerical) AND specifically why each of the 3 remaining distractors is a trap."
      ].join("\n");
      const parts = await buildSingleNoteParts(body, prompt);
      const response = await runWithGeminiRetryAndFallback(
        (model, disableThinking, attemptSignal) => ai.models.generateContent({
          model,
          contents: { parts },
          config: {
            abortSignal: attemptSignal,
            thinkingConfig: disableThinking ? void 0 : buildThinkingConfig(model, "medium"),
            systemInstruction: "You are a university professor across all levels (100L\u2013500L+/PG, STEM, Law, Medicine, Arts, Social & Management Sciences) writing challenging, complex question-by-question 5-item exams grounded strictly in the uploaded handout. Every single question Q1\u2013Q5 must demand multi-step reasoning, synthesis, or trap detection. Always cite exact [Page N]/[Slide N] sourceRef and explain BOTH why the right option works AND why each of the 3 distractors is a trap. Use clean Unicode math (\xD7, \xF7, \u2212, \xB2, \u221A) and never raw $ LaTeX.",
            responseMimeType: "application/json",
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
                        items: { type: Type.STRING }
                      },
                      correctIndex: { type: Type.INTEGER },
                      sourceRef: { type: Type.STRING },
                      explanation: { type: Type.STRING }
                    },
                    required: ["id", "question", "options", "correctIndex", "sourceRef", "explanation"]
                  }
                }
              },
              required: ["questions"]
            }
          }
        }),
        void 0,
        FAST_MODEL_CHAIN,
        () => clientClosed,
        { attemptTimeoutMs: 14e3, totalBudgetMs: 3e4 }
      );
      const parsed = parseGeminiJson(response.text, "quiz");
      const questions = (Array.isArray(parsed.questions) ? parsed.questions : []).slice(0, 5).map((q, idx) => {
        const opts = Array.isArray(q.options) ? q.options.slice(0, 4).map(String) : [];
        while (opts.length < 4) opts.push(`Option ${opts.length + 1}`);
        const safeIdx = typeof q.correctIndex === "number" && q.correctIndex >= 0 && q.correctIndex < 4 ? q.correctIndex : 0;
        const sourceRef = typeof q.sourceRef === "string" && q.sourceRef.trim() ? q.sourceRef.trim().slice(0, 80) : void 0;
        return {
          id: q.id || `q_${idx + 1}`,
          question: String(q.question || `Question ${idx + 1}`),
          options: opts,
          correctIndex: safeIdx,
          ...sourceRef ? { sourceRef } : {},
          explanation: String(q.explanation || "Review the lecture section for details.")
        };
      });
      const authUser = req.authUser;
      const quizToken = signQuizAnswerKey({
        uid: authUser?.uid || "guest",
        noteId: (body.noteId || body.title || "note").slice(0, 128),
        courseCode: (body.courseCode || "GENERAL").slice(0, 32),
        correctIndices: questions.map((q) => q.correctIndex)
      });
      res.json({ questions, quizToken });
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });
  app.post("/api/submissions", submissionRateLimiter, (req, res) => {
    const authUser = req.authUser;
    if (!authUser) {
      res.status(401).json({ error: "Authentication required." });
      return;
    }
    const body = req.body;
    if (typeof body.attemptId !== "string" || typeof body.noteId !== "string" || typeof body.quizToken !== "string" || !Array.isArray(body.answers)) {
      res.status(400).json({
        error: "attemptId, noteId, quizToken, and answers are required for quiz submission."
      });
      return;
    }
    try {
      const receipt = gradeAndRecordSubmission({
        uid: authUser.uid,
        isGuest: authUser.isGuest,
        attemptId: body.attemptId,
        noteId: body.noteId,
        courseCode: body.courseCode,
        quizToken: body.quizToken,
        answers: body.answers
      });
      res.json(receipt);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unable to grade quiz submission.";
      res.status(400).json({ error: msg });
    }
  });
  app.post("/api/feedback", submissionRateLimiter, async (req, res) => {
    const authUser = req.authUser;
    const authHeader = req.headers.authorization;
    const idToken = typeof authHeader === "string" && authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!authUser || authUser.isGuest || !idToken) {
      res.status(401).json({
        error: "Please sign in to submit feedback to KlasVault.",
        code: "SIGN_IN_REQUIRED"
      });
      return;
    }
    const body = req.body;
    const cleanMessage = typeof body.message === "string" ? body.message.trim().slice(0, 1e3) : "";
    if (!cleanMessage) {
      res.status(400).json({ error: "Feedback message is required.", code: "EMPTY_MESSAGE" });
      return;
    }
    try {
      const { feedbackId } = await writeFeedbackToFirestoreRest(idToken, {
        uid: authUser.uid,
        email: authUser.email || (typeof body.email === "string" ? body.email : void 0),
        category: typeof body.category === "string" ? body.category : "General",
        message: cleanMessage,
        courseDepartment: typeof body.courseDepartment === "string" ? body.courseDepartment : void 0,
        userAgent: typeof body.userAgent === "string" ? body.userAgent.slice(0, 500) : void 0,
        currentRoute: typeof body.currentRoute === "string" ? body.currentRoute.slice(0, 200) : void 0,
        feedbackId: typeof body.feedbackId === "string" ? body.feedbackId.slice(0, 128) : void 0,
        clientTimestampMs: typeof body.clientTimestampMs === "number" ? body.clientTimestampMs : Date.now()
      });
      res.json({
        ok: true,
        id: feedbackId,
        savedToFirestore: true
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unable to save feedback right now.";
      res.status(502).json({ error: msg, code: "FIRESTORE_WRITE_FAILED" });
    }
  });
  app.post("/api/quant-lab", async (req, res) => {
    let clientClosed = false;
    res.on("close", () => {
      if (!res.writableFinished) clientClosed = true;
    });
    try {
      const body = req.body;
      if (!body.contentText?.trim() && !body.base64Data?.trim()) {
        res.status(400).json({ error: "Lecture note content is required for Quant Lab." });
        return;
      }
      const ai = getGenAIClient();
      const focusNote = body.focusFormula?.trim() ? `Focus the generated practice problem specifically on this formula: "${body.focusFormula.trim()}".` : "Pick the primary quantitative formula from the lecture note for the generated practice problem.";
      const variationNote = body.previousPrompt?.trim() ? `Do NOT reuse the same numbers or scenario as this previous problem: "${body.previousPrompt.trim()}". Pick noticeably different realistic numbers.` : "Do NOT reuse the exact numbers from any worked example in the lecture note\u2014invent fresh, clean numbers.";
      const prompt = [
        "Analyze this lecture note for Quantitative Practice (Quant Lab).",
        "1. Extract the formulas, equations, or quantitative rules in the note (if the note is primarily qualitative, set noteHasExplicitFormulas to false and formulate 1-2 realistic applied quantitative formulas relevant to the topic, such as market share/HHI, margin impact, or break-even volume).",
        `2. ${focusNote}`,
        `3. ${variationNote}`,
        '4. Compute intermediate values accurately (keep 4 decimal places internally before rounding) and provide exact numerical givenValues, a numericAnswer (pure number rounded cleanly to 2 decimals if needed, e.g. 12.8 for 12.8%), an expectedAnswer string with unit (e.g. "12.8%"), a subtle formula hint, and a clear 3-to-5 step walkthrough (steps) showing each intermediate calculation and plain-English explanation.'
      ].join("\n");
      const parts = await buildSingleNoteParts(body, prompt);
      const response = await runWithGeminiRetryAndFallback(
        (model, disableThinking, attemptSignal) => ai.models.generateContent({
          model,
          contents: { parts },
          config: {
            abortSignal: attemptSignal,
            thinkingConfig: disableThinking ? void 0 : buildThinkingConfig(model, "low"),
            systemInstruction: "You are an expert quantitative tutor building accurate formula references, fresh numerical practice problems, and mathematically verified step-by-step walkthroughs. Write all math expressions in clean plain Unicode notation (e.g., \xD7, \xF7, \u2212, \xB2, \u221A, parentheses) \u2014 NEVER use raw LaTeX dollar signs ($...$) or \\frac commands.",
            responseMimeType: "application/json",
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
                            meaning: { type: Type.STRING }
                          },
                          required: ["symbol", "meaning"]
                        }
                      }
                    },
                    required: ["name", "expression", "whenToUse", "variables"]
                  }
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
                          value: { type: Type.STRING }
                        },
                        required: ["label", "value"]
                      }
                    },
                    targetUnit: { type: Type.STRING },
                    expectedAnswer: { type: Type.STRING },
                    numericAnswer: { type: Type.NUMBER },
                    numericExpression: { type: Type.STRING },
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
                          explanation: { type: Type.STRING }
                        },
                        required: ["stepNumber", "title", "calculation", "result", "explanation"]
                      }
                    }
                  },
                  required: [
                    "formulaName",
                    "scenarioTitle",
                    "prompt",
                    "givenValues",
                    "targetUnit",
                    "expectedAnswer",
                    "numericAnswer",
                    "numericExpression",
                    "hint",
                    "steps"
                  ]
                }
              },
              required: ["noteHasExplicitFormulas", "formulas", "problem"]
            }
          }
        }),
        void 0,
        REASONING_MODEL_CHAIN,
        () => clientClosed,
        { attemptTimeoutMs: 14e3, totalBudgetMs: 3e4 }
      );
      const parsed = parseGeminiJson(response.text, "practice calculation");
      if (parsed.problem?.numericExpression) {
        const verified = evaluateSafeMathFormula(parsed.problem.numericExpression);
        if (verified !== null && Number.isFinite(verified)) {
          const rounded = Number(verified.toFixed(2));
          parsed.problem.numericAnswer = rounded;
          const unit = (parsed.problem.targetUnit || "").trim();
          if (unit === "$") {
            parsed.problem.expectedAnswer = `$${formatVerifiedNumber(rounded, true)}`;
          } else if (unit === "%") {
            parsed.problem.expectedAnswer = `${rounded}%`;
          } else if (unit) {
            parsed.problem.expectedAnswer = `${rounded} ${unit}`;
          } else {
            parsed.problem.expectedAnswer = String(rounded);
          }
        }
      }
      res.json(parsed);
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });
  app.post("/api/solve-math", async (req, res) => {
    let clientClosed = false;
    res.on("close", () => {
      if (!res.writableFinished) clientClosed = true;
    });
    try {
      const body = req.body;
      const expressionText = typeof body.expressionText === "string" ? body.expressionText.trim() : "";
      const imageBase64 = typeof body.imageBase64 === "string" ? body.imageBase64.trim() : "";
      const mimeType = typeof body.mimeType === "string" && body.mimeType.trim() || "image/png";
      if (!expressionText && !imageBase64) {
        res.status(400).json({ error: "Please type a math problem or attach an image of an equation." });
        return;
      }
      const ai = getGenAIClient();
      const parts = [];
      if (imageBase64) {
        parts.push({
          inlineData: {
            mimeType,
            data: imageBase64
          }
        });
      }
      const prompt = [
        "Solve this math, finance, statistics, or science calculation carefully and accurately.",
        expressionText ? `Problem input: ${expressionText.slice(0, 6e3)}` : "Read the problem from the attached image.",
        "Compute every intermediate division, power, and discounted term to at least 4 decimal places before summing or rounding the final answer.",
        "Return clean JSON with:",
        "- problemSummary: Crisp 1-sentence restatement of what is being solved.",
        "- conceptUsed: Name of formula, theorem, or rule used.",
        "- finalAnswer: Clear final answer with units if applicable.",
        '- verificationExpression: Pure numeric math expression computing the final answer using ONLY numbers, +, -, *, /, ^, parentheses, sqrt(), log(), ln() (no currency symbols or text, e.g. "(4000/1.1^1 + 5000/1.1^2 + 4500/1.1^3) - 10000"), or "" if the answer is purely symbolic (like "2x + 3").',
        '- answerUnit: Currency prefix like "$" or trailing unit like "%" or "m/s", or "" if unitless.',
        "- steps: 2 to 6 ordered step-by-step calculations (stepNumber, title, expression, explanation).",
        "- verifyTip: Quick 1-sentence sanity check so the student can verify the result."
      ].join("\n");
      parts.push({ text: prompt });
      const response = await runWithGeminiRetryAndFallback(
        (model, disableThinking, attemptSignal) => ai.models.generateContent({
          model,
          contents: { parts },
          config: {
            abortSignal: attemptSignal,
            thinkingConfig: disableThinking ? void 0 : buildThinkingConfig(model, "medium"),
            systemInstruction: "You are an accurate, patient mathematics and quantitative tutor. Double-check every arithmetic and algebraic step before outputting. Write expressions in clean plain Unicode notation (e.g., \xD7, \xF7, \u2212, \xB2, \u221A, parentheses) \u2014 NEVER use raw LaTeX dollar signs ($...$) or \\frac commands.",
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                problemSummary: { type: Type.STRING },
                conceptUsed: { type: Type.STRING },
                finalAnswer: { type: Type.STRING },
                verificationExpression: { type: Type.STRING },
                answerUnit: { type: Type.STRING },
                steps: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      stepNumber: { type: Type.INTEGER },
                      title: { type: Type.STRING },
                      expression: { type: Type.STRING },
                      explanation: { type: Type.STRING }
                    },
                    required: ["stepNumber", "title", "expression", "explanation"]
                  }
                },
                verifyTip: { type: Type.STRING }
              },
              required: ["problemSummary", "conceptUsed", "finalAnswer", "verificationExpression", "answerUnit", "steps", "verifyTip"]
            }
          }
        }),
        void 0,
        REASONING_MODEL_CHAIN,
        () => clientClosed,
        { attemptTimeoutMs: 14e3, totalBudgetMs: 3e4 }
      );
      const parsed = parseGeminiJson(response.text, "math solution");
      if (typeof parsed.verificationExpression === "string" && parsed.verificationExpression.trim()) {
        const verified = evaluateSafeMathFormula(parsed.verificationExpression);
        if (verified !== null) {
          const unit = typeof parsed.answerUnit === "string" ? parsed.answerUnit.trim() : "";
          const isCurrency = unit === "$" || unit === "USD" || (parsed.finalAnswer || "").includes("$");
          const formattedNum = formatVerifiedNumber(verified, isCurrency);
          if (unit === "$") {
            parsed.finalAnswer = verified < 0 ? `-$${formattedNum.replace(/^-/, "")}` : `$${formattedNum}`;
          } else if (unit === "%") {
            parsed.finalAnswer = `${formattedNum}%`;
          } else if (unit) {
            parsed.finalAnswer = `${formattedNum} ${unit}`;
          } else if (isCurrency) {
            parsed.finalAnswer = verified < 0 ? `-$${formattedNum.replace(/^-/, "")}` : `$${formattedNum}`;
          } else {
            parsed.finalAnswer = formattedNum;
          }
          if (Array.isArray(parsed.steps) && parsed.steps.length > 0) {
            const last = parsed.steps[parsed.steps.length - 1];
            if (typeof last.expression === "string" && last.expression.includes("=")) {
              const eqParts = last.expression.split("=");
              if (eqParts.length >= 2) {
                eqParts[eqParts.length - 1] = ` ${parsed.finalAnswer}`;
                last.expression = eqParts.join("=");
              }
            }
          }
        }
      }
      res.json(parsed);
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });
  app.post("/api/study-plan", async (req, res) => {
    let clientClosed = false;
    res.on("close", () => {
      if (!res.writableFinished) clientClosed = true;
    });
    try {
      const body = req.body;
      const todayDate = typeof body.todayDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.todayDate) ? body.todayDate : (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
      const examDate = typeof body.examDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.examDate) ? body.examDate : todayDate;
      const rawHours = Number(body.hoursPerDay);
      const hoursPerDay = Math.max(1, Math.min(8, Number.isFinite(rawHours) ? rawHours : 2));
      const notesList = Array.isArray(body.notes) ? body.notes.slice(0, 25) : [];
      const ai = getGenAIClient();
      const noteContext = notesList.length > 0 ? notesList.map(
        (n, idx) => `${idx + 1}. id="${n.id || ""}" | course="${n.courseCode || "GENERAL"}" | title="${n.title || "Lecture Note"}" | mastered=${Boolean(n.mastered)} | topics=${Array.isArray(n.topics) ? n.topics.join(", ") : ""}`
      ).join("\n") : `No notes uploaded yet for ${body.courseCode || "General"}. Create a general effective study & practice plan.`;
      const prompt = [
        `Build a practical, realistic daily study plan from today (${todayDate}) up to exam/target date (${examDate}).`,
        `Target study budget: ~${hoursPerDay} hours/day.`,
        body.courseCode ? `Focus course: ${body.courseCode}.` : "Cover all listed courses.",
        "Prioritize unmastered lecture notes (mastered=false) first with reading, Quant Lab calculation practice, and 5-Q Quiz tasks.",
        "Generate 4 to 8 actionable tasks spread across dates between todayDate and examDate (YYYY-MM-DD format).",
        "When a task matches one of the listed notes, include its exact noteId, noteTitle, and courseCode.",
        'Allowed timeSlot values: "morning", "afternoon", "evening", "anytime".',
        'Allowed priority values: "high", "medium", "low".',
        "durationMinutes must be an integer between 15 and 120.",
        "",
        "--- STUDENT LECTURE NOTES ---",
        noteContext
      ].join("\n");
      const response = await runWithGeminiRetryAndFallback(
        (model, disableThinking, attemptSignal) => ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            abortSignal: attemptSignal,
            thinkingConfig: disableThinking ? void 0 : buildThinkingConfig(model, "low"),
            systemInstruction: "You are an encouraging academic coach building focused, realistic daily study schedules.",
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                planSummary: { type: Type.STRING },
                tasks: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      title: { type: Type.STRING },
                      notes: { type: Type.STRING },
                      courseCode: { type: Type.STRING },
                      noteId: { type: Type.STRING },
                      noteTitle: { type: Type.STRING },
                      scheduledDate: { type: Type.STRING },
                      timeSlot: { type: Type.STRING },
                      durationMinutes: { type: Type.INTEGER },
                      priority: { type: Type.STRING }
                    },
                    required: [
                      "title",
                      "notes",
                      "scheduledDate",
                      "timeSlot",
                      "durationMinutes",
                      "priority"
                    ]
                  }
                }
              },
              required: ["planSummary", "tasks"]
            }
          }
        }),
        void 0,
        FAST_LITE_FIRST_CHAIN,
        () => clientClosed,
        { attemptTimeoutMs: 12e3, totalBudgetMs: 26e3 }
      );
      const parsed = parseGeminiJson(response.text, "study plan");
      const validSlots = /* @__PURE__ */ new Set(["morning", "afternoon", "evening", "anytime"]);
      const validPriorities = /* @__PURE__ */ new Set(["high", "medium", "low"]);
      const tasks = (Array.isArray(parsed.tasks) ? parsed.tasks : []).slice(0, 10).map((t) => {
        const rawDate = typeof t.scheduledDate === "string" ? t.scheduledDate.trim() : todayDate;
        const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : todayDate;
        const rawSlot = typeof t.timeSlot === "string" ? t.timeSlot.toLowerCase() : "anytime";
        const rawPriority = typeof t.priority === "string" ? t.priority.toLowerCase() : "medium";
        const rawDuration = Number(t.durationMinutes);
        const safeDuration = Number.isFinite(rawDuration) ? rawDuration : 30;
        return {
          title: String(t.title || "Study session").slice(0, 140),
          notes: String(t.notes || "").slice(0, 450),
          courseCode: typeof t.courseCode === "string" && t.courseCode.trim() ? t.courseCode.trim().toUpperCase().slice(0, 32) : void 0,
          noteId: typeof t.noteId === "string" && t.noteId.trim() ? t.noteId.trim().slice(0, 128) : void 0,
          noteTitle: typeof t.noteTitle === "string" && t.noteTitle.trim() ? t.noteTitle.trim().slice(0, 160) : void 0,
          scheduledDate: safeDate,
          timeSlot: validSlots.has(rawSlot) ? rawSlot : "anytime",
          durationMinutes: Math.max(15, Math.min(180, Math.round(safeDuration))),
          priority: validPriorities.has(rawPriority) ? rawPriority : "medium"
        };
      });
      res.json({
        planSummary: String(parsed.planSummary || "Focused study schedule ready."),
        tasks
      });
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });
  app.post("/api/chat", async (req, res) => {
    let clientClosed = false;
    res.on("close", () => {
      if (!res.writableFinished) {
        clientClosed = true;
      }
    });
    try {
      const body = req.body;
      const rawMessages = Array.isArray(body.messages) ? body.messages : [];
      const messages = rawMessages.filter(
        (m) => Boolean(m) && typeof m.text === "string" && m.text.trim().length > 0
      );
      const attachments = Array.isArray(body.attachments) ? body.attachments : [];
      const isExamCram = Boolean(body.examCramMode) || attachments.length > 1;
      if (messages.length === 0) {
        res.status(400).json({ error: "At least one message is required." });
        return;
      }
      const ai = getGenAIClient();
      const recentMessages = messages.slice(-24);
      const { parts: attachmentParts, missingIds, cachedAttachmentIds } = await resolveChatAttachmentParts(body.sessionId, attachments);
      if (missingIds.length > 0) {
        res.status(409).json({
          code: "CONTEXT_CACHE_MISS",
          missingIds,
          error: "Session document context expired; refreshing attached notes."
        });
        return;
      }
      let attachedOnce = false;
      const contents = recentMessages.map((msg) => {
        const parts = [];
        if (!attachedOnce && msg.role === "user" && attachmentParts.length > 0) {
          parts.push(...attachmentParts);
          attachedOnce = true;
        }
        parts.push({ text: msg.text.slice(0, 2e4) });
        return {
          role: msg.role === "assistant" ? "model" : "user",
          parts
        };
      });
      req.socket?.setNoDelay?.(true);
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();
      const safeWriteEvent = (payload) => {
        if (clientClosed || res.writableEnded || res.destroyed) return;
        res.write(`data: ${JSON.stringify(payload)}

`);
      };
      safeWriteEvent({ status: "Thinking..." });
      if (cachedAttachmentIds.length > 0) {
        safeWriteEvent({ cachedAttachmentIds });
      }
      const strictNoteMode = Boolean(body.strictNoteMode);
      const instructionParts = strictNoteMode ? [
        "You are KlasVault AI \u2014 a focused, exam-ready university tutor answering STRICTLY from the attached lecture handout.",
        "Start with a crisp 1-2 sentence direct answer (zero filler), then show worked step-by-step calculations (with variable substitution and units) or exact lecturer-graded definitions directly from the handout.",
        "Cite exact [Page N] or [Slide N] markers wherever present, and flag any exam trap related to the question.",
        "STRICT GROUNDING RULE: Only state facts, formulas, numbers, or rules supported by the attached handout. If the student asks about something NOT covered in the uploaded handout, say clearly what is missing from the handout before offering a brief clarifying note.",
        "Format cleanly for mobile reading with short paragraphs, bold key terms, bullet lists, and plain Unicode math notation (\xD7, \xF7, \u2212, \xB2, \u221A, \u2265, \u2264) \u2014 NEVER output raw LaTeX dollar signs ($...$) or \\frac commands."
      ] : [
        "You are KlasVault AI \u2014 a sharp, warm, senior university tutor who helps students master tough courses fast.",
        "Start with the direct answer in 1-2 clear sentences (zero filler or pleasantries), then unpack the intuition, a concrete example, and worked step-by-step math when relevant.",
        'Adapt naturally to whatever the student asks: intuitive analogies ("explain like I am new to this"), worked calculations, active-recall practice questions, side-by-side comparisons, or crisp exam cram sheets.',
        "When lecture notes or files are attached, ground every explanation in them, cite exact [Page N] or [Slide N] markers when present, and call out common exam traps professors test.",
        "Format cleanly for mobile reading with short paragraphs, bold key terms, bullet lists, tables, and plain Unicode math notation (\xD7, \xF7, \u2212, \xB2, \u221A, \u2265, \u2264) \u2014 NEVER output raw LaTeX dollar signs ($...$) or \\frac commands."
      ];
      if (isExamCram) {
        instructionParts.push(
          "MULTI-NOTE EXAM CRAM MODE ACTIVE: Synthesize insights across ALL attached lecture notes. Explicitly cite which lecture title/file each concept comes from, identify recurring high-yield exam topics across lectures, and connect formulas or frameworks between notes."
        );
      }
      const systemInstructionText = instructionParts.join(" ");
      let streamedAny = false;
      await runWithGeminiRetryAndFallback(
        async (model, disableThinking, attemptSignal, clearAttemptTimeout) => {
          const stream = await ai.models.generateContentStream({
            model,
            contents,
            config: {
              abortSignal: attemptSignal,
              thinkingConfig: disableThinking ? void 0 : buildThinkingConfig(model, "low"),
              systemInstruction: systemInstructionText
            }
          });
          for await (const chunk of stream) {
            if (clientClosed || res.writableEnded) break;
            const delta = chunk.text;
            if (delta) {
              if (!streamedAny) {
                streamedAny = true;
                clearAttemptTimeout();
              }
              safeWriteEvent({ text: delta });
            }
          }
        },
        (statusMessage) => {
          if (!streamedAny) {
            safeWriteEvent({ status: statusMessage });
          }
        },
        FAST_MODEL_CHAIN,
        () => streamedAny || clientClosed,
        { attemptTimeoutMs: 1e4, totalBudgetMs: 32e3 }
      );
      safeWriteEvent({ done: true });
      if (!res.writableEnded) res.end();
    } catch (error) {
      const formatted = formatGeminiError(error);
      if (!res.headersSent) {
        res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
      } else if (!res.writableEnded && !res.destroyed) {
        res.write(`data: ${JSON.stringify({ error: formatted.message, code: formatted.code })}

`);
        res.end();
      }
    }
  });
  app.all("/api/*", (_req, res) => {
    res.status(404).json({ error: "API endpoint not found.", code: "NOT_FOUND" });
  });
  app.use("/api", (err, _req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const errObj = err;
    if (errObj?.type === "entity.too.large" || errObj?.status === 413) {
      res.status(413).json({
        error: "The uploaded files or attachments are too large for a single request. Try smaller files or fewer attachments at once.",
        code: "PAYLOAD_TOO_LARGE"
      });
      return;
    }
    if (errObj?.type === "entity.parse.failed" || errObj?.status === 400) {
      res.status(400).json({ error: "Invalid JSON request payload.", code: "INVALID_JSON" });
      return;
    }
    res.status(errObj?.status || 500).json({
      error: errObj?.message || "Unexpected server error.",
      code: "INTERNAL_SERVER_ERROR"
    });
  });
  return app;
}
export {
  createApiApp
};
