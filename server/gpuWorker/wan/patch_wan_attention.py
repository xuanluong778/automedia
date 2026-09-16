#!/usr/bin/env python3
"""Patch cloned Wan2.2 so inference works without compiled flash_attn.

model.py calls flash_attention(), which asserts FlashAttention-2.
attention() already falls back to torch.nn.functional.scaled_dot_product_attention.
"""
from pathlib import Path

TARGET = Path("/opt/Wan2.2/wan/modules/attention.py")
MARKER = "# automedia-sdpa-fallback"
SNIPPET = '''

# automedia-sdpa-fallback
# Runtime CUDA image has no nvcc, so flash_attn is not installed.
# Official attention() already uses SDPA in that case; model.py calls flash_attention().
_automedia_flash_attention_impl = flash_attention

def flash_attention(*args, **kwargs):
    if not FLASH_ATTN_2_AVAILABLE and not FLASH_ATTN_3_AVAILABLE:
        if "version" in kwargs and "fa_version" not in kwargs:
            kwargs["fa_version"] = kwargs.pop("version")
        return attention(*args, **kwargs)
    return _automedia_flash_attention_impl(*args, **kwargs)
'''


def main() -> None:
    text = TARGET.read_text()
    if MARKER in text:
        return
    TARGET.write_text(text + SNIPPET)


if __name__ == "__main__":
    main()
