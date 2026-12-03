/**
 * WAN Prompt Director — rewrite user text into a short, motion-aware prompt
 * WAN TI2V-5B can follow. No LLM call; deterministic rewrite.
 *
 * Structure: SUBJECT → ENVIRONMENT → ACTION → CAMERA → LIGHTING → STYLE → TIMELINE → NEGATIVE
 *
 * Motion rules (v2):
 * - ACTION must name one continuous physical motion across the full clip
 * - CAMERA must pick exactly one move (dolly-in | track | pan | orbit)
 * - TIMELINE phases are beats of the SAME action, not 3 separate scenes
 * - Never ask Wan to render readable logos/sign text (post-production)
 */
export const WAN_QUALITY_PRESETS = {
  fast: {
    id: 'fast',
    label: 'FAST',
    steps: 20,
    guideScale: 5.0,
    sampleShift: 5.0,
  },
  balanced: {
    id: 'balanced',
    label: 'BALANCED',
    steps: 40,
    guideScale: 5.0,
    sampleShift: 5.0,
  },
  quality: {
    id: 'quality',
    label: 'QUALITY',
    steps: 50,
    guideScale: 5.5,
    sampleShift: 5.0,
  },
};

export const DEFAULT_WAN_PRESET = 'balanced';

/** Advertising / cinematic negatives — emphasize anti-static. */
export const DEFAULT_WAN_NEGATIVE = [
  'static camera, locked-off tripod, no camera movement, frozen subject, motionless people, still photograph, freeze-frame',
  'posed mannequin, statue-like body, no hand movement, no body weight shift',
  'slideshow, photo collage, teleprompter, talking head only, jump cuts, scene reset',
  'blurry, low quality, jpeg artifacts, overexposed, underexposed, washed out colors',
  'distorted face, deformed hands, extra limbs',
  'readable text, logo, brand sign, wall lettering, subtitle, watermark, UI chrome',
  'boring empty background, flat lighting, amateur phone shake, handheld jitter',
].join(', ');

const STYLE_HINTS = {
  'qc-studio': 'premium studio commercial, product hero lighting',
  'qc-thoi-trang': 'fashion commercial, elegant runway energy',
  'dien-anh-nguoi-that': 'cinematic live-action, shallow depth of field',
  'nguoi-that-chan-thuc': 'photorealistic live-action, natural skin texture',
  'hoat-hinh-3d': 'high-end 3D animation, polished renders',
  'hoat-hinh-pixar': 'Pixar-like 3D animation, expressive characters',
  'anime-nhat-ban': 'Japanese anime style, dynamic framing',
  'du-lich-doi-thuc': 'travel commercial, sweeping location beauty',
  'cyberpunk-tuong-lai': 'cyberpunk neon night, reflective wet streets',
  'sieu-thuc': 'surreal dreamlike commercial imagery',
};

const META_STRIP = [
  /^\[phong cách video:[^\]]*\]\s*/gim,
  /^\[consistency\][^\n]*/gim,
  /^\[continuity\][^\n]*/gim,
  /^\[gợi ý:[^\]]*\]\s*/gim,
  /\b(tạo video|viết prompt|hãy tạo|please create|generate a video|make a video about)\b[:\s]*/gi,
  /\b(không thêm|do not add|don't add)\b[^.]*[.]?/gi,
];

