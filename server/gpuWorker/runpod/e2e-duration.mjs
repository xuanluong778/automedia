import { loadEnv } from '../../bootstrap/loadEnv.js';
loadEnv();
process.env.WAN_SELFHOST_ENABLED = '1';

const duration = Number(process.argv[2] || 5);
const { generateVideo, getStatus, wanMediaFile, wanFrameNumForDuration } = await import('../../videoProviders/wan.js');
const { spawn } = await import('child_process');

console.log(
  JSON.stringify({
    event: 'plan',
    duration,
    frameNum: wanFrameNumForDuration(duration),
    segments: duration >= 10 ? 2 : 1,
    framesPerSegment: duration >= 10 ? wanFrameNumForDuration(5) : wanFrameNumForDuration(duration),
  }),
);

const key = `runpod-dur-${duration}-${Date.now()}`;
const started = await generateVideo({
  body: {
    prompt: 'A red paper boat floating on calm blue water, soft daylight, cinematic, gentle ripples',
    mode: 'text',
    idempotencyKey: key,
    provider: 'wan',
    durationSeconds: duration,
    aspectRatio: '16:9',
  },
});
console.log(JSON.stringify({ event: 'submitted', jobId: started.jobId }));

const deadline = Date.now() + 110 * 60 * 1000;
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 20000));
  const st = await getStatus({ jobId: started.jobId });
  console.log(JSON.stringify({ event: 'poll', status: st.status, stage: st.stage, progress: st.progress, error: st.error || null, hasVideo: Boolean(st.videoUri), durationSec: st.metadata?.durationSec ?? null }));
  if (st.done) {
    const file = wanMediaFile(started.jobId);
    const probe = await new Promise((resolve) => {
      const p = spawn('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,size:stream=codec_name,width,height', '-of', 'json', file], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      p.stdout.on('data', (d) => { out += d.toString(); });
      p.on('close', (code) => resolve({ code, out }));
    });
    console.log(JSON.stringify({ event: 'probe', file, code: probe.code, info: probe.out.slice(0, 800) }));
    let dur = null;
    try { dur = Number(JSON.parse(probe.out)?.format?.duration); } catch {}
    const ok = probe.code === 0 && dur != null && dur >= duration * 0.55;
    console.log(`WAN_${duration}S=${ok ? 'PASS' : 'FAIL'} duration=${dur}`);
    process.exit(ok ? 0 : 1);
  }
}
console.log('TIMEOUT');
process.exit(2);
