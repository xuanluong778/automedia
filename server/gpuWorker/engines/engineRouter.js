/**
 * Engine router: GPU_WORKER_ENGINE=mock|wan
 */

import { getEngineMode } from './gpuDetect.js';
import { runMockGeneration } from '../mockGenerator.js';
import { runWanGeneration, wanHealthDetails, warmupWan, isWanModelReady } from './wanEngine.js';

export async function runGeneration(jobId, opts = {}) {
  const engine = opts.engine || getEngineMode();
  if (engine === 'wan') {
    return runWanGeneration(jobId, opts);
  }
  return runMockGeneration(jobId, opts);
}

export async function engineHealthExtras() {
  const engine = getEngineMode();
  if (engine === 'wan') {
    const details = await wanHealthDetails();
    return {
      engine,
      wanModelInstalled: Boolean(details.ckptOk && details.repoOk),
      wanModelReady: isWanModelReady() || details.readyForInference,
      wan: details,
    };
  }
  return {
    engine: 'mock',
    wanModelInstalled: false,
    wanModelReady: false,
  };
}

export { warmupWan, getEngineMode };