/** Strip signage/text demands that Wan cannot render and that steal motion budget. */
const TEXT_DEMAND_STRIP = [
  /\bbảng hiệu\b[^.!?\n]*/gi,
  /\bbiển hiệu\b[^.!?\n]*/gi,
  /\blogo\b[^.!?\n]*/gi,
  /\bchữ\s+(rõ|nét|to|đẹp)[^.!?\n]*/gi,
  /\breadable\s+(sign|text|logo)[^.!?\n]*/gi,
  /\b(sign|signage|lettering)\s+(that\s+)?(clearly\s+)?(reads|says|shows)[^.!?\n]*/gi,
  /["“][^"”]{1,40}["”]\s*(rõ nét|clearly|legible)?/gi,
];

const CAMERA_PATTERNS = [
  {
    id: 'dolly-in',
    re: /(đẩy\s*chậm|dolly|push[\s-]?in|zoom\s*in|tiến\s*gần|close[\s-]?in)/i,
    line:
      'single slow dolly-in only: START on a medium-wide frame (torso + hands visible), END on a tighter close-up; camera physically moves closer every second so framing scale changes continuously; no cut, no zoom punch',
  },
  {
    id: 'track',
    re: /(tracking|lateral|track\s*left|track\s*right|trượt\s*ngang|kéo\s*ngang|sideways)/i,
    line:
      'single gentle lateral tracking shot only: START left of subject, END right of subject (or reverse); background parallax must change; continuous, no cut',
  },
  {
    id: 'pan',
    re: /\bpan\b|xoay\s*ngang|quét\s*ngang/i,
    line:
      'single slow horizontal pan only: START facing one side of the scene, END facing the other; background slides across frame; continuous, no cut',
  },
  {
    id: 'orbit',
    re: /\borbit\b|xoay\s*quanh|orbit\s*nhẹ/i,
    line:
      'single subtle arc/orbit only (~20–30°): START three-quarter angle, END nearer frontal; background perspective shifts; continuous, no cut',
  },
  {
    id: 'dolly-out',
    re: /(kéo\s*rộng|pull[\s-]?back|dolly[\s-]?out|zoom\s*out|pull\s*out)/i,
    line:
      'single slow dolly-out only: START tight on subject, END wider revealing more environment; framing scale changes continuously; no cut',
  },
];

const ACTION_PATTERNS = [
  { re: /massage|trị liệu|xoa bóp|malish/i, verb: 'massage', detail: 'therapist hands gliding continuously along shoulders and neck; client chest rises with breathing; fabric shifts' },
  { re: /đi bộ|walking|walks|bước chân|stroll/i, verb: 'walk', detail: 'subject walks forward with natural gait, arms swinging, weight shifting foot to foot' },
  { re: /chạy|running|runs|sprint/i, verb: 'run', detail: 'subject runs with clear stride, hair and clothing billowing' },
  { re: /rót|pour|đổ nước|pouring/i, verb: 'pour', detail: 'liquid streams continuously into a vessel; hands tilt the bottle; ripples form' },
  { re: /uống|drink|sip/i, verb: 'drink', detail: 'subject lifts cup, sips, lowers cup; throat and hand motion visible' },
  { re: /cười|smile|laugh/i, verb: 'smile', detail: 'face softens into a smile; eyes crinkle; slight head turn' },
  { re: /nhìn|look|gaze|glance/i, verb: 'gaze', detail: 'eyes track across frame; head turns slowly toward camera' },
  { re: /mở|open|unwrap|khui/i, verb: 'open', detail: 'hands open a package/door/lid with continuous finger motion' },
  { re: /xoay|turn|spin|rotate/i, verb: 'turn', detail: 'subject turns body 90° with continuous motion; clothing follows' },
  { re: /nhảy|dance|dancing/i, verb: 'dance', detail: 'subject dances with rhythmic body and arm motion' },
  { re: /lái|drive|driving/i, verb: 'drive', detail: 'hands on wheel micro-adjust; scenery streams past the windows' },
  { re: /nấu|cook|stir|xào/i, verb: 'cook', detail: 'hands stir continuously; steam rises; pan contents move' },
  { re: /thư giãn|relax|reclining|nằm/i, verb: 'relax', detail: 'slow breathing chest rise/fall; fingers uncurl; subtle head settle into pillow' },
];

function cleanUserText(raw) {
  let t = String(raw || '').trim();
  for (const re of META_STRIP) t = t.replace(re, '');
  for (const re of TEXT_DEMAND_STRIP) t = t.replace(re, '');
  t = t.replace(/\n{3,}/g, '\n\n').replace(/[ \t]{2,}/g, ' ').trim();
  return t.slice(0, 3500);
}

function inferSubject(text) {
  // Prefer people/roles, not the whole sentence dump.
  const role =
    text.match(/\b(nữ chuyên viên|chuyên viên|therapist|massage therapist|khách hàng|người phụ nữ|người đàn ông|woman|man|girl|boy|model|barista|chef)\b[^,.]{0,80}/i)?.[0] ||
    text.split(/[.!?\n,]/)[0] ||
    text;
  return role.trim().slice(0, 160) || 'main subject of the scene';
}

function styleLine(styleId, styleLabel) {
  const id = String(styleId || '');
  if (STYLE_HINTS[id]) return STYLE_HINTS[id];
  const label = String(styleLabel || '').trim();
  if (!label || /tự động|auto/i.test(label)) {
    return 'cinematic advertising commercial, high production value, 24fps';
  }
  return `${label}, cinematic advertising commercial, high production value`;
}

function pickCamera(text) {
  for (const c of CAMERA_PATTERNS) {
    if (c.re.test(text)) return c;
  }
  // Default: one clear commercial move with visible start→end framing change.
  return {
    id: 'dolly-in',
    line:
      'single slow dolly-in only: START on a medium-wide frame (torso + hands visible), END on a tighter close-up; camera physically moves closer every second so framing scale changes continuously; no cut, no zoom punch',
  };
}

function pickAction(text) {
  for (const a of ACTION_PATTERNS) {
    if (a.re.test(text)) return a;
  }
  return {
    verb: 'interact',
    detail: 'hands perform a clear continuous task; body weight shifts; clothing and hair respond to motion',
  };
}

function actionBlock(userPrompt, action) {
  return [
    `ACTION (mandatory, continuous for the full clip — never freeze): ${action.detail}`,
    'Motion intensity: medium — clearly visible limb/torso movement every second; no posed still frame',
    `Derived from story verbs: ${action.verb}. Story cue: ${userPrompt.slice(0, 280)}`,
  ].join('\n');
}

function cameraBlock(camera) {
  return [
    `CAMERA (exactly one move, do not combine): ${camera.line}`,
    'Forbidden: static locked tripod, zoom punches, conflicting multi-axis moves, handheld shake',
  ].join('\n');
}

function timelineBlock(durationSec, action, camera) {
  const dur = Number(durationSec) || 5;
  const verb = action.verb;
  const cam = camera.id;
  if (dur >= 9.5) {
    return [
      'TIMELINE (one continuous action across ~10s — NOT three separate scenes):',
      `0–3s: begin ${verb}; ${cam} starts; establish subject mid-motion already`,
      `3–7s: peak ${verb} effort; same ${cam} continues at same speed; no cut`,
      `7–10s: ${verb} completes its last beat while ${cam} finishes; subject still moving slightly (breathing/settling) — do not freeze`,
    ].join('\n');
  }
  return [
    'TIMELINE (one continuous 5s action — beats of the SAME motion, NOT three scenes):',
    `0–1.5s: ${verb} already in progress; ${cam} begins; limbs clearly moving`,
    `1.5–3s: ${verb} continues / intensifies; same ${cam} keeps moving; no pose hold`,
    `3–5s: ${verb} reaches a natural finish beat while ${cam} completes; micro-motion remains (breathing, fabric) — never a still photo`,
  ].join('\n');
}

/**
 * Legacy v1 director (kept for A/B). Do not use in production path.
 */
export function directWanPromptLegacy(opts = {}) {
  const userPrompt = cleanUserText(opts.userPrompt);
  const durationSeconds = Number(opts.durationSeconds) || 5;
  const style = styleLine(opts.styleId, opts.styleLabel);
  const subject = (userPrompt.split(/[.!?\n]/)[0] || userPrompt).trim().slice(0, 220);
  const finalPrompt = [
    `SUBJECT: ${subject}`,
    `ENVIRONMENT: grounded real spa/commercial space matching the story — coherent set dressing; prefer logo-free walls (no readable signage text)`,
    `STORY: ${userPrompt}`,
    `ACTION: natural continuous motion of people/objects; avoid frozen poses; micro-gestures and weight shifts`,
    `CAMERA: intentional cinematic move (slow push-in / subtle orbit / gentle lateral track) — never locked static`,
    `LIGHTING: motivated cinematic light, soft contrast, commercial grade`,
    `STYLE: ${style}`,
    `CONSTRAINTS: One continuous shot; no hard cut; no scene reset.`,
    [
      'TIMELINE (single 5s continuous shot, one visual sequence):',
      '0–1.5s setup: establish subject and environment; camera starts a deliberate move',
      '1.5–3s action: natural character/product motion or transformation; camera continues',
      '3–5s cinematic reveal: stronger framing, emotional payoff, hold hero composition',
    ].join('\n'),
  ].join('\n');
  return {
    userPrompt: String(opts.userPrompt || '').trim().slice(0, 8000),
    finalPrompt: finalPrompt.slice(0, 4500),
    negativePrompt: String(opts.negativePrompt || DEFAULT_WAN_NEGATIVE).trim().slice(0, 1500),
    truncated: false,
    version: 'legacy',
    cameraId: 'ambiguous',
    actionVerb: 'generic',
  };
}

/**
 * @param {{
 *   userPrompt: string,
 *   styleId?: string,
 *   styleLabel?: string,
 *   durationSeconds?: number,
 *   language?: string,
 *   sceneIndex?: number,
 *   sceneCount?: number,
 *   negativePrompt?: string,
 *   version?: 'v2' | 'legacy',
 * }} opts
 */
export function directWanPrompt(opts = {}) {
  if (String(opts.version || '').toLowerCase() === 'legacy') {
    return directWanPromptLegacy(opts);
  }

  const userPrompt = cleanUserText(opts.userPrompt);
  const durationSeconds = Number(opts.durationSeconds) || 5;
  const style = styleLine(opts.styleId, opts.styleLabel);
  const subject = inferSubject(userPrompt);
  const action = pickAction(userPrompt);
  const camera = pickCamera(String(opts.userPrompt || '') + ' ' + userPrompt);
  const lang = String(opts.language || 'vi').toLowerCase();
  const bilingual = lang.startsWith('vi')
    ? 'Keep spoken/brand names in narration only; do not paint text into the frame.'
    : 'Do not paint readable text or logos into the frame.';

  const sceneBit =
    Number(opts.sceneCount) > 1
      ? `Scene ${Number(opts.sceneIndex) || 1}/${Number(opts.sceneCount)} — same characters, wardrobe, lighting, location; motion continues.`
      : 'One continuous shot; no hard cut; no scene reset; motion never stops.';

  const finalPrompt = [
    `SUBJECT: ${subject}`,
    'ENVIRONMENT: coherent real space matching the story; logo-free walls; no readable signage (text/logo added in post)',
    actionBlock(userPrompt, action),
    cameraBlock(camera),
    'LIGHTING: motivated cinematic light, soft contrast, commercial grade',
    `STYLE: ${style}`,
    `CONSTRAINTS: ${sceneBit} ${bilingual}`,
    timelineBlock(durationSeconds, action, camera),
  ].join('\n');

  const negativePrompt = String(opts.negativePrompt || DEFAULT_WAN_NEGATIVE).trim();

  return {
    userPrompt: String(opts.userPrompt || '').trim().slice(0, 8000),
    finalPrompt: finalPrompt.slice(0, 4500),
    negativePrompt: negativePrompt.slice(0, 1500),
    truncated: finalPrompt.length > 4500 || userPrompt.length < String(opts.userPrompt || '').trim().length,
    version: 'v2',
    cameraId: camera.id,
    actionVerb: action.verb,
  };
}

export function resolveWanPreset(id) {
  const key = String(id || process.env.WAN_QUALITY_PRESET || DEFAULT_WAN_PRESET)
    .trim()
    .toLowerCase();
  return WAN_QUALITY_PRESETS[key] || WAN_QUALITY_PRESETS[DEFAULT_WAN_PRESET];
}
