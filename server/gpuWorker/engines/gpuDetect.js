/**
 * Detect CUDA / GPU / VRAM for Wan worker (via nvidia-smi). Never throws.
 */

import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export async function detectGpuEnvironment() {
  const result = {
    cudaAvailable: false,
    gpuCount: 0,
    gpus: [],
    suitableForWan5B: false,
    detail: 'no_nvidia_smi',
  };
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      ['--query-gpu=index,name,memory.total,driver_version,utilization.gpu', '--format=csv,noheader,nounits'],
      { timeout: 8000 },
    );
    const lines = String(stdout || '')
      .trim()
      .split(/\n/)
      .filter(Boolean);
    result.gpuCount = lines.length;
    result.gpus = lines.map((line) => {
      const parts = line.split(',').map((p) => p.trim());
      const vramMb = Number(parts[2]) || 0;
      return {
        index: Number(parts[0]) || 0,
        name: parts[1] || 'unknown',
        vramMb,
        vramGb: Math.round((vramMb / 1024) * 10) / 10,
        driver: parts[3] || '',
        utilPct: Number(parts[4]) || 0,
      };
    });
    result.cudaAvailable = result.gpus.length > 0;
    // TI2V-5B needs ~24GB (4090) — accept >= 22000 MiB
    result.suitableForWan5B = result.gpus.some((g) => g.vramMb >= 22000);
    result.detail = result.suitableForWan5B ? 'ok' : result.cudaAvailable ? 'vram_below_24gb' : 'no_gpu';
  } catch (e) {
    result.detail = e?.code === 'ENOENT' ? 'nvidia_smi_missing' : String(e?.message || e).slice(0, 200);
  }
  return result;
}

export function getEngineMode() {
  const m = String(process.env.GPU_WORKER_ENGINE || 'mock')
    .trim()
    .toLowerCase();
  return m === 'wan' ? 'wan' : 'mock';
}
