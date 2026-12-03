import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs/promises';
import path from 'path';

const execFileAsync = promisify(execFile);

/**
 * Merge ordered MP4 clips with FFmpeg concat demuxer.
 * Prefer stream-copy when all inputs share compatible codecs (WAN segments).
 * Falls back to re-encode only if copy fails.
 */
export async function mergeVideoClipsWithFFmpeg(absoluteInputPaths, outputAbsolutePath) {
  if (!absoluteInputPaths.length) {
    throw new Error('mergeVideoClipsWithFFmpeg: no inputs');
  }

  const listPath = `${outputAbsolutePath}.concat.txt`;
  const lines = absoluteInputPaths.map((p) => {
    const abs = path.resolve(p).replace(/\\/g, '/');
    return `file '${abs.replace(/'/g, "'\\''")}'`;
  });
  await fs.writeFile(listPath, lines.join('\n'), 'utf8');

  const run = async (args) => {
    await execFileAsync('ffmpeg', args, { maxBuffer: 20 * 1024 * 1024 });
  };

  try {
    try {
      await run([
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        listPath,
        '-c',
        'copy',
        '-movflags',
        '+faststart',
        outputAbsolutePath,
      ]);
    } catch {
      await run([
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        listPath,
        '-c:v',
        'libx264',
        '-preset',
        'fast',
        '-crf',
        '18',
        '-c:a',
        'aac',
        '-movflags',
        '+faststart',
        outputAbsolutePath,
      ]);
    }
  } finally {
    await fs.unlink(listPath).catch(() => {});
  }

  return outputAbsolutePath;
}

export async function assertFfmpegAvailable() {
  try {
    await execFileAsync('ffmpeg', ['-version'], { maxBuffer: 1024 * 1024 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Mux narration audio onto a silent (or existing) MP4. Video length is preserved;
 * short audio is padded with silence; longer audio is trimmed to the video.
 */
export async function muxAudioOntoVideo(videoAbs, audioAbs, outputAbs) {
  // apad makes audio infinite; -shortest then ends on video duration (not audio).
  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-i',
      videoAbs,
      '-i',
      audioAbs,
      '-filter_complex',
      '[1:a]apad[aud]',
      '-map',
      '0:v:0',
      '-map',
      '[aud]',
      '-c:v',
      'copy',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-shortest',
      '-movflags',
      '+faststart',
      outputAbs,
    ],
    { maxBuffer: 20 * 1024 * 1024 },
  );
  const hasAudio = await probeHasAudioStream(outputAbs);
  if (!hasAudio) {
    throw new Error(`FFmpeg mux xong nhưng output không có audio stream: ${outputAbs}`);
  }
  return outputAbs;
}

/** Probe duration seconds via ffprobe; null if unavailable. */
export async function probeDurationSec(fileAbs) {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', fileAbs],
      { maxBuffer: 1024 * 1024 },
    );
    const n = Number(String(stdout || '').trim());
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

/** True if file has at least one audio stream. */
export async function probeHasAudioStream(fileAbs) {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_type,codec_name', '-of', 'csv=p=0', fileAbs],
      { maxBuffer: 1024 * 1024 },
    );
    return /audio/i.test(String(stdout || ''));
  } catch {
    return false;
  }
}

/** Return first audio codec name (e.g. aac) or null. */
export async function probeAudioCodec(fileAbs) {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', fileAbs],
      { maxBuffer: 1024 * 1024 },
    );
    const name = String(stdout || '').trim().split('\n')[0]?.trim();
    return name || null;
  } catch {
    return null;
  }
}
