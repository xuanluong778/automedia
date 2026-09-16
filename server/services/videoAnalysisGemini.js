import { geminiGenerateContent, extractTextFromGenerateContent } from './geminiRest.js';
import { cleanupDownloadedVideo, downloadVideoForAnalysis } from './videoUrlDownload.js';

const JSON_INSTRUCTION = `Return valid JSON only (no markdown fences), keys:
- hook: string (opening 0–3s pattern)
- contentStructure: string (beats / flow)
- visualStyle: string (camera, color, transitions)
- scriptOutline: string (numbered beats or short script)
- cta: string (call-to-action pattern)
- viralPatterns: string[] (5–12 concrete patterns)
- reusableAiPrompt: string (one block to paste into an AI video generator)
- disclaimer: string (optional short note about limits; do NOT invent a different video topic)`;

const SYSTEM_PROMPT = `You are a senior short-form video strategist (TikTok, Reels, Shorts, Facebook Reels).
You MUST analyze ONLY the actual video file provided (pixels + audio).
Do NOT invent another niche (fashion, fitting room, etc.) if the video is about parenting/education or any other topic.
Ground every field in what you see/hear. Prefer Vietnamese for user-facing strings.
${JSON_INSTRUCTION}`;

function parseJsonContent(text) {
  const raw = String(text || '').trim();
  if (!raw) throw new Error('Gemini trả về nội dung rỗng.');
  try {
    return JSON.parse(raw);
  } catch {
    const m = raw.match(/\{[\s\S]*\}/);
    if (m) return JSON.parse(m[0]);
    throw new Error('Không parse được JSON từ Gemini.');
  }
}

function modelForPurpose() {
  return String(process.env.GEMINI_VIDEO_ANALYSIS_MODEL || 'gemini-2.5-flash').trim() || 'gemini-2.5-flash';
}

function assertResultLooksGrounded(result, meta) {
  if (!result || typeof result !== 'object') return result;
  const blob = JSON.stringify(result).toLowerCase();
  const title = String(meta?.title || '').toLowerCase();
  const desc = String(meta?.description || '').toLowerCase();
  const hint = `${title} ${desc}`;
  // Soft guard: if metadata clearly about parenting/learning but model invents fashion fitting room.
  const parentingHint =
    /nuôi|dạy con|học|con cái|gia đình|parent|học tập|mưu sinh|eq|sách/.test(hint);
  const fashionHallucination =
    /thử đồ|phòng thử|fitting room|váy|outfit|shopping|mua 1 bộ|thử 10 bộ/.test(blob);
  if (parentingHint && fashionHallucination) {
    throw Object.assign(
      new Error(
        'Kết quả phân tích không khớp metadata video (có dấu hiệu bịa nội dung). Thử lại hoặc upload file MP4.',
      ),
      { status: 502, code: 'ANALYSIS_MISMATCH' },
    );
  }
  return result;
}

export async function analyzeVideoFromBufferGemini(apiKey, buffer, mimeType, originalName, notes = '', opts = {}) {
  const model = modelForPurpose();
  const maxMb = Number(process.env.GEMINI_VIDEO_MAX_MB || 22);
  const sizeMb = buffer.length / (1024 * 1024);
  if (sizeMb > maxMb) {
    throw new Error(`File quá lớn (${sizeMb.toFixed(1)}MB). Giới hạn ${maxMb}MB (GEMINI_VIDEO_MAX_MB).`);
  }

  const b64 = buffer.toString('base64');
  const filename =
    String(originalName || 'upload.mp4')
      .replace(/[^\w.\-]+/g, '_')
      .slice(0, 120) || 'upload.mp4';

  const metaLine = [
    opts.title ? `Title: ${opts.title}` : '',
    opts.description ? `Description: ${String(opts.description).slice(0, 800)}` : '',
    opts.sourceUrl ? `Source URL: ${opts.sourceUrl}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const payload = {
    contents: [
      {
        role: 'user',
        parts: [
          { text: SYSTEM_PROMPT },
          {
            text: `Analyze this REAL video file "${filename}".
${metaLine ? `\nPlatform metadata (may help, but trust the video pixels over metadata if conflict):\n${metaLine}\n` : ''}
User notes:
${String(notes || '').trim() || '(none)'}

Return JSON for hook / structure / visuals / script outline / CTA / viral patterns.`,
          },
          {
            inlineData: {
              mimeType: mimeType || 'video/mp4',
              data: b64,
            },
          },
        ],
      },
    ],
    generationConfig: { temperature: 0.25 },
  };

  const data = await geminiGenerateContent(apiKey, model, payload, {
    temperaturePurpose: 'visionQc',
    proxyUrl: opts.proxyUrl || '',
  });
  const text = extractTextFromGenerateContent(data);
  const parsed = parseJsonContent(text);
  return assertResultLooksGrounded(parsed, opts);
}

/**
 * Download the actual video (yt-dlp) then analyze bytes with Gemini.
 * Never invent content from URL alone.
 */
export async function analyzeVideoFromUrlGemini(apiKey, url, notes = '', opts = {}) {
  let downloaded;
  try {
    downloaded = await downloadVideoForAnalysis(url, {
      maxMb: Number(process.env.GEMINI_VIDEO_MAX_MB || 22),
    });
  } catch (e) {
    const msg = e?.message || 'Không tải được video từ URL.';
    throw Object.assign(
      new Error(
        `${msg} Hệ thống không còn “đoán” nội dung từ link — hãy upload MP4/MOV nếu URL bị chặn.`,
      ),
      { status: e?.status || 422, code: e?.code || 'DOWNLOAD_FAILED' },
    );
  }

  try {
    return await analyzeVideoFromBufferGemini(
      apiKey,
      downloaded.buffer,
      downloaded.mimeType,
      downloaded.filename || 'social.mp4',
      notes,
      {
        proxyUrl: opts.proxyUrl || '',
        title: downloaded.title,
        description: downloaded.description,
        sourceUrl: downloaded.sourceUrl,
      },
    );
  } finally {
    cleanupDownloadedVideo(downloaded.workDir);
  }
}
