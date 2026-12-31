import "dotenv/config";
import express from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { GoogleGenAI } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { "User-Agent": "aistudio-build" } },
});

// Audio TTS requires v1beta
const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: { headers: { "User-Agent": "aistudio-build" } },
});

const ALLOWED_MOODS: Record<string, string> = {
  auto: "Optimize visual balance naturally with cinema dynamic range, clean whites, rich shadows, and pleasing skin tones.",
  teal_orange: "Modern Hollywood cinema Teal & Orange look: push shadows cooler toward cyan/teal and warm highlights/midtones subtly amber.",
  kodak_warm: "Classic Kodak 2383 warm film print: gentle lifted fade, rich warm highlights, nostalgic organic contrast and soft grain.",
  noir_dramatic: "High-contrast dramatic moody cinema noir with deep shadows, crisp highlights, muted saturation (or monochrome feel if fitting).",
  documentary: "Clean natural broadcast documentary grade: accurate neutral white balance, gentle clarity, balanced exposure.",
  night_neon: "Modern night cinema aesthetic: crisp contrast, vibrant yet tasteful amber and cyan practical lights, clean dark shadows.",
};

const LANGUAGE_VOICE_MAP: Record<string, { bcp47: string; voice: string; label: string }> = {
  id: { bcp47: "id-ID", voice: "Kore", label: "Bahasa Indonesia" },
  en: { bcp47: "en-US", voice: "Zephyr", label: "English" },
  ja: { bcp47: "ja-JP", voice: "Puck", label: "日本語 (Japanese)" },
  ko: { bcp47: "ko-KR", voice: "Kore", label: "한국어 (Korean)" },
  es: { bcp47: "es-ES", voice: "Charon", label: "Español" },
  fr: { bcp47: "fr-FR", voice: "Zephyr", label: "Français" },
  zh: { bcp47: "zh-CN", voice: "Puck", label: "中文 (Mandarin)" },
  ar: { bcp47: "ar-SA", voice: "Fenrir", label: "العربية (Arabic)" },
};

function clamp(val: unknown, min: number, max: number, fallback = 0): number {
  const num = typeof val === "number" && Number.isFinite(val) ? val : Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num * 100) / 100));
}

