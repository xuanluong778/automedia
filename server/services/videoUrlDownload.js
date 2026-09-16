/**
 * Download social / public video URLs via yt-dlp for real pixel analysis.
 * Never invent content from URL alone.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const YT_DLP = String(process.env.YT_DLP_PATH || 'yt-dlp').trim() || 'yt-dlp';
const FFMPEG = String(process.env.FFMPEG_PATH || 'ffmpeg').trim() || 'ffmpeg';

function runCmd(bin, args, { timeoutMs = 180_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`${bin} timeout (${Math.round(timeoutMs / 1000)}s)`));
    }, timeoutMs);
    child.stdout.on('data', (d) => {
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error((stderr || stdout || `${bin} exit ${code}`).slice(0, 800)));
    });
  });
}

function safeRm(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

function pickDownloadedFile(dir) {
  const names = fs.readdirSync(dir).filter((n) => /\.(mp4|mov|webm|mkv)$/i.test(n));
  if (!names.length) return null;
  names.sort((a, b) => fs.statSync(path.join(dir, b)).size - fs.statSync(path.join(dir, a)).size);
  return path.join(dir, names[0]);
}

async function compressIfNeeded(inputPath, maxBytes) {
  const st = fs.statSync(inputPath);
  if (st.size <= maxBytes) return inputPath;
  const outPath = path.join(path.dirname(inputPath), `compressed-${randomUUID().slice(0, 8)}.mp4`);
  await runCmd(
    FFMPEG,
    [
      '-y',
      '-i',
      inputPath,
      '-vf',
      'scale=720:-2',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '28',
      '-c:a',
      'aac',
      '-b:a',
      '96k',
      '-movflags',
      '+faststart',
      outPath,
    ],
    { timeoutMs: 240_000 },
  );
  if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
    throw new Error('Nén video thất bại.');
  }
  if (fs.statSync(outPath).size > maxBytes) {
    throw new Error(
      `Video vẫn quá lớn sau khi nén (${(fs.statSync(outPath).size / 1024 / 1024).toFixed(1)}MB). Giới hạn ${(maxBytes / 1024 / 1024).toFixed(0)}MB — hãy upload file ngắn hơn.`,
    );
  }
  try {
    fs.unlinkSync(inputPath);
  } catch {
    /* ignore */
  }
  return outPath;
}

/**
 * @returns {Promise<{ buffer: Buffer, mimeType: string, title: string, description: string, id: string, sourceUrl: string, workDir: string }>}
 * Caller should call cleanupDownloadedVideo(workDir) when done.
 */
export async function downloadVideoForAnalysis(sourceUrl, opts = {}) {
  const url = String(sourceUrl || '').trim();
  if (!/^https?:\/\//i.test(url)) {
    throw Object.assign(new Error('URL không hợp lệ.'), { status: 400, code: 'BAD_URL' });
  }

  const maxMb = Number(opts.maxMb || process.env.GEMINI_VIDEO_MAX_MB || 22);
  const maxBytes = Math.max(2, maxMb) * 1024 * 1024;
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'automedia-va-'));

  try {
    // Metadata first (title helps analysis + user verification)
    let title = '';
    let description = '';
    let id = '';
    try {
      const meta = await runCmd(
        YT_DLP,
        ['--no-playlist', '--skip-download', '--print', '%(id)s\t%(title)s\t%(description)s', '--no-warnings', url],
        { timeoutMs: 90_000 },
      );
      const line = String(meta.stdout || '')
        .split('\n')
        .map((l) => l.trim())
        .find(Boolean);
      if (line) {
        const [mid, mtitle, ...rest] = line.split('\t');
        id = String(mid || '').trim();
        title = String(mtitle || '').trim();
        description = String(rest.join('\t') || '').trim().slice(0, 2000);
      }
    } catch {
      /* continue — download may still work */
    }

    const outTpl = path.join(workDir, 'clip.%(ext)s');
    await runCmd(
      YT_DLP,
      [
        '--no-playlist',
        '-f',
        'b[ext=mp4]/best[ext=mp4]/best',
        '--merge-output-format',
        'mp4',
        '-o',
        outTpl,
        '--max-filesize',
        String(Math.ceil(maxBytes * 1.8)),
        '--no-warnings',
        url,
      ],
      { timeoutMs: Number(opts.timeoutMs || 180_000) },
    );

    let filePath = pickDownloadedFile(workDir);
    if (!filePath) {
      throw Object.assign(
        new Error(
          'Không tải được file video từ URL (Facebook/TikTok/Reels có thể chặn hoặc yêu cầu đăng nhập). Hãy tải MP4 rồi upload.',
        ),
        { status: 422, code: 'DOWNLOAD_FAILED' },
      );
    }

    filePath = await compressIfNeeded(filePath, maxBytes);
    const buffer = fs.readFileSync(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const mimeType = ext === '.mov' ? 'video/quicktime' : 'video/mp4';

    return {
      buffer,
      mimeType,
      title,
      description,
      id,
      sourceUrl: url,
      workDir,
      filename: path.basename(filePath),
    };
  } catch (e) {
    safeRm(workDir);
    throw e;
  }
}

export function cleanupDownloadedVideo(workDir) {
  if (workDir) safeRm(workDir);
}
