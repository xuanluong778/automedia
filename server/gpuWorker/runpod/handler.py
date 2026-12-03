"""
RunPod Serverless job handler for AutoMedia Wan 2.2 TI2V-5B.

Uses in-process warm WanTI2V (wan_runtime) so multi-segment 10s jobs
load the model once. Falls back to subprocess run_ti2v.py if import fails.

Input (event["input"]):
  action: "health" | "ready" | "generate" (default generate)
  token: GPU_WORKER_TOKEN (required; never logged)
  prompt / segments: [{prompt, seed, frame_num, steps}, ...]
  job_id, seed, steps, frame_num, size, image (optional)

Output:
  generate: ok, meta, timing, video_base64 (playable MP4), no secrets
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

MAX_VIDEO_BYTES = 12_000_000  # RunPod serverless drops oversized job outputs silently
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
        "warmPipeline": True,
        **_cuda_info(),
    }


def _progress(event: dict, message: str) -> None:
    try:
        runpod.serverless.progress_update(event, message)
    except Exception:
        print(json.dumps({"event": "progress", "message": message}), flush=True)


def _encode_mp4(path: str) -> tuple[str | None, int, int]:
    """Return (base64, bytes, encode_ms). Compress until under RunPod return limit."""
    t0 = time.time()
    if not os.path.isfile(path):
        return None, 0, 0
    video_bytes = os.path.getsize(path)
    if video_bytes > MAX_VIDEO_BYTES:
        for crf in (23, 26, 28, 30):
            compressed = f"{path}.crf{crf}.mp4"
            try:
                subprocess.check_call(
                    [
                        "ffmpeg",
                        "-y",
                        "-i",
                        path,
                        "-c:v",
                        "libx264",
                        "-preset",
                        "fast",
                        "-crf",
                        str(crf),
                        "-an",
                        "-movflags",
                        "+faststart",
                        "-pix_fmt",
                        "yuv420p",
                        compressed,
                    ],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                if os.path.isfile(compressed):
                    new_size = os.path.getsize(compressed)
                    if new_size < video_bytes:
                        os.replace(compressed, path)
                        video_bytes = new_size
                    else:
                        os.unlink(compressed)
                    if video_bytes <= MAX_VIDEO_BYTES:
                        break
            except Exception as e:
                print(json.dumps({"event": "compress_failed", "crf": crf, "error": str(e)[:200]}), flush=True)
    if video_bytes > MAX_VIDEO_BYTES:
        print(
            json.dumps(
                {
                    "event": "video_too_large",
                    "video_bytes": video_bytes,
                    "limit": MAX_VIDEO_BYTES,
                }
            ),
            flush=True,
        )
        return None, video_bytes, int((time.time() - t0) * 1000)
    with open(path, "rb") as f:
        b64 = base64.b64encode(f.read()).decode("ascii")
    return b64, video_bytes, int((time.time() - t0) * 1000)


def _generate_warm(inp: dict, event: dict, out_dir: str, safe_id: str) -> dict[str, Any]:
    import importlib.util

    runtime_path = "/app/server/gpuWorker/wan/wan_runtime.py"
    spec = importlib.util.spec_from_file_location("wan_runtime", runtime_path)
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load {runtime_path}")
    wan_runtime = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(wan_runtime)
    ckpt = _ckpt_dir()
    size = str(inp.get("size") or os.environ.get("WAN_SIZE") or "1280*704")
    steps = int(inp.get("steps") or os.environ.get("WAN_SAMPLE_STEPS") or 0) or None
    frame_num = int(inp.get("frame_num") or os.environ.get("WAN_FRAME_NUM") or 0) or None
    fast_infer = bool(inp.get("fast_infer")) or str(os.environ.get("WAN_FAST_INFER") or "").strip().lower() in (
        "1",
        "true",
        "yes",
        "on",
    )
    profile = bool(inp.get("profile")) or fast_infer or str(os.environ.get("WAN_PROFILE") or "").strip().lower() in (
        "1",
        "true",
        "yes",
        "on",
    )
    segments_in = inp.get("segments")
    if isinstance(segments_in, list) and len(segments_in) >= 1:
        segs = []
        for i, s in enumerate(segments_in):
            if not isinstance(s, dict):
                continue
            segs.append(
                {
                    "prompt": str(s.get("prompt") or inp.get("prompt") or ""),
                    "seed": int(s.get("seed") or (int(inp.get("seed") or 42) + i)),
                    "steps": int(s.get("steps") or steps or 0) or steps,
                    "frame_num": int(s.get("frame_num") or frame_num or 0) or frame_num,
                    "size": str(s.get("size") or size),
                    "image": str(s.get("image") or inp.get("image") or "") or None,
                    "n_prompt": str(s.get("n_prompt") or inp.get("n_prompt") or "") or None,
                    "guide_scale": float(s["guide_scale"])
                    if s.get("guide_scale") is not None
                    else (float(inp["guide_scale"]) if inp.get("guide_scale") is not None else None),
                    "sample_shift": float(s["sample_shift"])
                    if s.get("sample_shift") is not None
                    else (float(inp["sample_shift"]) if inp.get("sample_shift") is not None else None),
                }
            )
        if not segs:
            return {"ok": False, "error": "empty_segments"}
        concat_out = os.path.join(out_dir, f"{safe_id}_final.mp4") if len(segs) > 1 else None
        _progress(event, f"generating {len(segs)} segments ({'fast' if fast_infer else 'baseline'})")
        batch = wan_runtime.generate_segments(
            segments=segs,
            out_dir=out_dir,
            ckpt_dir=ckpt,
            size=size,
            steps=steps,
            frame_num=frame_num,
            concat_output=concat_out,
            fast_infer=fast_infer,
            profile=profile,
        )
        if not batch.get("ok"):
            return {
                "ok": False,
                "error": batch.get("error") or "segment_batch_failed",
                "code": "WAN_INFER_FAILED",
                "meta": batch,
                "timing": {
                    "MODEL_LOAD_MS": batch.get("MODEL_LOAD_MS"),
                    "WAN_INFERENCE_MS": batch.get("WAN_INFERENCE_MS"),
                    "CONCAT_MS": batch.get("CONCAT_MS"),
                    "SEGMENT_TOTAL_MS": batch.get("SEGMENT_TOTAL_MS"),
                },
                "profile": (batch.get("profiles") or [None])[0],
            }
        final_path = batch.get("final_path") or (batch.get("paths") or [None])[0]
        return {
            "ok": True,
            "path": final_path,
            "meta": {
                "ok": True,
                "model": "Wan2.2-TI2V-5B",
                "engine": "wan_runtime_warm",
                "fast_infer": fast_infer,
                "segmentCount": len(segs),
                "merged": bool(concat_out),
                **{k: batch.get(k) for k in ("MODEL_LOAD_MS", "WAN_INFERENCE_MS", "CONCAT_MS", "SEGMENT_TOTAL_MS")},
                "profiles": batch.get("profiles"),
            },
            "timing": {
                "MODEL_LOAD_MS": batch.get("MODEL_LOAD_MS"),
                "WAN_INFERENCE_MS": batch.get("WAN_INFERENCE_MS"),
                "CONCAT_MS": batch.get("CONCAT_MS"),
                "SEGMENT_TOTAL_MS": batch.get("SEGMENT_TOTAL_MS"),
            },
            "profile": (batch.get("profiles") or [None])[0],
        }

    # Single clip
    out_mp4 = os.path.join(out_dir, f"{safe_id}.mp4")
    _progress(event, f"generating ({'fast' if fast_infer else 'baseline'})")
    r = wan_runtime.generate_one(
        prompt=str(inp.get("prompt") or ""),
        output=out_mp4,
        ckpt_dir=ckpt,
        size=size,
        seed=int(inp.get("seed") or 42),
        steps=steps,
        frame_num=frame_num,
        image=str(inp.get("image_path") or inp.get("image") or "") or None,
        fast_infer=fast_infer,
        profile=profile,
        guide_scale=float(inp["guide_scale"]) if inp.get("guide_scale") is not None else None,
        sample_shift=float(inp["sample_shift"]) if inp.get("sample_shift") is not None else None,
        n_prompt=str(inp.get("n_prompt") or "") or None,
    )
    return {
        "ok": bool(r.get("ok")),
        "path": out_mp4 if r.get("ok") else None,
        "error": None if r.get("ok") else "generate_failed",
        "code": None if r.get("ok") else "WAN_INFER_FAILED",
        "meta": {
            "ok": bool(r.get("ok")),
            "model": "Wan2.2-TI2V-5B",
            "engine": "wan_runtime_warm",
            "fast_infer": fast_infer,
            "inferenceTimeSec": round((r.get("WAN_INFERENCE_MS") or 0) / 1000, 3),
            **{k: r.get(k) for k in ("MODEL_LOAD_MS", "WAN_INFERENCE_MS", "steps", "frame_num", "size", "seed")},
            "profile": r.get("profile"),
        },
        "timing": {
            "MODEL_LOAD_MS": r.get("MODEL_LOAD_MS"),
            "WAN_INFERENCE_MS": r.get("WAN_INFERENCE_MS"),
            "SEGMENT_TOTAL_MS": r.get("WAN_INFERENCE_MS"),
            **(r.get("profile") or {}),
        },
        "profile": r.get("profile"),
    }


def _generate_subprocess(inp: dict, event: dict, out_dir: str, safe_id: str) -> dict[str, Any]:
    """Legacy fallback: one subprocess per clip (reloads model)."""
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
        str(inp.get("prompt") or ""),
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
        _ckpt_dir(),
    ]
    if image:
        cmd.extend(["--image", image])
    if steps > 0:
        cmd.extend(["--steps", str(steps)])
    if frame_num > 0:
        cmd.extend(["--frame-num", str(frame_num)])
    _progress(event, "generating")
    t0 = time.time()
    proc = subprocess.run(cmd, capture_output=True, text=True)
    infer_ms = int((time.time() - t0) * 1000)
    meta: dict[str, Any] = {}
    try:
        with open(meta_out, "r", encoding="utf-8") as f:
            meta = json.load(f)
    except Exception:
        meta = {}
    combined = f"{proc.stdout or ''}\n{proc.stderr or ''}"
    oom = "OutOfMemoryError" in combined or "CUDA out of memory" in combined
    ok = proc.returncode == 0 and bool(meta.get("ok")) and not oom and os.path.isfile(out_mp4)
    return {
        "ok": ok,
        "path": out_mp4 if ok else None,
        "error": "GPU_OOM" if oom else (None if ok else f"generate_exit_{proc.returncode}"),
        "code": "GPU_OOM" if oom else (None if ok else "WAN_INFER_FAILED"),
        "meta": {**meta, "engine": "run_ti2v_subprocess", "WAN_INFERENCE_MS": infer_ms},
        "timing": {"MODEL_LOAD_MS": None, "WAN_INFERENCE_MS": infer_ms},
        "stderr_tail": (proc.stderr or "")[-600:],
    }


def handler(event: dict[str, Any]) -> dict[str, Any]:
    try:
        return _handler_impl(event)
    except Exception as e:
        print(json.dumps({"event": "handler_crash", "error": str(e)[:500]}), flush=True)
        return {
            "ok": False,
            "error": f"handler_crash: {e}"[:500],
            "code": "WAN_HANDLER_CRASH",
            "cuda": _cuda_info(),
        }


def _handler_impl(event: dict[str, Any]) -> dict[str, Any]:
    t0 = time.time()
    if not _token_ok(event):
        return {"ok": False, "error": "Unauthorized", "code": "GPU_WORKER_AUTH_FAILED"}

    inp = event.get("input") or {}
    action = str(inp.get("action") or "generate").lower()
    if action in ("health", "ready"):
        return _health(action)

    prompt = str(inp.get("prompt") or "").strip()
    segments = inp.get("segments") if isinstance(inp.get("segments"), list) else None
    if not prompt and not segments:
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

    out_dir = "/tmp/automedia-wan-out"
    os.makedirs(out_dir, exist_ok=True)

    use_warm = str(os.environ.get("WAN_WARM_PIPELINE", "1")).strip().lower() not in (
        "0",
        "false",
        "no",
        "off",
    )
    gen: dict[str, Any]
    if use_warm:
        try:
            gen = _generate_warm(inp, event, out_dir, safe_id)
        except Exception as e:
            print(json.dumps({"event": "warm_pipeline_fallback", "error": str(e)[:400]}), flush=True)
            gen = _generate_subprocess(inp, event, out_dir, safe_id)
    else:
        gen = _generate_subprocess(inp, event, out_dir, safe_id)

    video_b64 = None
    video_bytes = 0
    encode_ms = 0
    if gen.get("ok") and gen.get("path"):
        video_b64, video_bytes, encode_ms = _encode_mp4(gen["path"])

    oom = gen.get("code") == "GPU_OOM" or gen.get("error") == "GPU_OOM"
    ok = bool(gen.get("ok")) and bool(video_b64) and not oom
    err = gen.get("error")
    if ok:
        err = None
    elif not video_b64 and video_bytes > MAX_VIDEO_BYTES:
        err = "video_too_large_for_job_output"

    timing = {
        **(gen.get("timing") or {}),
        "ENCODE_MS": encode_ms,
        "TOTAL_MS": int((time.time() - t0) * 1000),
    }
    print(
        json.dumps(
            {"event": "JOB_TIMING", **timing, "ok": ok, "job_id": job_id, "profile": gen.get("profile")},
            ensure_ascii=False,
        ),
        flush=True,
    )

    return {
        "ok": ok,
        "job_id": job_id,
        "code": "GPU_OOM" if oom else (None if ok else (gen.get("code") or "WAN_INFER_FAILED")),
        "error": err,
        "meta": gen.get("meta") or {},
        "timing": timing,
        "profile": gen.get("profile"),
        "stderr_tail": gen.get("stderr_tail"),
        "wallSec": round(time.time() - t0, 3),
        "video_bytes": video_bytes,
        "video_base64": video_b64,
        "cuda": _cuda_info(),
    }


runpod.serverless.start({"handler": handler})
