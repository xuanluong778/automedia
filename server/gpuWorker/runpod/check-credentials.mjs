/**
 * Credential / deploy gate for Wan 5B Serverless.
 * Does NOT deploy. Exits with clear missing requirements.
 *
 * Run: node server/gpuWorker/runpod/check-credentials.mjs
 */
import { loadEnv } from '../../bootstrap/loadEnv.js';
loadEnv();

function present(name) {
  return Boolean(String(process.env[name] || '').trim());
}

const checks = [
  { name: 'RUNPOD_API_KEY', required: true, why: 'API key để tạo/điều khiển Serverless endpoint (RunPod console → Settings → API Keys)' },
  { name: 'RUNPOD_ENDPOINT_ID', required: false, why: 'Có sau khi tạo endpoint — dùng để gọi health/benchmark' },
  { name: 'GPU_WORKER_TOKEN', required: true, why: 'Shared secret AutoMedia ↔ GPU Worker (tự tạo chuỗi dài)' },
  { name: 'GPU_HOURLY_COST_USD', required: false, why: 'Giá USD/giờ GPU để tính cost/video (không hard-code)' },
  { name: 'WAN_SELFHOST_URL', required: false, why: 'URL public của worker sau deploy (chưa set trên prod)' },
  { name: 'RUNPOD_NETWORK_VOLUME_ID', required: false, why: 'Volume giữ weights Wan2.2-TI2V-5B — tránh download mỗi cold start' },
];

const missingRequired = [];
const report = checks.map((c) => {
  const ok = present(c.name);
  if (c.required && !ok) missingRequired.push(c.name);
  return { ...c, present: ok };
});

const out = {
  WAN_5B_SELFHOST: 'BLOCKED_NO_GPU_CLOUD_CREDENTIALS',
  providerPreference: 'RunPod Serverless',
  gpuPreference: ['RTX 4090 24GB', 'RTX 5090 32GB'],
  scaleToZero: { minWorkers: 0, maxWorkersBenchmark: 1 },
  productionWanEnabled: present('WAN_SELFHOST_ENABLED') && ['1', 'true', 'yes', 'on'].includes(String(process.env.WAN_SELFHOST_ENABLED).toLowerCase()),
  checks: report,
  missingRequired,
  nextSteps: [
    '1) Tạo tài khoản https://www.runpod.io/ (hoặc cung cấp provider khác tương đương serverless GPU)',
    '2) Nạp credit billing tối thiểu (benchmark vài video)',
    '3) Tạo Network Volume (~30–40GB+) và download sẵn Wan-AI/Wan2.2-TI2V-5B vào volume',
    '4) Tạo API Key → ghi vào .env local (không commit): RUNPOD_API_KEY=...',
    '5) Tạo GPU_WORKER_TOKEN (openssl rand -hex 32) → cùng giá trị trên RunPod Secrets và file local benchmark',
    '6) Build/push image từ server/gpuWorker/Dockerfile lên registry RunPod có quyền kéo',
    '7) Tạo Serverless Endpoint: GPU 4090/5090, Min Workers=0, Max Workers=1, idle timeout ngắn',
    '8) Gửi lại: RUNPOD_API_KEY, RUNPOD_ENDPOINT_ID (sau tạo), GPU_WORKER_TOKEN, GPU_HOURLY_COST_USD, (optional) RUNPOD_NETWORK_VOLUME_ID',
    '9) Chỉ sau WAN_5B_SELFHOST=PASS mới cân nhắc bật WAN_SELFHOST_ENABLED trên AutoMedia',
  ],
  doNot: [
    'Không bật WAN_SELFHOST_ENABLED trên production lúc này',
    'Không đổi default provider Veo',
    'Không để Max Workers > 1 trong giai đoạn benchmark',
    'Không thuê GPU 24/7 (dùng scale-to-zero Min=0)',
  ],
};

console.log(JSON.stringify(out, null, 2));
process.exit(missingRequired.length ? 2 : 0);
