# Runtime worker image (profile + fast_infer flags). FlashAttention compile needs
# CUDA devel + ~20GB free disk — deferred when host disk is tight; SDPA fallback kept.
FROM pytorch/pytorch:2.7.0-cuda12.8-cudnn9-runtime

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    GPU_WORKER_ENGINE=wan \
    GPU_WORKER_PORT=8791 \
    WAN_REPO_DIR=/opt/Wan2.2 \
    WAN_CKPT_DIR=/runpod-volume/Wan2.2-TI2V-5B \
    WAN_SIZE=1280*704 \
    WAN_WARMUP_LOAD=0 \
    WAN_FAST_INFER=0 \
    WAN_PROFILE=0

RUN apt-get update && apt-get install -y --no-install-recommends \
      git ffmpeg curl ca-certificates \
      libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL https://deb.nodesource.com/setup_20.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*

# flash_attn needs nvcc (devel image). Runtime uses SDPA via patch; PyTorch flash SDP enabled in wan_runtime.
COPY server/gpuWorker/wan/patch_wan_attention.py /tmp/patch_wan_attention.py
WORKDIR /opt
RUN git clone --depth 1 https://github.com/Wan-Video/Wan2.2.git /opt/Wan2.2 \
    && python /tmp/patch_wan_attention.py \
    && grep -v -E '^(flash_attn|flash-attn)([=<>[:space:]].*)?$' /opt/Wan2.2/requirements.txt > /tmp/wan-requirements.txt \
    && pip install --no-cache-dir -r /tmp/wan-requirements.txt \
    && pip install --no-cache-dir "huggingface_hub[cli]>=0.23.0" runpod \
    && rm -f /tmp/patch_wan_attention.py /tmp/wan-requirements.txt

WORKDIR /app
COPY server/bootstrap ./server/bootstrap
COPY server/queue/bullConnection.js ./server/queue/bullConnection.js
COPY server/services/quotaService.js ./server/services/quotaService.js
COPY server/gpuWorker ./server/gpuWorker

WORKDIR /app/server/gpuWorker
RUN npm install --omit=dev

WORKDIR /app
COPY server/gpuWorker/runpod/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

EXPOSE 8791
ENTRYPOINT ["/entrypoint.sh"]
