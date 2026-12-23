import "dotenv/config";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GoogleGenAI } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const MAX_AUDIO_BYTES = 20 * 1024 * 1024;
const MAX_TRANSCRIPT_CHARS = 100000;

const ALLOWED_AUDIO_MIME_TYPES = new Set([
  "audio/mp3",
  "audio/mpeg",
  "audio/wav",
  "audio/x-wav",
  "audio/wave",
  "audio/webm",
  "audio/ogg",
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "audio/aac",
  "audio/flac",
  "audio/x-flac",
]);

function normalizeAudioMimeType(rawMime: string): string | null {
  const cleaned = rawMime.trim().toLowerCase().split(";")[0].trim();
  if (!ALLOWED_AUDIO_MIME_TYPES.has(cleaned)) {
    return null;
  }
  if (cleaned === "audio/mpeg") return "audio/mp3";
  if (cleaned === "audio/x-wav" || cleaned === "audio/wave") return "audio/wav";
  if (cleaned === "audio/x-m4a") return "audio/m4a";
  if (cleaned === "audio/x-flac") return "audio/flac";
  return cleaned;
}

function getLanguageLabel(lang: unknown): string {
  if (lang === "Telugu") return "Telugu";
  if (lang === "Mixed Telugu and English") return "Mixed Telugu and English";
  return "English";
}

function sanitizeFileName(name: unknown): string {
  if (typeof name !== "string") return "meeting-audio";
  const base = path.basename(name).replace(/[^\w.\- ()]/g, "_").slice(0, 120);
  return base || "meeting-audio";
}

function formatGeminiError(error: unknown, fallbackMessage: string): { status: number; message: string } {
  const errObj = error as { status?: number; message?: string; code?: number } | undefined;
  const rawMessage = typeof errObj?.message === "string" ? errObj.message : "";
  const status = typeof errObj?.status === "number" ? errObj.status : 500;

  if (!process.env.GEMINI_API_KEY) {
    return {
      status: 503,
      message: "Gemini API key is not configured. Please check the Settings > Secrets panel and try again.",
    };
  }
  if (status === 403 || rawMessage.includes("PERMISSION_DENIED") || rawMessage.includes("API_KEY_INVALID")) {
    return {
      status: 403,
      message: "The API key was rejected or lacks permission. Please verify your key in Settings > Secrets.",
    };
  }
  if (status === 429 || rawMessage.includes("RESOURCE_EXHAUSTED")) {
    return {
      status: 429,
      message: "AI request quota has been reached for now. Please wait a moment and try again, or paste the transcript manually.",
    };
  }
  if (status === 404 || rawMessage.includes("NOT_FOUND")) {
    return {
      status: 502,
      message: "The requested AI audio or text model is currently unavailable. You can paste a transcript manually instead.",
    };
  }
  if (status >= 400 && status < 500) {
    return {
      status: 400,
      message: rawMessage || fallbackMessage,
    };
  }
  return {
    status: 500,
    message: rawMessage ? `${fallbackMessage} (${rawMessage})` : fallbackMessage,
  };
}

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      const status = (error as { status?: number } | undefined)?.status;
      const isRetryable = status === 429 || status === 503 || status === 500 || status === 502 || status === 504;
      if (!isRetryable || attempt === maxRetries) {
        throw error;
      }
      const delayMs = 600 * Math.pow(2, attempt);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

const ANALYSIS_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    summaryLines: {
      type: "array",
      description: "Exactly 5 concise, factual summary sentences grounded solely in the meeting transcript.",
      items: { type: "string" },
    },
    discussionPoints: {
      type: "array",
      description: "Important discussion points mentioned in the meeting.",
      items: { type: "string" },
    },
    decisions: {
      type: "array",
      description: "Final decisions explicitly made during the meeting. Empty array if none were finalized.",
      items: { type: "string" },
    },
    announcements: {
      type: "array",
      description: "Important announcements shared in the meeting. Empty array if none.",
      items: { type: "string" },
    },
    followUpRequirements: {
      type: "array",
      description: "Next steps, reviews, or follow-up requirements mentioned in the transcript.",
      items: { type: "string" },
    },
    speakers: {
      type: "array",
      description: "Unique speakers found in the transcript. Use 'Speaker not identified' if speaker identity is unclear.",
      items: {
        type: "object",
        properties: {
          label: { type: "string" },
          displayName: { type: "string" },
          uncertain: { type: "boolean" },
        },
        required: ["label", "displayName", "uncertain"],
      },
    },
    tasks: {
      type: "array",
      description: "Only genuine action items explicitly stated in the transcript.",
      items: {
        type: "object",
        properties: {
          description: { type: "string" },
          owner: { type: "string" },
          ownerUnclear: { type: "boolean" },
          deadline: { type: "string" },
          deadlineDate: {
            type: "string",
            description: "ISO date YYYY-MM-DD ONLY if an exact calendar date can be resolved from the meeting date and transcript, otherwise empty string.",
          },
          deadlineUnclear: { type: "boolean" },
          priority: {
            type: "string",
            enum: ["High", "Medium", "Low"],
          },
          needsConfirmation: { type: "boolean" },
          sourceSentence: {
            type: "string",
            description: "Exact verbatim sentence copied from the transcript supporting this task.",
          },
        },
        required: [
          "description",
          "owner",
          "ownerUnclear",
          "deadline",
          "deadlineDate",
          "deadlineUnclear",
          "priority",
          "needsConfirmation",
          "sourceSentence",
        ],
      },
    },
  },
  required: [
    "summaryLines",
    "discussionPoints",
    "decisions",
    "announcements",
    "followUpRequirements",
    "speakers",
    "tasks",
  ],
};

function sanitizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter((item) => item.length > 0);
}

async function startServer() {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "30mb" }));

  app.post("/api/transcribe", async (req, res) => {
    let audioBase64: string | null = null;
    let decodedBuffer: Buffer | null = null;

    try {
      const body = req.body as Record<string, unknown> | undefined;
      if (!body || body.consentGiven !== true) {
        return res.status(400).json({
          error: "Participant permission consent is required before uploading or processing meeting audio.",
        });
      }

      if (typeof body.audioBase64 !== "string" || body.audioBase64.trim().length === 0) {
        return res.status(400).json({ error: "No audio data was received. Please choose a valid audio file." });
      }

      const rawMime = typeof body.mimeType === "string" ? body.mimeType : "";
      const mimeType = normalizeAudioMimeType(rawMime);
      if (!mimeType) {
        return res.status(400).json({
          error: "Unsupported audio format. Please upload MP3, WAV, M4A, WebM, OGG, AAC, or FLAC audio.",
        });
      }

      const language = getLanguageLabel(body.language);
      const fileName = sanitizeFileName(body.fileName);

      // Strip potential data URL prefix if client included one
      const rawPayload = body.audioBase64.includes(",")
        ? body.audioBase64.slice(body.audioBase64.indexOf(",") + 1)
        : body.audioBase64;
      audioBase64 = rawPayload.trim();

      decodedBuffer = Buffer.from(audioBase64, "base64");
      if (decodedBuffer.length === 0) {
        return res.status(400).json({ error: "The uploaded audio file appears to be empty." });
      }
      if (decodedBuffer.length > MAX_AUDIO_BYTES) {
        return res.status(413).json({
          error: "Audio file is too large. Please upload an audio recording under 20 MB.",
        });
      }

      if (!process.env.GEMINI_API_KEY) {
        return res.status(503).json({
          error: "Gemini API key is not configured. Please check the Settings > Secrets panel, or paste a transcript instead.",
        });
      }

      const transcriptionPrompt = [
        `Transcribe this meeting audio accurately. Primary language setting: ${language}.`,
        language === "Mixed Telugu and English"
          ? "Preserve both Telugu and English words accurately as spoken (natural Telugu script or standard spelling where appropriate, keep English technical words in English)."
          : language === "Telugu"
            ? "Transcribe the speech accurately in Telugu script, keeping any English proper nouns or technical words clear."
            : "Transcribe the speech accurately in English.",
        "If multiple distinct speakers are clearly audible, format each turn on a new line with labels such as 'Speaker 1:', 'Speaker 2:', 'Speaker 3:'.",
        "If speaker identity or separation is unclear, use 'Speaker not identified:' instead of inventing speaker names.",
        "Output only the transcript text with no extra commentary.",
      ].join(" ");

      const interaction = await withRetry(() =>
        audioAi.interactions.create({
          model: "gemini-3.5-transcribe",
          input: [
            {
              type: "audio",
              data: audioBase64 as string,
              mime_type: mimeType,
            },
            {
              type: "text",
              text: transcriptionPrompt,
            },
          ],
          store: false,
        })
      );

      const transcript = (interaction.output_text || "").trim();
      if (!transcript) {
        return res.status(422).json({
          error: "No speech could be detected in this audio file. You can try another file or paste the transcript manually.",
        });
      }

      // Temporary audio bytes are held strictly in memory (never written to disk) and cleared below in finally.
      return res.json({
        transcript,
        fileName,
        language,
        audioDeleted: true,
        deletedAt: new Date().toISOString(),
        deletionNote: "Temporary audio buffer was cleared from server memory immediately after processing. No audio file was saved to disk.",
      });
    } catch (error) {
      const formatted = formatGeminiError(
        error,
        "Audio transcription could not be completed with the available model. You can paste a meeting transcript manually instead."
      );
      return res.status(formatted.status).json({
        error: formatted.message,
        audioDeleted: true,
        deletedAt: new Date().toISOString(),
      });
    } finally {
      if (decodedBuffer) {
        decodedBuffer.fill(0);
        decodedBuffer = null;
      }
      audioBase64 = null;
    }
  });

  app.post("/api/analyze", async (req, res) => {
    try {
      const body = req.body as Record<string, unknown> | undefined;
      const transcript = typeof body?.transcript === "string" ? body.transcript.trim() : "";
      const meetingTitle = typeof body?.title === "string" ? body.title.trim().slice(0, 160) : "Untitled Meeting";
      const meetingDate = typeof body?.meetingDate === "string" ? body.meetingDate.trim().slice(0, 40) : new Date().toISOString().slice(0, 10);
      const language = getLanguageLabel(body?.language);
      const speakerMappingsRaw = Array.isArray(body?.speakerMappings) ? body.speakerMappings : [];

      if (!transcript) {
        return res.status(400).json({ error: "Please provide a meeting transcript before generating a summary." });
      }
      if (transcript.length > MAX_TRANSCRIPT_CHARS) {
        return res.status(400).json({
          error: `Transcript is too long. Please keep it under ${MAX_TRANSCRIPT_CHARS.toLocaleString()} characters.`,
        });
      }
      if (body?.transcriptConfirmed !== true) {
        return res.status(400).json({
          error: "Please confirm that you have reviewed the transcript before generating the final AI summary.",
        });
      }
      if (!process.env.GEMINI_API_KEY) {
        return res.status(503).json({
          error: "Gemini API key is not configured. Please check the Settings > Secrets panel and try again.",
        });
      }

      const validSpeakerHints = speakerMappingsRaw
        .filter((s): s is { label: string; displayName: string } => {
          return (
            Boolean(s) &&
            typeof s === "object" &&
            typeof (s as { label?: unknown }).label === "string" &&
            typeof (s as { displayName?: unknown }).displayName === "string"
          );
        })
        .slice(0, 30)
        .map((s) => `${s.label.trim()} => ${s.displayName.trim()}`);

      const systemInstruction = [
        "You are MEETMIND AI, a careful, strictly factual meeting summarization and task extraction assistant.",
        "Analyze ONLY the provided meeting transcript. Never invent names, dates, decisions, announcements, or action items that are not explicitly in the transcript.",
        "Language rule: Match the meeting's primary language naturally for readability. If the transcript is English, write English. If Telugu or Mixed Telugu and English, keep key Telugu context accurate and make labels easy to read.",
        "Summary rule: summaryLines must contain EXACTLY 5 short, crisp, factual lines summarizing what was discussed and decided.",
        "Announcements & Decisions rule: Only include finalized decisions in decisions, and explicit announcements in announcements. Return an empty array if none appear in the transcript.",
        "Speaker identification rule: List each unique speaker label found in the transcript (e.g. 'Speaker 1', 'Speaker 2', 'Speaker 3', or explicit names). If a speaker label is vague or missing, use label 'Speaker not identified' and set uncertain: true. Never guess real names.",
        "Smart Task Extraction rules:",
        "1. Extract ONLY genuine action items.",
        "2. NEVER invent a task owner.",
        "3. If a task says 'we should...' or 'someone should...' without naming a specific person, set owner to 'Not assigned' and ownerUnclear to true.",
        "4. If a speaker says 'I will do X' and their real name is not mapped or stated in the transcript, set owner to that speaker label (e.g. 'Speaker 3') and set ownerUnclear to true so the user knows to identify the real person.",
        "5. If a task explicitly names a person (e.g. 'Rahul will prepare slides'), set owner to 'Rahul' and ownerUnclear to false.",
        "6. If no explicit deadline is stated (or vague words like 'soon'), set deadline to 'Not specified', deadlineDate to '', and deadlineUnclear to true.",
        "7. If a deadline IS stated (e.g. 'December 28'), set deadline to that phrasing (e.g. 'December 28'), deadlineUnclear to false, and if a calendar date can be inferred cleanly relative to the meeting date, set deadlineDate as YYYY-MM-DD (otherwise '').",
        "8. Set needsConfirmation to true whenever ownerUnclear is true OR deadlineUnclear is true OR the action item is tentative/ambiguous.",
        "9. Copy the exact supporting sentence verbatim from the transcript into sourceSentence.",
      ].join("\n");

      const prompt = [
        `Meeting Title: ${meetingTitle}`,
        `Meeting Date: ${meetingDate}`,
        `Language: ${language}`,
        validSpeakerHints.length > 0
          ? `User-confirmed speaker name mappings:\n${validSpeakerHints.join("\n")}`
          : "User-confirmed speaker name mappings: None provided.",
        "",
        "Transcript:",
        transcript,
      ].join("\n");

      const interaction = await withRetry(() =>
        ai.interactions.create({
          model: "gemini-helium",
          input: prompt,
          system_instruction: systemInstruction,
          generation_config: {
            thinking_level: "low",
          },
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: ANALYSIS_RESPONSE_SCHEMA,
          },
          store: false,
        })
      );

      const rawText = (interaction.output_text || "").trim();
      if (!rawText) {
        return res.status(502).json({ error: "AI returned an empty response. Please try again." });
      }

      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        return res.status(502).json({
          error: "Could not parse the structured summary response from AI. Please try again.",
        });
      }

      const rawSummary = sanitizeStringArray(parsed.summaryLines);
      const summaryLines = rawSummary.slice(0, 5);

      const rawSpeakers = Array.isArray(parsed.speakers) ? parsed.speakers : [];
      const speakers = rawSpeakers
        .map((sp) => {
          const obj = sp as Record<string, unknown>;
          const label = typeof obj?.label === "string" && obj.label.trim() ? obj.label.trim() : "Speaker not identified";
          const displayName = typeof obj?.displayName === "string" && obj.displayName.trim() ? obj.displayName.trim() : label;
          const uncertain = typeof obj?.uncertain === "boolean" ? obj.uncertain : /^Speaker\s+\d+$/i.test(displayName) || displayName === "Speaker not identified";
          return { label, displayName, uncertain };
        })
        .filter((s, idx, arr) => arr.findIndex((other) => other.label.toLowerCase() === s.label.toLowerCase()) === idx);

      const rawTasks = Array.isArray(parsed.tasks) ? parsed.tasks : [];
      const tasks = rawTasks
        .map((item) => {
          const obj = item as Record<string, unknown>;
          const description = typeof obj?.description === "string" ? obj.description.trim() : "";
          if (!description) return null;

          const rawOwner = typeof obj?.owner === "string" ? obj.owner.trim() : "";
          const ownerUnclear =
            typeof obj?.ownerUnclear === "boolean"
              ? obj.ownerUnclear
              : !rawOwner || rawOwner.toLowerCase().includes("not assigned") || /^speaker\s+\d+$/i.test(rawOwner);
          const owner = rawOwner || "Not assigned";

          const rawDeadline = typeof obj?.deadline === "string" ? obj.deadline.trim() : "";
          const deadlineUnclear =
            typeof obj?.deadlineUnclear === "boolean"
              ? obj.deadlineUnclear
              : !rawDeadline || rawDeadline.toLowerCase().includes("not specified");
          const deadline = rawDeadline || "Not specified";

          const rawDate = typeof obj?.deadlineDate === "string" ? obj.deadlineDate.trim() : "";
          const deadlineDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : "";

          const rawPriority = typeof obj?.priority === "string" ? obj.priority : "Medium";
          const priority = rawPriority === "High" || rawPriority === "Low" ? rawPriority : "Medium";

          const sourceSentence = typeof obj?.sourceSentence === "string" ? obj.sourceSentence.trim() : "";
          const needsConfirmation =
            typeof obj?.needsConfirmation === "boolean"
              ? obj.needsConfirmation
              : ownerUnclear || deadlineUnclear;

          return {
            description,
            owner,
            ownerUnclear,
            deadline,
            deadlineDate,
            deadlineUnclear,
            priority,
            needsConfirmation,
            sourceSentence,
          };
        })
        .filter((t): t is NonNullable<typeof t> => t !== null);

      return res.json({
        summaryLines,
        discussionPoints: sanitizeStringArray(parsed.discussionPoints),
        decisions: sanitizeStringArray(parsed.decisions),
        announcements: sanitizeStringArray(parsed.announcements),
        followUpRequirements: sanitizeStringArray(parsed.followUpRequirements),
        speakers,
        tasks,
      });
    } catch (error) {
      const formatted = formatGeminiError(
        error,
        "Unable to generate the meeting summary right now. Please try again."
      );
      return res.status(formatted.status).json({ error: formatted.message });
    }
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, "dist");
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get("*", (_req, res) => {
        res.sendFile(path.join(distPath, "index.html"));
      });
    }
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`MEETMIND AI server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start MEETMIND AI server:", err);
  process.exit(1);
});
