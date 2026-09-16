"""
RunPod Serverless job handler for AutoMedia Wan 2.2 TI2V-5B.

Input (event["input"]):
  action: "health" | "ready" | "generate" (default generate)
  token: GPU_WORKER_TOKEN (required; never logged)
  prompt: text prompt (generate)
  job_id, seed, steps, frame_num, size, image (optional local path)

Output:
  health: cuda / vram / checkpoint presence
  generate: ok, meta, video_base64 (playable MP4), no secrets
"""

from __future__ import annotations

import base64
import json
import os
import shutil
import subprocess
import time
from typing import Any

import runpod

MAX_VIDEO_BYTES = 12_000_000
CKPT_MARKER = "models_t5_umt5-xxl-enc-bf16.pth"


def _token_ok(event: dict) -> bool:
    expected = os.environ.get("GPU_WORKER_TOKEN", "").strip()
    if not expected:
        return False
    inp = event.get("input") or {}
    headers = inp.get("headers") or {}
    token = (
        str(inp.get("token") or "").strip()
        or str(headers.get("x-gpu-worker-token") or "").strip()
        or str(headers.get("authorization") or "").replace("Bearer ", "").strip()
    )
    return token == expected


def _ckpt_dir() -> str:
    return os.environ.get("WAN_CKPT_DIR", "/models/Wan2.2-TI2V-5B")


def _weights_ready(ckpt: str) -> bool:
    return os.path.isfile(os.path.join(ckpt, CKPT_MARKER)) and os.path.isfile(
        os.path.join(ckpt, "config.json")
    )


def _disk_free_gb(path: str) -> float | None:
    try:
        usage = shutil.disk_usage(path if os.path.isdir(path) else os.path.dirname(path) or "/")
        return round(usage.free / (1024**3), 2)
    except Exception:
        return None


def _cuda_info() -> dict[str, Any]:
    try:
        import torch

        ok = bool(torch.cuda.is_available())
        name = torch.cuda.get_device_name(0) if ok else None
        vram = round(torch.cuda.get_device_properties(0).total_memory / (1024**3), 2) if ok else None
        return {"cuda": ok, "gpu": name, "vramGb": vram}
    except Exception as e:
        return {"cuda": False, "error": str(e)[:200]}


def _ensure_python_deps() -> None:
    needed = ("einops", "decord", "peft", "librosa")
    missing = []
    for name in needed:
        try:
            __import__(name)
        except ImportError:
            missing.append(name)
    if not missing:
        return
    print(json.dumps({"event": "pip_install", "packages": missing}), flush=True)
    subprocess.check_call(
        [
            os.environ.get("WAN_PYTHON", "python3"),
            "-m",
            "pip",
            "install",
            "--no-cache-dir",
            "einops",
            "decord",
            "peft",
            "librosa",
            "soundfile",
        ]
    )


def _download_weights(ckpt: str) -> None:
    os.makedirs(ckpt, exist_ok=True)
    env = os.environ.copy()
    env.setdefault("HF_HOME", "/models/hf-home")
    env.setdefault("HF_HUB_CACHE", "/models/hf-home/hub")
    print(json.dumps({"event": "wan_weights_download_start", "ckpt": ckpt}), flush=True)
    subprocess.check_call(
        [
            "huggingface-cli",
            "download",
            "Wan-AI/Wan2.2-TI2V-5B",
            "--local-dir",
            ckpt,
        ],
        env=env,
    )
    shutil.rmtree(env["HF_HOME"], ignore_errors=True)


def _health(action: str) -> dict[str, Any]:
    ckpt = _ckpt_dir()
    return {
        "ok": True,
        "action": action,
        "engine": "wan",
        "model": "Wan2.2-TI2V-5B",
        "ckpt": ckpt,
        "weightsReady": _weights_ready(ckpt),
        "diskFreeGb": _disk_free_gb("/"),
        **_cuda_info(),
    }


def _progress(event: dict, message: str) -> None:
    try:
        runpod.serverless.progress_update(event, message)
    except Exception:
        print(json.dumps({"event": "progress", "message": message}), flush=True)