function getApiErrorPayload(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  const statusMatch =
    (typeof err === "object" && err !== null && "status" in err && typeof (err as { status: unknown }).status === "number"
      ? (err as { status: number }).status
      : undefined) ??
    (raw.includes("PERMISSION_DENIED") || raw.includes("403")
      ? 403
      : raw.includes("RESOURCE_EXHAUSTED") || raw.includes("429")
      ? 429
      : raw.includes("API_KEY_INVALID") || raw.includes("400")
      ? 400
      : 500);

  if (!process.env.GEMINI_API_KEY) {
    return {
      status: 503,
      message: "Kunci API Gemini belum dikonfigurasi pada Settings > Secrets.",
    };
  }
  if (statusMatch === 403 || raw.includes("API_KEY_INVALID")) {
    return {
      status: 403,
      message: "Akses API ditolak atau kunci API tidak valid. Silakan periksa Settings > Secrets.",
    };
  }
  if (statusMatch === 429) {
    return {
      status: 429,
      message: "Batas kuota API tercapai sementara. Coba lagi sebentar atau periksa paket API di Settings > Secrets.",
    };
  }
  return {
    status: statusMatch >= 400 && statusMatch < 600 ? statusMatch : 500,
    message: raw.slice(0, 260) || "Terjadi kesalahan saat memproses permintaan AI.",
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "15mb" }));

  // AI Color Grading endpoint using Gemini Vision
  app.post("/api/ai-color-grade", async (req, res) => {
    try {
      const { imageBase64, mimeType, mood = "auto", notes = "" } = req.body ?? {};
      if (!imageBase64 || typeof imageBase64 !== "string") {
        res.status(400).json({ error: "Frame gambar video diperlukan untuk analisis warna." });
        return;
      }

      const safeMime =
        mimeType === "image/png" || mimeType === "image/webp" ? mimeType : "image/jpeg";
      const cleanBase64 = imageBase64.replace(/^data:image\/\w+;base64,/, "");
      const moodGuide = ALLOWED_MOODS[mood] ?? ALLOWED_MOODS.auto;
      const safeNotes = typeof notes === "string" ? notes.slice(0, 300) : "";

      const interaction = await ai.interactions.create({
        model: "gemini-helium",
        system_instruction:
          "You are a senior Hollywood film colorist (DI colorist). Analyze the provided video frame's exposure, dynamic range, white balance, shadow density, highlight rolloff, saturation, and color mood. Return precise, tasteful, non-destructive color grading adjustments so the frame looks noticeably more cinematic and visually balanced without clipping highlights or crushing skin tones. Keep the explanation concise in natural Indonesian (2 sentences max).",
        input: [
          {
            type: "image",
            mime_type: safeMime,
            data: cleanBase64,
          },
          {
            type: "text",
            text: `Target gaya warna: ${moodGuide}${safeNotes ? `\nCatatan editor: ${safeNotes}` : ""}\nBerikan parameter color grading optimal dalam format JSON sesuai skema.`,
          },
        ],
        store: false,
        generation_config: { thinking_level: "low" },
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: {
            type: "object",
            properties: {
              exposure: { type: "number", description: "Range -40 to 40 (0 neutral)" },
              contrast: { type: "number", description: "Range -40 to 50 (0 neutral)" },
              highlights: { type: "number", description: "Range -50 to 50 (0 neutral)" },
              shadows: { type: "number", description: "Range -50 to 50 (0 neutral)" },
              saturation: { type: "number", description: "Range -100 to 60 (0 neutral)" },
              vibrance: { type: "number", description: "Range -40 to 50 (0 neutral)" },
              temperature: { type: "number", description: "Range -45 to 45 (negative cool, positive warm)" },
              tint: { type: "number", description: "Range -35 to 35 (negative green, positive magenta)" },
              fade: { type: "number", description: "Range 0 to 35 (lifted film blacks)" },
              vignette: { type: "number", description: "Range 0 to 65 (subtle edge darkening)" },
              grain: { type: "number", description: "Range 0 to 35 (organic film grain)" },
              sharpness: { type: "number", description: "Range 0 to 50 (subtle clarity)" },
              liftR: { type: "number", description: "Shadow red shift -20 to 20" },
              liftG: { type: "number", description: "Shadow green shift -20 to 20" },
              liftB: { type: "number", description: "Shadow blue shift -20 to 20" },
              gainR: { type: "number", description: "Highlight red shift -20 to 20" },
              gainG: { type: "number", description: "Highlight green shift -20 to 20" },
              gainB: { type: "number", description: "Highlight blue shift -20 to 20" },
              presetName: { type: "string", description: "Short Indonesian/English look title (2-4 words)" },
              analysis: { type: "string", description: "Concise 1-2 sentence Indonesian explanation of the visual corrections" },
            },
            required: [
              "exposure",
              "contrast",
              "highlights",
              "shadows",
              "saturation",
              "vibrance",
              "temperature",
              "tint",
              "fade",
              "vignette",
              "grain",
              "sharpness",
              "liftR",
              "liftG",
              "liftB",
              "gainR",
              "gainG",
              "gainB",
              "presetName",
              "analysis",
            ],
          },
        },
      });

      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        res.status(502).json({ error: "Model AI tidak mengembalikan parameter color grading." });
        return;
      }

      const parsed = JSON.parse(rawText);
      const grade = {
        exposure: clamp(parsed.exposure, -45, 45),
        contrast: clamp(parsed.contrast, -45, 55),
        highlights: clamp(parsed.highlights, -60, 60),
        shadows: clamp(parsed.shadows, -60, 60),
        saturation: clamp(parsed.saturation, -100, 65),
        vibrance: clamp(parsed.vibrance, -45, 55),
        temperature: clamp(parsed.temperature, -50, 50),
        tint: clamp(parsed.tint, -40, 40),
        fade: clamp(parsed.fade, 0, 40),
        vignette: clamp(parsed.vignette, 0, 75),
        grain: clamp(parsed.grain, 0, 40),
        sharpness: clamp(parsed.sharpness, 0, 60),
        liftR: clamp(parsed.liftR, -25, 25),
        liftG: clamp(parsed.liftG, -25, 25),
        liftB: clamp(parsed.liftB, -25, 25),
        gainR: clamp(parsed.gainR, -25, 25),
        gainG: clamp(parsed.gainG, -25, 25),
        gainB: clamp(parsed.gainB, -25, 25),
      };

      res.json({
        grade,
        presetName: typeof parsed.presetName === "string" ? parsed.presetName.slice(0, 48) : "AI Optimal",
        analysis: typeof parsed.analysis === "string" ? parsed.analysis.slice(0, 400) : "Keseimbangan warna telah dioptimalkan otomatis.",
      });
    } catch (err) {
      const payload = getApiErrorPayload(err);
      res.status(payload.status).json({ error: payload.message });
    }
  });

  // Multilingual AI Voiceover / Dubbing TTS endpoint
  app.post("/api/generate-voiceover", async (req, res) => {
    try {
      const { text, language = "id", voice, style = "Clear, warm documentary narrator" } = req.body ?? {};
      if (!text || typeof text !== "string" || text.trim().length === 0) {
        res.status(400).json({ error: "Teks narasi voiceover tidak boleh kosong." });
        return;
      }
      const trimmed = text.trim().slice(0, 800);
      const langMeta = LANGUAGE_VOICE_MAP[language] ?? LANGUAGE_VOICE_MAP.id;
      const selectedVoice =
        typeof voice === "string" && ["Kore", "Puck", "Charon", "Fenrir", "Zephyr"].includes(voice)
          ? voice
          : langMeta.voice;

      const interaction = await audioAi.interactions.create({
        model: "gemini-3.8-flash-lite-tts",
        input: [
          {
            type: "text",
            text: trimmed,
            annotations: [
              {
                type: "speech_metadata",
                style: typeof style === "string" ? style.slice(0, 120) : "Clear, warm narrator",
              },
            ],
          },
        ],
        response_format: { type: "audio" },
        generation_config: {
          speech_config: [
            {
              language: langMeta.bcp47,
              voice: selectedVoice,
            },
          ],
        },
        store: false,
      });

      const audio = interaction.output_audio;
      if (!audio?.data) {
        res.status(502).json({ error: "Gagal menghasilkan audio voiceover." });
        return;
      }

      res.json({
        audioBase64: audio.data,
        mimeType: audio.mime_type || "audio/wav",
        language,
        languageLabel: langMeta.label,
        voice: selectedVoice,
      });
    } catch (err) {
      const payload = getApiErrorPayload(err);
      res.status(payload.status).json({ error: payload.message });
    }
  });

  // In dev mode, mount Vite middlewares
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const localDist = path.resolve(__dirname, "dist");
    const parentDist = path.resolve(__dirname, "..", "dist");
    const distPath = fs.existsSync(localDist) ? localDist : parentDist;
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get("*", (_req, res) => {
        res.sendFile(path.join(distPath, "index.html"));
      });
    }
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Kinemara Studio listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
