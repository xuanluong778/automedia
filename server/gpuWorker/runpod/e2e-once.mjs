import { loadEnv } from '../../bootstrap/loadEnv.js';

loadEnv();
process.env.WAN_SELFHOST_ENABLED = '1';

const { generateVideo, getStatus, wanMediaFile } = await import('../../videoProviders/wan.js');
const { spawn } = await import('child_process');

const key = `runpod-e2e-${Date.now()}`;
const started = await generateVideo({
  body: {
    prompt: 'A red paper boat floating on calm blue water, soft daylight, cinematic',
    mode: 'text',
    idempotencyKey: key,
    provider: 'wan',
  },
});
console.log(JSON.stringify({ event: 'submitted', jobId: started.jobId, queued: started.queued }));

const deadline = Date.now() + 110 * 60 * 1000;
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 30000));
  const st = await getStatus({ jobId: started.jobId });
  console.log(
    JSON.stringify({
      event: 'poll',
      status: st.status,
      progress: st.progress,
      done: st.done,
      error: st.error || null,
      hasVideo: Boolean(st.videoUri),
    }),
  );
  if (st.done) {
    if (st.error) console.log(JSON.stringify({ event: 'fail', error: st.error, failure: st.failure || null }));
    const file = wanMediaFile(started.jobId);
    const probe = await new Promise((resolve) => {
      const p = spawn('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,size:stream=codec_name,width,height', '-of', 'json', file], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      p.stdout.on('data', (d) => {
        out += d.toString();
      });
      p.on('close', (code) => resolve({ code, out }));
    });
    console.log(JSON.stringify({ event: 'probe', file, code: probe.code, info: probe.out.slice(0, 800) }));
    const playable = probe.code === 0 && probe.out.includes('codec_name');
    console.log(`RUNPOD_ENDPOINT=${playable ? 'PASS' : 'FAIL'}`);
    console.log(`WAN_WORKER=${playable ? 'PASS' : 'FAIL'}`);
    console.log(`WAN_VIDEO_TEST=${playable ? 'PASS' : 'FAIL'}`);
    console.log(`VIDEO_OUTPUT=${file}`);
    console.log(`AUTOMEDIA_RUNPOD_INTEGRATION=${playable ? 'PASS' : 'FAIL'}`);
    process.exit(playable ? 0 : 1);
  }
}
console.log('TIMEOUT');
process.exit(2);
