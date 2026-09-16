#!/usr/bin/env bash
set -euo pipefail

# Entrypoint for GPU container (RunPod pod / serverless worker process).
# Does NOT enable AutoMedia production Wan flag.

export GPU_WORKER_ENGINE="${GPU_WORKER_ENGINE:-wan}"
export GPU_WORKER_PORT="${GPU_WORKER_PORT:-8791}"
export WAN_REPO_DIR="${WAN_REPO_DIR:-/opt/Wan2.2}"
export WAN_CKPT_DIR="${WAN_CKPT_DIR:-/models/Wan2.2-TI2V-5B}"
export GPU_WORKER_ALLOW_INSECURE="${GPU_WORKER_ALLOW_INSECURE:-0}"

if [[ -z "${GPU_WORKER_TOKEN:-}" && "${GPU_WORKER_SERVERLESS:-0}" != "1" && -z "${RUNPOD_ENDPOINT_ID:-}" ]]; then
  echo "[entrypoint] GPU_WORKER_TOKEN is required" >&2
  exit 1
fi

mkdir -p /app/data/gpu-worker-jobs /app/data/gpu-worker-outputs /app/data/wan-jobs

# Print env names only — never values — so worker logs show whether secrets were injected.
python3 - <<'PY'
import os
names = sorted(k for k in os.environ if k.startswith(("GPU_WORKER", "WAN_", "RUNPOD_")))
print("[entrypoint] env keys:", ",".join(names), flush=True)
PY

# Queue workers: platform sets RUNPOD_ENDPOINT_ID. Template env GPU_WORKER_SERVERLESS=1 is optional.
if [[ -n "${RUNPOD_ENDPOINT_ID:-}" || "${GPU_WORKER_SERVERLESS:-0}" == "1" ]]; then
  echo "[entrypoint] starting RunPod serverless handler"
  cd /app
  exec python3 -u /app/server/gpuWorker/runpod/handler.py
fi

# If weights missing on volume, optionally pull once (RUNPOD_DOWNLOAD_WEIGHTS=1)
if [[ "${RUNPOD_DOWNLOAD_WEIGHTS:-0}" == "1" ]]; then
  if [[ ! -d "${WAN_CKPT_DIR}" ]] || [[ -z "$(ls -A "${WAN_CKPT_DIR}" 2>/dev/null || true)" ]]; then
    echo "[entrypoint] Downloading Wan-AI/Wan2.2-TI2V-5B to ${WAN_CKPT_DIR} (one-time)..."
    mkdir -p "${WAN_CKPT_DIR}"
    huggingface-cli download Wan-AI/Wan2.2-TI2V-5B --local-dir "${WAN_CKPT_DIR}"
  else
    echo "[entrypoint] Checkpoint cache present at ${WAN_CKPT_DIR}"
  fi
fi

cd /app
exec node server/gpuWorker/run.mjs
