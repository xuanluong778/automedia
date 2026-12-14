FROM node:22-bookworm-slim

ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    python3 \
    make \
    g++ \
    ca-certificates \
    curl \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build && npm prune --omit=dev

RUN mkdir -p /app/data/flow-jobs /app/data/gpu-worker-jobs /app/data/gpu-worker-outputs /app/data/wan-jobs /app/data/wan-outputs /app/downloads

ENV NODE_ENV=production
ENV PORT=8787
ENV BIND_HOST=0.0.0.0

EXPOSE 8787

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8787/api/pricing >/dev/null || exit 1

CMD ["node", "server/index.js"]
