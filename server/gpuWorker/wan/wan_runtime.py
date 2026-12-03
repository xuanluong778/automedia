"""
In-process Wan 2.2 TI2V-5B runtime with warm model reuse + optional fast path.

Default (production-safe on 24GB):
  offload_model=True, t5_cpu=True, init_on_cpu=True  (official 4090 recipe)

Experimental fast path (input.fast_infer / WAN_FAST_INFER=1):
  keep DiT on GPU (offload_model=False, init_on_cpu=False), TF32, optional compile
  Still keeps T5 on CPU by default to avoid OOM with UMT5-XXL on 24GB.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from typing import Any

# Wan2.2 repo + AutoMedia app roots for imports inside RunPod container.
_REPO = os.environ.get("WAN_REPO_DIR", "/opt/Wan2.2")
if _REPO and _REPO not in sys.path:
    sys.path.insert(0, _REPO)
if "/app" not in sys.path:
    sys.path.insert(0, "/app")

_PIPELINE = None
_PIPELINE_CKPT = None
_PIPELINE_LOAD_MS = 0
_PIPELINE_FAST = None
_CUDA_FLAGS_APPLIED = False


def _log(event: str, **kwargs: Any) -> None:
    print(json.dumps({"event": event, **kwargs}, ensure_ascii=False), flush=True)


def _env_bool(name: str, default: bool = False) -> bool:
    v = str(os.environ.get(name, "")).strip().lower()
    if not v:
        return default
    return v in ("1", "true", "yes", "on")


def apply_cuda_fast_flags() -> dict[str, Any]:
    """Enable TF32 / cuDNN autotune — no quality change for diffusion BF16 path."""
    global _CUDA_FLAGS_APPLIED
    info: dict[str, Any] = {"applied": False}
    try:
        import torch

        if not torch.cuda.is_available():
            return info
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True
        torch.backends.cudnn.benchmark = True
        try:
            torch.set_float32_matmul_precision("high")
        except Exception:
            pass
        _CUDA_FLAGS_APPLIED = True
        info.update(
            {
                "applied": True,
                "tf32": True,
                "cudnn_benchmark": True,
                "device": torch.cuda.get_device_name(0),
                "vramGb": round(torch.cuda.get_device_properties(0).total_memory / (1024**3), 2),
                "torch": torch.__version__,
                "cuda": torch.version.cuda,
            }
        )
    except Exception as e:
        info["error"] = str(e)[:200]
    return info


def attention_backend_info() -> dict[str, Any]:
    info: dict[str, Any] = {"flash_attn2": False, "flash_attn3": False, "sdpa": True}
    try:
        from wan.modules.attention import FLASH_ATTN_2_AVAILABLE, FLASH_ATTN_3_AVAILABLE

        info["flash_attn2"] = bool(FLASH_ATTN_2_AVAILABLE)
        info["flash_attn3"] = bool(FLASH_ATTN_3_AVAILABLE)
        info["backend"] = (
            "flash_attn3"
            if FLASH_ATTN_3_AVAILABLE
            else "flash_attn2"
            if FLASH_ATTN_2_AVAILABLE
            else "sdpa"
        )
    except Exception as e:
        info["backend"] = "sdpa"
        info["error"] = str(e)[:120]
    return info


def reset_pipeline() -> None:
    global _PIPELINE, _PIPELINE_CKPT, _PIPELINE_LOAD_MS, _PIPELINE_FAST
    _PIPELINE = None
    _PIPELINE_CKPT = None
    _PIPELINE_LOAD_MS = 0
    _PIPELINE_FAST = None
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass


def get_pipeline(
    ckpt_dir: str,
    *,
    t5_cpu: bool = True,
    convert_dtype: bool = True,
    init_on_cpu: bool = True,
    fast_infer: bool = False,
):
    """Return warm WanTI2V singleton (loads once per process/mode)."""
    global _PIPELINE, _PIPELINE_CKPT, _PIPELINE_LOAD_MS, _PIPELINE_FAST
    ckpt_dir = os.path.abspath(ckpt_dir)
    mode_key = f"{ckpt_dir}|fast={int(fast_infer)}|t5cpu={int(t5_cpu)}|initcpu={int(init_on_cpu)}"
    if _PIPELINE is not None and _PIPELINE_CKPT == mode_key:
        return _PIPELINE, 0

    # Mode change → drop previous weights from VRAM/RAM.
    if _PIPELINE is not None:
        reset_pipeline()

    apply_cuda_fast_flags()
    t0 = time.time()
    _log(
        "MODEL_LOAD_START",
        ckpt=ckpt_dir,
        fast_infer=fast_infer,
        t5_cpu=t5_cpu,
        init_on_cpu=init_on_cpu,
        attention=attention_backend_info(),
    )
    import wan
    from wan.configs import WAN_CONFIGS

    cfg = WAN_CONFIGS["ti2v-5B"]
    _PIPELINE = wan.WanTI2V(
        config=cfg,
        checkpoint_dir=ckpt_dir,
        device_id=0,
        rank=0,
        t5_fsdp=False,
        dit_fsdp=False,
        use_sp=False,
        t5_cpu=t5_cpu,
        init_on_cpu=init_on_cpu,
        convert_model_dtype=convert_dtype,
    )

    # Optional compile (experimental) — only on fast path, after first load.
    if fast_infer and _env_bool("WAN_TORCH_COMPILE", False):
        try:
            import torch

            _PIPELINE.model = torch.compile(_PIPELINE.model, mode="reduce-overhead")
            _log("TORCH_COMPILE_DONE")
        except Exception as e:
            _log("TORCH_COMPILE_SKIP", error=str(e)[:200])

    _PIPELINE_CKPT = mode_key
    _PIPELINE_FAST = fast_infer
    _PIPELINE_LOAD_MS = int((time.time() - t0) * 1000)
    _log(
        "MODEL_LOAD_DONE",
        MODEL_LOAD_MS=_PIPELINE_LOAD_MS,
        param_dtype=str(getattr(cfg, "param_dtype", None)),
        attention=attention_backend_info(),
    )
    return _PIPELINE, _PIPELINE_LOAD_MS


class _PhaseTimer:
    def __init__(self) -> None:
        self.ms: dict[str, float] = {}
        self._t0: dict[str, float] = {}
        self.forward_calls = 0
        self.forward_ms = 0.0

    def start(self, name: str) -> None:
        self._t0[name] = time.time()

    def stop(self, name: str) -> None:
        t0 = self._t0.pop(name, None)
        if t0 is None:
            return
        self.ms[name] = self.ms.get(name, 0.0) + (time.time() - t0) * 1000

    def as_int(self) -> dict[str, int]:
        return {k: int(v) for k, v in self.ms.items()}


def _install_profile_hooks(pipe, timer: _PhaseTimer):
    """Count DiT forwards + time T5 encode / VAE decode without changing Wan source."""
    model = pipe.model
    orig_forward = model.forward

    def timed_forward(*args, **kwargs):
        t0 = time.time()
        out = orig_forward(*args, **kwargs)
        timer.forward_ms += (time.time() - t0) * 1000
        timer.forward_calls += 1
        return out

    model.forward = timed_forward  # type: ignore

    vae = pipe.vae
    orig_decode = vae.decode

    def timed_decode(*args, **kwargs):
        timer.start("VAE_DECODE_MS")
        try:
            return orig_decode(*args, **kwargs)
        finally:
            timer.stop("VAE_DECODE_MS")

    vae.decode = timed_decode  # type: ignore

    # T5EncoderModel is callable; wrap __call__ for accurate TEXT_ENCODER_MS.
    text_encoder = getattr(pipe, "text_encoder", None)
    orig_text_call = None
    if text_encoder is not None and callable(text_encoder):
        orig_text_call = text_encoder.__call__

        def timed_text(*args, **kwargs):
            timer.start("TEXT_ENCODER_MS")
            try:
                return orig_text_call(*args, **kwargs)
            finally:
                timer.stop("TEXT_ENCODER_MS")

        text_encoder.__call__ = timed_text  # type: ignore

    def restore():
        model.forward = orig_forward  # type: ignore
        vae.decode = orig_decode  # type: ignore
        if text_encoder is not None and orig_text_call is not None:
            text_encoder.__call__ = orig_text_call  # type: ignore

    return restore


class _GpuUtilSampler:
    """Sample nvidia-smi utilization during inference (best-effort)."""

    def __init__(self, interval_s: float = 2.0) -> None:
        self.interval_s = interval_s
        self.samples: list[float] = []
        self._stop = False
        self._thread = None

    def start(self) -> None:
        import threading

        def loop():
            while not self._stop:
                try:
                    out = subprocess.check_output(
                        [
                            "nvidia-smi",
                            "--query-gpu=utilization.gpu",
                            "--format=csv,noheader,nounits",
                        ],
                        stderr=subprocess.DEVNULL,
                        text=True,
                        timeout=2,
                    )
                    for line in out.strip().splitlines():
                        self.samples.append(float(line.strip()))
                        break
                except Exception:
                    pass
                time.sleep(self.interval_s)

        self._thread = threading.Thread(target=loop, daemon=True)
        self._thread.start()

    def stop(self) -> float | None:
        self._stop = True
        if self._thread is not None:
            self._thread.join(timeout=3)
        if not self.samples:
            return None
        return round(sum(self.samples) / len(self.samples), 1)


def _vram_peak_gb() -> float | None:
    try:
        import torch

        if not torch.cuda.is_available():
            return None
        return round(torch.cuda.max_memory_allocated() / (1024**3), 3)
    except Exception:
        return None


def resolve_infer_flags(fast_infer: bool | None = None) -> dict[str, Any]:
    """Resolve offload/t5/init flags. Production default stays official 24GB recipe."""
    if fast_infer is None:
        fast_infer = _env_bool("WAN_FAST_INFER", False)
    if fast_infer:
        return {
            "fast_infer": True,
            # Keep DiT resident on GPU for the whole denoise loop + VAE.
            "offload_model": _env_bool("WAN_OFFLOAD_MODEL", False),
            "t5_cpu": _env_bool("WAN_T5_CPU", True),  # UMT5-XXL still on CPU by default
            "init_on_cpu": _env_bool("WAN_INIT_ON_CPU", False),
        }
    return {
        "fast_infer": False,
        "offload_model": _env_bool("WAN_OFFLOAD_MODEL", True),
        "t5_cpu": _env_bool("WAN_T5_CPU", True),
        "init_on_cpu": _env_bool("WAN_INIT_ON_CPU", True),
    }


def generate_one(
    *,
    prompt: str,
    output: str,
    ckpt_dir: str,
    size: str = "1280*704",
    seed: int = 42,
    steps: int | None = None,
    frame_num: int | None = None,
    image: str | None = None,
    offload_model: bool | None = None,
    t5_cpu: bool | None = None,
    fast_infer: bool | None = None,
    profile: bool = False,
    guide_scale: float | None = None,
    sample_shift: float | None = None,
    n_prompt: str | None = None,
) -> dict[str, Any]:
    """Generate one MP4 using the warm pipeline."""
    import torch
    from PIL import Image
    from wan.configs import MAX_AREA_CONFIGS, SIZE_CONFIGS, WAN_CONFIGS
    from wan.utils.utils import save_video

    flags = resolve_infer_flags(fast_infer)
    if offload_model is not None:
        flags["offload_model"] = bool(offload_model)
    if t5_cpu is not None:
        flags["t5_cpu"] = bool(t5_cpu)

    pipe, load_ms = get_pipeline(
        ckpt_dir,
        t5_cpu=flags["t5_cpu"],
        convert_dtype=True,
        init_on_cpu=flags["init_on_cpu"],
        fast_infer=flags["fast_infer"],
    )
    cfg = WAN_CONFIGS["ti2v-5B"]
    img = None
    if image:
        img = Image.open(image).convert("RGB")

    sample_steps = int(steps) if steps and int(steps) > 0 else cfg.sample_steps
    frames = int(frame_num) if frame_num and int(frame_num) > 0 else cfg.frame_num
    gscale = float(guide_scale) if guide_scale and float(guide_scale) > 0 else float(cfg.sample_guide_scale)
    shift = float(sample_shift) if sample_shift and float(sample_shift) > 0 else float(cfg.sample_shift)
    neg = str(n_prompt).strip() if n_prompt else ""

    timer = _PhaseTimer()
    restore_hooks = None
    do_profile = profile or _env_bool("WAN_PROFILE", False) or flags["fast_infer"]
    if do_profile:
        restore_hooks = _install_profile_hooks(pipe, timer)

    # Prefer Flash / mem-efficient SDPA kernels when available (no quality change).
    try:
        if hasattr(torch.backends.cuda, "enable_flash_sdp"):
            torch.backends.cuda.enable_flash_sdp(True)
        if hasattr(torch.backends.cuda, "enable_mem_efficient_sdp"):
            torch.backends.cuda.enable_mem_efficient_sdp(True)
        if hasattr(torch.backends.cuda, "enable_math_sdp"):
            torch.backends.cuda.enable_math_sdp(True)
    except Exception:
        pass

    if torch.cuda.is_available():
        torch.cuda.reset_peak_memory_stats()
        torch.cuda.synchronize()

    util_sampler = _GpuUtilSampler(interval_s=2.0) if do_profile else None
    if util_sampler:
        util_sampler.start()

    t0 = time.time()
    wan_config_log = {
        "steps": sample_steps,
        "guide_scale": gscale,
        "sample_shift": shift,
        "frame_num": frames,
        "size": size,
        "seed": seed,
        "sampler": "unipc",
        "precision": str(getattr(cfg, "param_dtype", "bf16")),
        "has_negative": bool(neg),
        "prompt_chars": len(prompt or ""),
        "neg_chars": len(neg),
        "flags": flags,
        "attention": attention_backend_info(),
    }
    _log("WAN_CONFIG", **wan_config_log)
    _log(
        "WAN_INFERENCE_START",
        frames=frames,
        steps=sample_steps,
        size=size,
        seed=seed,
        guide_scale=gscale,
        flags=flags,
        attention=attention_backend_info(),
    )

    try:
        video = pipe.generate(
            prompt,
            img=img,
            size=SIZE_CONFIGS[size],
            max_area=MAX_AREA_CONFIGS[size],
            frame_num=frames,
            shift=shift,
            sample_solver="unipc",
            sampling_steps=sample_steps,
            guide_scale=gscale,
            n_prompt=neg,
            seed=int(seed),
            offload_model=flags["offload_model"],
        )
    finally:
        if restore_hooks:
            restore_hooks()
        gpu_util_avg = util_sampler.stop() if util_sampler else None

    if torch.cuda.is_available():
        torch.cuda.synchronize()
    infer_ms = int((time.time() - t0) * 1000)

    denoise_ms = int(timer.forward_ms)
    vae_ms = int(timer.ms.get("VAE_DECODE_MS", 0))
    text_ms = int(timer.ms.get("TEXT_ENCODER_MS", 0))
    accounted = denoise_ms + vae_ms + text_ms
    offload_ms = max(0, infer_ms - accounted)

    os.makedirs(os.path.dirname(output) or ".", exist_ok=True)
    save_video(
        tensor=video[None],
        save_file=output,
        fps=cfg.sample_fps,
        nrow=1,
        normalize=True,
        value_range=(-1, 1),
    )
    del video
    try:
        if torch.cuda.is_available():
            torch.cuda.synchronize()
            torch.cuda.empty_cache()
            torch.cuda.ipc_collect()
    except Exception:
        pass

    ok = os.path.isfile(output) and os.path.getsize(output) >= 1024
    vram_peak = _vram_peak_gb()
    profile_out = {
        "TEXT_ENCODER_MS": text_ms,
        "DENOISE_MS": denoise_ms,
        "VAE_DECODE_MS": vae_ms,
        "CPU_OFFLOAD_MS": offload_ms,
        "GPU_UTIL_AVG": gpu_util_avg,
        "VRAM_PEAK": vram_peak,
        "TOTAL_INFERENCE_MS": infer_ms,
        "DIT_FORWARD_CALLS": timer.forward_calls,
        "flags": flags,
        "attention": attention_backend_info(),
        "precision": str(getattr(cfg, "param_dtype", "bf16")),
        "sdp": {
            "flash": bool(getattr(torch.backends.cuda, "flash_sdp_enabled", lambda: None)()),
            "mem_efficient": bool(
                getattr(torch.backends.cuda, "mem_efficient_sdp_enabled", lambda: None)()
            ),
            "math": bool(getattr(torch.backends.cuda, "math_sdp_enabled", lambda: None)()),
        }
        if torch.cuda.is_available()
        else None,
    }
    _log("WAN_INFERENCE_DONE", WAN_INFERENCE_MS=infer_ms, ok=ok, output=output, profile=profile_out)
    return {
        "ok": ok,
        "output": output,
        "MODEL_LOAD_MS": load_ms,
        "WAN_INFERENCE_MS": infer_ms,
        "fileSize": os.path.getsize(output) if ok else 0,
        "steps": sample_steps,
        "guide_scale": gscale,
        "sample_shift": shift,
        "frame_num": frames,
        "size": size,
        "seed": seed,
        "profile": profile_out,
    }


def generate_segments(
    *,
    segments: list[dict[str, Any]],
    out_dir: str,
    ckpt_dir: str,
    size: str = "1280*704",
    steps: int | None = None,
    frame_num: int | None = None,
    concat_output: str | None = None,
    fast_infer: bool | None = None,
    profile: bool = False,
) -> dict[str, Any]:
    """Generate N segments with one model load, optionally ffmpeg-concat to one MP4."""
    t_all = time.time()
    os.makedirs(out_dir, exist_ok=True)
    results: list[dict[str, Any]] = []
    paths: list[str] = []
    model_load_ms = 0
    infer_total_ms = 0
    profiles: list[dict[str, Any]] = []

    for i, seg in enumerate(segments):
        out_mp4 = os.path.join(out_dir, f"seg_{i}.mp4")
        r = generate_one(
            prompt=str(seg.get("prompt") or ""),
            output=out_mp4,
            ckpt_dir=ckpt_dir,
            size=str(seg.get("size") or size),
            seed=int(seg.get("seed") or (42 + i)),
            steps=int(seg.get("steps") or steps or 0) or None,
            frame_num=int(seg.get("frame_num") or frame_num or 0) or None,
            image=str(seg.get("image") or "") or None,
            fast_infer=fast_infer,
            profile=profile,
            guide_scale=float(seg["guide_scale"]) if seg.get("guide_scale") is not None else None,
            sample_shift=float(seg["sample_shift"]) if seg.get("sample_shift") is not None else None,
            n_prompt=str(seg.get("n_prompt") or "") or None,
        )
        if r.get("MODEL_LOAD_MS"):
            model_load_ms = int(r["MODEL_LOAD_MS"])
        infer_total_ms += int(r.get("WAN_INFERENCE_MS") or 0)
        if r.get("profile"):
            profiles.append(r["profile"])
        results.append(r)
        if not r.get("ok"):
            return {
                "ok": False,
                "error": f"segment_{i}_failed",
                "segments": results,
                "MODEL_LOAD_MS": model_load_ms,
                "WAN_INFERENCE_MS": infer_total_ms,
                "SEGMENT_TOTAL_MS": int((time.time() - t_all) * 1000),
                "profiles": profiles,
            }
        paths.append(out_mp4)

    concat_ms = 0
    final_path = paths[0] if len(paths) == 1 else None
    if concat_output and len(paths) > 1:
        t_c = time.time()
        list_file = concat_output + ".concat.txt"
        with open(list_file, "w", encoding="utf-8") as f:
            for p in paths:
                ap = os.path.abspath(p).replace("'", r"'\''")
                f.write(f"file '{ap}'\n")
        try:
            subprocess.check_call(
                [
                    "ffmpeg",
                    "-y",
                    "-f",
                    "concat",
                    "-safe",
                    "0",
                    "-i",
                    list_file,
                    "-c",
                    "copy",
                    "-movflags",
                    "+faststart",
                    concat_output,
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        except subprocess.CalledProcessError:
            subprocess.check_call(
                [
                    "ffmpeg",
                    "-y",
                    "-f",
                    "concat",
                    "-safe",
                    "0",
                    "-i",
                    list_file,
                    "-c:v",
                    "libx264",
                    "-preset",
                    "fast",
                    "-crf",
                    "18",
                    "-an",
                    "-movflags",
                    "+faststart",
                    concat_output,
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        try:
            os.unlink(list_file)
        except OSError:
            pass
        concat_ms = int((time.time() - t_c) * 1000)
        final_path = concat_output
        _log("CONCAT_DONE", CONCAT_MS=concat_ms, output=concat_output)

    segment_total_ms = int((time.time() - t_all) * 1000)
    _log(
        "SEGMENT_BATCH_DONE",
        MODEL_LOAD_MS=model_load_ms,
        WAN_INFERENCE_MS=infer_total_ms,
        CONCAT_MS=concat_ms,
        SEGMENT_TOTAL_MS=segment_total_ms,
        count=len(paths),
    )
    return {
        "ok": True,
        "paths": paths,
        "final_path": final_path,
        "segments": results,
        "MODEL_LOAD_MS": model_load_ms,
        "WAN_INFERENCE_MS": infer_total_ms,
        "CONCAT_MS": concat_ms,
        "SEGMENT_TOTAL_MS": segment_total_ms,
        "profiles": profiles,
    }
