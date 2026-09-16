/**
 * Validate MP4 with ffprobe/ffmpeg. Returns metadata or throws.
 */

import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs/promises';

const execFileAsync = promisify(execFile);

export async function validateMp4(filePath) {
  const st = await fs.stat(filePath);
  if (!st.isFile() || st.size < 32) {
    const err = new Error('Output không phải file video hợp lệ (quá nhỏ).');
    err.code = 'INVALID_MP4';
    throw err;
  }

  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,avg_frame_rate,nb_frames,codec_name,duration', '-show_entries', 'format=duration,size', '-of', 'json', filePath],
      { timeout: 30000 },
    );
    const probe = JSON.parse(stdout || '{}');
    const stream = probe.streams?.[0] || {};
    const format = probe.format || {};
    let fps = 0;
    const fr = String(stream.avg_frame_rate || '');
    if (fr.includes('/')) {
      const [a, b] = fr.split('/').map(Number);
      if (b) fps = a / b;
    } else {
      fps = Number(fr) || 0;
    }
    const width = Number(stream.width) || 0;
    const height = Number(stream.height) || 0;
    const duration = Number(stream.duration || format.duration) || 0;
    const frames = Number(stream.nb_frames) || (fps && duration ? Math.round(fps * duration) : 0);
    if (!width || !height) {
      const err = new Error('ffprobe: thiếu video stream.');
      err.code = 'INVALID_MP4';
      throw err;
    }
    return {
      valid: true,
      codec: stream.codec_name || null,
      width,
      height,
      resolution: `${width}x${height}`,
      fps: Math.round(fps * 100) / 100,
      frames,
      durationSec: Math.round(duration * 100) / 100,
      fileSize: st.size,
    };
  } catch (e) {
    if (e.code === 'INVALID_MP4') throw e;
    // Fallback: ffmpeg -i exit often non-zero but stderr has Stream info
    try {
      await execFileAsync('ffmpeg', ['-v', 'error', '-i', filePath, '-f', 'null', '-'], { timeout: 30000 });
      return {
        valid: true,
        codec: 'unknown',
        width: 0,
        height: 0,
        resolution: 'unknown',
        fps: 0,
        frames: 0,
        durationSec: 0,
        fileSize: st.size,
        note: 'ffmpeg_demux_ok',
      };
    } catch (e2) {
      const err = new Error(`FFmpeg validate failed: ${e2?.message || e?.message || e}`);
      err.code = 'INVALID_MP4';
      throw err;
    }
  }
}
