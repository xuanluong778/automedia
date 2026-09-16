import { createApp } from '../createApp.js';

const app = await createApp();
const layers = app._router?.stack || [];
const mountHints = layers
  .map((l) => {
    if (l.route?.path) return `route:${l.route.path}`;
    if (l.regexp) return String(l.regexp);
    return l.name || '';
  })
  .filter(Boolean);

const hasVideoProviders = mountHints.some((m) => m.includes('video-providers'));
const hasVeo = mountHints.some((m) => /\\\/veo|veo/.test(m));
const hasVideo = mountHints.some((m) => /\\\/video(?!-)|\/video/.test(m) || m.includes('video'));

console.log(
  JSON.stringify(
    {
      CREATE_APP_OK: true,
      HAS_VIDEO_PROVIDERS: hasVideoProviders,
      HAS_VEO: hasVeo,
      HAS_VIDEO_MOUNT: hasVideo,
      layerCount: layers.length,
    },
    null,
    2,
  ),
);
process.exit(0);