def handler(event: dict[str, Any]) -> dict[str, Any]:
    t0 = time.time()
    if not _token_ok(event):
        return {"ok": False, "error": "Unauthorized", "code": "GPU_WORKER_AUTH_FAILED"}

    inp = event.get("input") or {}
    action = str(inp.get("action") or "generate").lower()
    if action in ("health", "ready"):
        return _health(action)

    prompt = str(inp.get("prompt") or "").strip()
    if not prompt:
        return {"ok": False, "error": "missing prompt"}

    job_id = str(inp.get("job_id") or f"runpod_{int(time.time())}")
    safe_id = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in job_id)[:80]
    ckpt = _ckpt_dir()
    try:
        if not _weights_ready(ckpt):
            _progress(event, "downloading Wan2.2-TI2V-5B weights")
            _download_weights(ckpt)
        if not _weights_ready(ckpt):
            return {"ok": False, "error": "checkpoint_missing", "ckpt": ckpt, "code": "WAN_NOT_INSTALLED"}
        _ensure_python_deps()
    except Exception as e:
        return {"ok": False, "error": f"weight_download_failed: {e}"[:500], "code": "WAN_WEIGHTS_DOWNLOAD"}

    _progress(event, "generating")
    out_dir = "/tmp/automedia-wan-out"
    os.makedirs(out_dir, exist_ok=True)
    out_mp4 = os.path.join(out_dir, f"{safe_id}.mp4")
    meta_out = out_mp4 + ".meta.json"
    image = str(inp.get("image_path") or inp.get("image") or "").strip()
    steps = int(inp.get("steps") or os.environ.get("WAN_SAMPLE_STEPS") or 0)
    frame_num = int(inp.get("frame_num") or os.environ.get("WAN_FRAME_NUM") or 0)
    size = str(inp.get("size") or os.environ.get("WAN_SIZE") or "1280*704")

    cmd = [
        "python3",
        "/app/server/gpuWorker/wan/run_ti2v.py",
        "--prompt",
        prompt,
        "--output",
        out_mp4,
        "--meta-out",
        meta_out,
        "--size",
        size,
        "--seed",
        str(inp.get("seed") or 42),
        "--repo-dir",
        os.environ.get("WAN_REPO_DIR", "/opt/Wan2.2"),
        "--ckpt-dir",
        ckpt,
    ]
    if image:
        cmd.extend(["--image", image])
    if steps > 0:
        cmd.extend(["--steps", str(steps)])
    if frame_num > 0:
        cmd.extend(["--frame-num", str(frame_num)])

    proc = subprocess.run(cmd, capture_output=True, text=True)
    meta: dict[str, Any] = {}
    try:
        with open(meta_out, "r", encoding="utf-8") as f:
            meta = json.load(f)
    except Exception:
        meta = {}

    combined = f"{proc.stdout or ''}\n{proc.stderr or ''}"
    oom = "OutOfMemoryError" in combined or "CUDA out of memory" in combined
    video_b64 = None
    video_bytes = 0
    if os.path.isfile(out_mp4):
        video_bytes = os.path.getsize(out_mp4)
        if video_bytes <= MAX_VIDEO_BYTES:
            with open(out_mp4, "rb") as f:
                video_b64 = base64.b64encode(f.read()).decode("ascii")

    ok = proc.returncode == 0 and bool(meta.get("ok")) and bool(video_b64) and not oom
    err = None
    if oom:
        err = "GPU_OOM"
    elif not ok and not video_b64 and video_bytes > MAX_VIDEO_BYTES:
        err = "video_too_large_for_job_output"
    elif proc.returncode != 0:
        err = f"generate_exit_{proc.returncode}"

    return {
        "ok": ok,
        "job_id": job_id,
        "returncode": proc.returncode,
        "code": "GPU_OOM" if oom else (None if ok else "WAN_INFER_FAILED"),
        "error": err,
        "meta": meta,
        "stderr_tail": (proc.stderr or "")[-600:],
        "wallSec": round(time.time() - t0, 3),
        "video_bytes": video_bytes,
        "video_base64": video_b64,
        "cuda": _cuda_info(),
    }


runpod.serverless.start({"handler": handler})
