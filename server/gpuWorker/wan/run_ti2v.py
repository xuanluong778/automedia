#!/usr/bin/env python3
"""
Wan 2.2 TI2V-5B runner for AutoMedia GPU Worker.
Invokes official Wan2.2 generate.py — does not re-implement the model.

Expected env / args:
  --repo-dir   clone of https://github.com/Wan-Video/Wan2.2
  --ckpt-dir   Wan-AI/Wan2.2-TI2V-5B weights
  --prompt --output --size 1280*704 --seed [--image] [--steps] [--warmup-only]

OOM is caught and reported via JSON meta + non-zero exit without killing the host Node worker
(the process may still die on hard CUDA abort; Node treats that as failed job).
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
import traceback


def write_meta(path: str, payload: dict) -> None:
    if not path:
        return
    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)


def try_vram_gb() -> float | None:
    try:
        import torch

        if not torch.cuda.is_available():
            return None
        return round(torch.cuda.max_memory_allocated() / (1024**3), 3)
    except Exception:
        return None


def warmup_only() -> int:
    try:
        import torch

        ok = torch.cuda.is_available()
        print(json.dumps({"warmup": True, "cuda": ok}))
        return 0 if ok else 2
    except Exception as e:
        print(f"warmup failed: {e}", file=sys.stderr)
        return 2


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--warmup-only", action="store_true")
    ap.add_argument("--repo-dir", default=os.environ.get("WAN_REPO_DIR", ""))
    ap.add_argument("--ckpt-dir", default=os.environ.get("WAN_CKPT_DIR", ""))
    ap.add_argument("--prompt", default="")
    ap.add_argument("--output", default="")
    ap.add_argument("--meta-out", default="")
    ap.add_argument("--size", default=os.environ.get("WAN_SIZE", "1280*704"))
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--image", default="")
    ap.add_argument("--steps", type=int, default=0)
    ap.add_argument("--frame-num", type=int, default=0)
    args = ap.parse_args()

    if args.warmup_only:
        return warmup_only()

    repo = args.repo_dir or os.environ.get("WAN_REPO_DIR", "")
    ckpt = args.ckpt_dir or os.environ.get("WAN_CKPT_DIR", "")
    if not repo or not ckpt:
        write_meta(args.meta_out, {"ok": False, "error": "missing_repo_or_ckpt"})
        print("WAN_REPO_DIR / WAN_CKPT_DIR required", file=sys.stderr)
        return 2
    gen_py = os.path.join(repo, "generate.py")
    if not os.path.isfile(gen_py):
        write_meta(args.meta_out, {"ok": False, "error": "generate.py_missing"})
        print(f"missing {gen_py}", file=sys.stderr)
        return 2
    if not args.prompt or not args.output:
        write_meta(args.meta_out, {"ok": False, "error": "missing_prompt_or_output"})
        return 2

    cmd = [
        sys.executable,
        gen_py,
        "--task",
        "ti2v-5B",
        "--size",
        args.size,
        "--ckpt_dir",
        ckpt,
        "--offload_model",
        "True",
        "--convert_model_dtype",
        "--t5_cpu",
        "--prompt",
        args.prompt,
        "--save_file",
        args.output,
        "--base_seed",
        str(args.seed),
    ]
    if args.image:
        cmd.extend(["--image", args.image])
    if args.steps and args.steps > 0:
        cmd.extend(["--sample_steps", str(args.steps)])
    if args.frame_num and args.frame_num > 0:
        cmd.extend(["--frame_num", str(args.frame_num)])

    t0 = time.time()
    try:
        # Reset peak mem tracking if torch present
        try:
            import torch

            if torch.cuda.is_available():
                torch.cuda.reset_peak_memory_stats()
        except Exception:
            pass

        proc = subprocess.run(
            cmd,
            cwd=repo,
            capture_output=True,
            text=True,
            env={**os.environ, "PYTHONUNBUFFERED": "1"},
        )
        elapsed = time.time() - t0
        out = (proc.stdout or "") + "\n" + (proc.stderr or "")
        if "OutOfMemoryError" in out or "CUDA out of memory" in out:
            write_meta(
                args.meta_out,
                {
                    "ok": False,
                    "error": "GPU_OOM",
                    "inferenceTimeSec": round(elapsed, 3),
                    "vramPeakGb": try_vram_gb(),
                },
            )
            print(out[-2000:], file=sys.stderr)
            return 3

        if proc.returncode != 0:
            write_meta(
                args.meta_out,
                {
                    "ok": False,
                    "error": f"generate_exit_{proc.returncode}",
                    "inferenceTimeSec": round(elapsed, 3),
                    "stderrTail": (proc.stderr or "")[-800:],
                },
            )
            print(proc.stderr or proc.stdout, file=sys.stderr)
            return proc.returncode or 1

        if not os.path.isfile(args.output) or os.path.getsize(args.output) < 1024:
            write_meta(args.meta_out, {"ok": False, "error": "missing_output_mp4"})
            return 4

        write_meta(
            args.meta_out,
            {
                "ok": True,
                "model": "Wan2.2-TI2V-5B",
                "inferenceTimeSec": round(elapsed, 3),
                "vramPeakGb": try_vram_gb(),
                "seed": args.seed,
                "steps": args.steps or None,
                "size": args.size,
                "mode": "i2v" if args.image else "t2v",
            },
        )
        print(json.dumps({"ok": True, "output": args.output, "seconds": round(elapsed, 3)}))
        return 0
    except Exception as e:
        write_meta(
            args.meta_out,
            {"ok": False, "error": str(e), "trace": traceback.format_exc()[-1000:]},
        )
        print(traceback.format_exc(), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
