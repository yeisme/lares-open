/**
 * 生成 fixtures/media/ 下的多媒体夹具与 catalog.json（一次生成并入库，平时不需要重跑）。
 * 依赖本机 ffmpeg 与 playwright-core（图片由手写 SVG 渲染）；所有内容都是合成的插画与音调，不含任何真实数据。
 * 运行结束会把文件同步到 client/personal-assistant 的 mock 副本并重写 mock-media-catalog.ts。
 *
 *   bun run scripts/gen-media-fixtures.ts
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DIR = join(import.meta.dir, '..', 'fixtures', 'media');
mkdirSync(DIR, { recursive: true });

function ff(args: string[]) {
  const res = Bun.spawnSync(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', ...args]);
  if (res.exitCode !== 0) throw new Error(`ffmpeg failed: ${args.join(' ')}\n${res.stderr.toString()}`);
}

/** 解码为 8kHz 单声道 s16le，按 64 段取峰值并归一到 0–1 */
function peaksOf(file: string, count = 64): number[] {
  const res = Bun.spawnSync(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-i', join(DIR, file), '-ac', '1', '-ar', '8000', '-f', 's16le', '-']);
  const pcm = new Int16Array(res.stdout.buffer, res.stdout.byteOffset, Math.floor(res.stdout.byteLength / 2));
  const size = Math.max(1, Math.floor(pcm.length / count));
  const peaks: number[] = [];
  for (let i = 0; i < count; i++) {
    let max = 0;
    for (let j = i * size; j < Math.min(pcm.length, (i + 1) * size); j++) max = Math.max(max, Math.abs(pcm[j]));
    peaks.push(max);
  }
  const top = Math.max(1, ...peaks);
  return peaks.map((p) => Math.round((p / top) * 100) / 100);
}

type Entry = { file: string; kind: string; mime: string; title: string; preview: Record<string, unknown> };
const catalog: Entry[] = [];

// ---------------------------------------------------------------------------
// 图片：手写 SVG 插画，经 Playwright chromium 渲染成 PNG（文件名保持不变，artifact ref 不受影响）
// ---------------------------------------------------------------------------
const FONT = "'Noto Sans CJK SC','Noto Sans SC','PingFang SC','Microsoft YaHei',sans-serif";
const TX = 24;
const TY = 12;

type Tone = { top: string; left: string; right: string };
const tone = (top: string, left: string, right: string): Tone => ({ top, left, right });
const T = {
  wood: tone('#e9c9a0', '#cfa476', '#b98a5c'),
  cream: tone('#fbf5ec', '#e8dccb', '#d6c8b3'),
  slate: tone('#4a5170', '#383e58', '#2c3148'),
  mint: tone('#bfe6d4', '#93c9b1', '#7ab69c'),
  rose: tone('#f6c9c9', '#e3a2a6', '#d28d93'),
  sky: tone('#c4dcf5', '#9cbfe6', '#86aad6'),
  sun: tone('#fde7a8', '#f1c971', '#e2b45a'),
  lilac: tone('#d9ccf3', '#b9a6e3', '#a591d4'),
  floor: tone('#f3ece4', '#ddd2c4', '#cbbfae'),
  white: tone('#ffffff', '#ecebf3', '#dcdbe8'),
};

function iso(ox: number, oy: number) {
  const P = (i: number, j: number, z = 0) => `${(ox + (i - j) * TX).toFixed(1)},${(oy + (i + j) * TY - z).toFixed(1)}`;
  const poly = (pts: string[], fill: string, extra = '') => `<polygon points="${pts.join(' ')}" fill="${fill}" ${extra}/>`;
  /** 等距长方体（i,j 为地面格坐标，w/d 为宽深，h 为像素高，z0 为离地高度） */
  const box = (i: number, j: number, w: number, d: number, h: number, c: Tone, z0 = 0) =>
    poly([P(i, j + d, z0), P(i + w, j + d, z0), P(i + w, j + d, z0 + h), P(i, j + d, z0 + h)], c.left) +
    poly([P(i + w, j, z0), P(i + w, j + d, z0), P(i + w, j + d, z0 + h), P(i + w, j, z0 + h)], c.right) +
    poly([P(i, j, z0 + h), P(i + w, j, z0 + h), P(i + w, j + d, z0 + h), P(i, j + d, z0 + h)], c.top);
  /** 在长方体左前面上放一块局部坐标内容（0..W × 0..H） */
  const onLeft = (i: number, j: number, w: number, d: number, h: number, W: number, H: number, inner: string, z0 = 0) => {
    const [x0, y0] = P(i, j + d, z0 + h).split(',').map(Number);
    const a = (TX * w) / W;
    const b = (TY * w) / W;
    return `<g transform="matrix(${a} ${b} 0 ${h / H} ${x0} ${y0})">${inner}</g>`;
  };
  const shadow = (i: number, j: number, w: number, d: number, op = 0.12) =>
    poly([P(i, j), P(i + w, j), P(i + w, j + d), P(i, j + d)], '#2b2a4a', `opacity="${op}"`);
  return { P, poly, box, onLeft, shadow };
}

const svgDoc = (w: number, h: number, body: string, defs = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" font-family="${FONT}">${defs ? `<defs>${defs}</defs>` : ''}${body}</svg>`;

/** 晨间看板：软等距书桌场景，显示器里是三列看板 */
function sceneMorningBoard(): string {
  const { P, poly, box, onLeft, shadow } = iso(330, 118);
  const kanban = `<rect width="120" height="80" rx="4" fill="#f7f4ff"/>
    <rect x="6" y="6" width="34" height="68" rx="3" fill="#e5dcfb"/><rect x="43" y="6" width="34" height="68" rx="3" fill="#d4ebe0"/><rect x="80" y="6" width="34" height="68" rx="3" fill="#fbe3c6"/>
    <rect x="9" y="12" width="28" height="9" rx="2" fill="#8b73d6"/><rect x="9" y="25" width="28" height="9" rx="2" fill="#fff"/><rect x="9" y="38" width="28" height="9" rx="2" fill="#fff"/>
    <rect x="46" y="12" width="28" height="9" rx="2" fill="#4caf8a"/><rect x="46" y="25" width="28" height="9" rx="2" fill="#fff"/>
    <rect x="83" y="12" width="28" height="9" rx="2" fill="#f0a14a"/>`;
  const body = `
    <rect width="640" height="400" fill="url(#bg)"/>
    <circle cx="530" cy="78" r="46" fill="#ffe9b8" opacity="0.8"/><circle cx="530" cy="78" r="30" fill="#ffd98e"/>
    ${shadow(-1, -1, 10, 8, 0.1)}
    ${box(-1, -1, 10, 8, 10, T.floor)}
    ${shadow(1, 1, 6, 3, 0.16)}
    ${box(1, 1, 6, 3, 8, T.wood, 56)}
    ${box(1.3, 1.2, 0.5, 0.5, 56, T.wood)}${box(6.2, 1.2, 0.5, 0.5, 56, T.wood)}${box(1.3, 3.3, 0.5, 0.5, 56, T.wood)}${box(6.2, 3.3, 0.5, 0.5, 56, T.wood)}
    ${box(3.4, 1.4, 1.8, 0.35, 6, T.slate, 64)}
    ${box(3.9, 1.5, 0.8, 0.3, 40, T.slate, 64)}
    ${box(2.2, 1.0, 4.2, 0.28, 62, T.white, 64)}
    ${onLeft(2.2, 1.0, 4.2, 0.28, 62, 120, 80, kanban, 64)}
    ${box(6.1, 2.3, 0.7, 0.7, 14, T.sun, 64)}
    ${box(1.3, 2.2, 1.1, 0.8, 4, T.cream, 64)}
    ${box(1.45, 2.35, 0.8, 0.5, 2, T.rose, 68)}
    ${box(7.6, 4.2, 0.8, 0.8, 22, T.mint, 10)}
    <ellipse cx="${P(8, 4.6, 40).split(',')[0]}" cy="${P(8, 4.6, 40).split(',')[1]}" rx="26" ry="18" fill="#7fc8a4"/>
    <ellipse cx="${Number(P(8, 4.6, 40).split(',')[0]) - 14}" cy="${Number(P(8, 4.6, 40).split(',')[1]) - 12}" rx="14" ry="20" fill="#9fdcbc" transform="rotate(-20 ${Number(P(8, 4.6, 40).split(',')[0]) - 14} ${Number(P(8, 4.6, 40).split(',')[1]) - 12})"/>
    ${poly([P(3, 5.5), P(5.5, 5.5), P(5.5, 7.5), P(3, 7.5)], '#d9ccf3', 'opacity="0.7"')}
    <text x="320" y="384" text-anchor="middle" font-size="15" fill="#6b6590" font-weight="600">晨间看板</text>`;
  return svgDoc(640, 400, body, `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff1e0"/><stop offset="1" stop-color="#e9e0fb"/></linearGradient>`);
}

/** 柔光渐变插画：模糊色块叠出的生成式画面（确定性伪随机） */
function sceneSoftGradient(): string {
  let seed = 11;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const palette = ['#b9a6e8', '#f7b6c2', '#ffd9a8', '#a7d8ee', '#c6e8c9', '#e2c4f2'];
  const blobs = Array.from({ length: 9 }, (_, i) => {
    const r = 70 + rnd() * 110;
    return `<circle cx="${(rnd() * 640).toFixed(0)}" cy="${(rnd() * 400).toFixed(0)}" r="${r.toFixed(0)}" fill="${palette[i % palette.length]}" opacity="${(0.55 + rnd() * 0.3).toFixed(2)}"/>`;
  }).join('');
  const rings = Array.from({ length: 3 }, (_, i) => `<circle cx="${420 + i * 8}" cy="${150 + i * 6}" r="${60 + i * 26}" fill="none" stroke="#ffffff" stroke-opacity="${0.5 - i * 0.12}" stroke-width="1.5"/>`).join('');
  return svgDoc(640, 400, `<rect width="640" height="400" fill="#f4eefc"/><g filter="url(#blur)">${blobs}</g>${rings}<rect width="640" height="400" fill="url(#vig)"/>`,
    `<filter id="blur" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="46"/></filter><radialGradient id="vig" cx="0.5" cy="0.45" r="0.75"><stop offset="0.6" stop-color="#ffffff" stop-opacity="0"/><stop offset="1" stop-color="#ffffff" stop-opacity="0.35"/></radialGradient>`);
}

/** 配色板：黎明配色参考 */
function sceneSwatches(): string {
  const chips: [string, string][] = [['#2f2a5a', '深夜靛'], ['#6d5bd0', '黎明紫'], ['#f29fb5', '晨雾粉'], ['#ffc98a', '初阳橙'], ['#fbeed6', '暖米白']];
  const cw = 90;
  const body = `<rect width="640" height="400" fill="#efeaf9"/>
    <rect x="40" y="36" width="560" height="328" rx="22" fill="#ffffff"/>
    <rect x="40" y="36" width="560" height="328" rx="22" fill="none" stroke="#e3dcf3"/>
    <text x="68" y="78" font-size="20" font-weight="700" fill="#2f2a5a">黎明配色参考</text>
    <text x="68" y="100" font-size="12" fill="#8a84a8">Dawn palette · 5 colours</text>
    ${chips.map(([c, n], i) => `<g transform="translate(${68 + i * 102} 122)"><rect width="${cw}" height="120" rx="14" fill="${c}"/><text x="0" y="146" font-size="12" font-weight="600" fill="#2f2a5a">${n}</text><text x="0" y="164" font-size="11" fill="#8a84a8" font-family="monospace">${c.toUpperCase()}</text></g>`).join('')}
    <rect x="68" y="304" width="504" height="28" rx="14" fill="url(#bar)"/>`;
  return svgDoc(640, 400, body, `<linearGradient id="bar" x1="0" x2="1"><stop offset="0" stop-color="#2f2a5a"/><stop offset="0.3" stop-color="#6d5bd0"/><stop offset="0.6" stop-color="#f29fb5"/><stop offset="0.85" stop-color="#ffc98a"/><stop offset="1" stop-color="#fbeed6"/></linearGradient>`);
}

/** 屏幕截图风格的看板插画（替换「画面测试卡」） */
function sceneDashboard(): string {
  const bars = [34, 52, 40, 68, 58, 80, 62].map((h, i) => `<rect x="${24 + i * 26}" y="${96 - h}" width="16" height="${h}" rx="4" fill="${i === 5 ? '#6d5bd0' : '#d8d0f2'}"/>`).join('');
  const body = `<rect width="640" height="400" fill="#e9e5f6"/>
    <rect x="28" y="24" width="584" height="352" rx="14" fill="#ffffff"/>
    <path d="M28 38a14 14 0 0 1 14-14h556a14 14 0 0 1 14 14v14H28z" fill="#f4f1fc"/>
    <circle cx="48" cy="38" r="4.5" fill="#f2a1a1"/><circle cx="64" cy="38" r="4.5" fill="#f5d38a"/><circle cx="80" cy="38" r="4.5" fill="#9fd8b4"/>
    <rect x="240" y="31" width="160" height="14" rx="7" fill="#e7e2f6"/>
    <rect x="28" y="52" width="104" height="324" fill="#f7f5fd"/>
    ${[0, 1, 2, 3, 4].map((i) => `<rect x="42" y="${72 + i * 34}" width="76" height="22" rx="8" fill="${i === 0 ? '#e1d9fa' : 'transparent'}"/><circle cx="54" cy="${83 + i * 34}" r="5" fill="${i === 0 ? '#6d5bd0' : '#c9c3e0'}"/><rect x="66" y="${80 + i * 34}" width="${40 - i * 3}" height="6" rx="3" fill="${i === 0 ? '#6d5bd0' : '#c9c3e0'}"/>`).join('')}
    ${[0, 1, 2].map((i) => `<g transform="translate(${150 + i * 152} 70)"><rect width="140" height="64" rx="12" fill="#f7f5fd"/><rect x="14" y="14" width="44" height="7" rx="3.5" fill="#c9c3e0"/><text x="14" y="50" font-size="22" font-weight="700" fill="${['#6d5bd0', '#3aa37a', '#e08a2e'][i]}">${['12', '86%', '3'][i]}</text></g>`).join('')}
    <g transform="translate(150 150)"><rect width="292" height="214" rx="12" fill="#f7f5fd"/><rect x="18" y="16" width="70" height="7" rx="3.5" fill="#c9c3e0"/><g transform="translate(34 70)">${bars}</g>
      <path d="M24 170 C 70 150, 100 160, 140 138 S 210 120, 268 104" fill="none" stroke="#f29fb5" stroke-width="3" stroke-linecap="round"/></g>
    <g transform="translate(458 150)"><rect width="134" height="214" rx="12" fill="#f7f5fd"/><circle cx="67" cy="74" r="38" fill="none" stroke="#e1d9fa" stroke-width="14"/><circle cx="67" cy="74" r="38" fill="none" stroke="#6d5bd0" stroke-width="14" stroke-dasharray="150 240" stroke-linecap="round" transform="rotate(-90 67 74)"/>
      ${[0, 1, 2].map((i) => `<rect x="16" y="140${''}" width="0" height="0"/><circle cx="22" cy="${142 + i * 20}" r="4" fill="${['#6d5bd0', '#3aa37a', '#e08a2e'][i]}"/><rect x="34" y="${139 + i * 20}" width="${70 - i * 12}" height="6" rx="3" fill="#c9c3e0"/>`).join('')}</g>`;
  return svgDoc(640, 400, body);
}

/** 周报封面（只用作视频幻灯片） */
function sceneWeeklyCover(): string {
  const body = `<rect width="640" height="400" fill="url(#g)"/>
    <circle cx="520" cy="90" r="120" fill="#ffffff" opacity="0.12"/><circle cx="560" cy="330" r="90" fill="#ffffff" opacity="0.1"/>
    <rect x="64" y="96" width="56" height="6" rx="3" fill="#ffd9a8"/>
    <text x="64" y="170" font-size="54" font-weight="800" fill="#ffffff">周报</text>
    <text x="64" y="214" font-size="22" fill="#e6defa">本周运营简报 · 第 45 周</text>
    <g transform="translate(64 262)">${['承诺 3', '完成 2', '待你 1'].map((t, i) => `<rect x="${i * 112}" width="100" height="32" rx="16" fill="#ffffff" opacity="0.18"/><text x="${i * 112 + 50}" y="21" font-size="13" text-anchor="middle" fill="#ffffff">${t}</text>`).join('')}</g>`;
  return svgDoc(640, 400, body, `<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#5b4bc4"/><stop offset="1" stop-color="#c77dba"/></linearGradient>`);
}

/** 工位布局：等距小房间（私密示例，保持 SVG） */
function sceneRoom(): string {
  const { P, poly, box, shadow } = iso(160, 52);
  const desk = (i: number, j: number, c: Tone) => `${shadow(i, j, 2, 1.1, 0.12)}${box(i, j, 2, 1.1, 5, c, 26)}${box(i + 0.1, j + 0.1, 0.3, 0.3, 26, T.slate)}${box(i + 1.6, j + 0.7, 0.3, 0.3, 26, T.slate)}${box(i + 0.6, j + 0.2, 0.8, 0.12, 14, T.slate, 31)}${box(i + 0.7, j + 1.5, 0.6, 0.6, 12, T.slate, 6)}`;
  const body = `<rect width="320" height="220" fill="#f6f3fb"/>
    ${poly([P(0, 0, 0), P(6, 0, 0), P(6, 0, 110), P(0, 0, 110)], '#e9e2f7')}
    ${poly([P(0, 0, 0), P(0, 6, 0), P(0, 6, 110), P(0, 0, 110)], '#ddd4f0')}
    ${poly([P(0, 0), P(6, 0), P(6, 6), P(0, 6)], '#f3ece4')}
    ${poly([P(1, 0, 52), P(3, 0, 52), P(3, 0, 88), P(1, 0, 88)], '#c4dcf5')}
    ${desk(0.6, 0.6, T.wood)}${desk(3.2, 0.6, T.wood)}${desk(0.6, 3.4, T.mint)}${desk(3.2, 3.4, T.rose)}
    ${box(5.1, 2.6, 0.7, 0.7, 12, T.sun)}
    <text x="160" y="212" font-size="12" text-anchor="middle" fill="#6b6590" font-weight="600">工位布局示意</text>`;
  return svgDoc(320, 220, body);
}

const SCENES: { file: string; title: string; svg: () => string; w: number; h: number }[] = [
  { file: 'dawn-gradient.png', title: '黎明配色参考', svg: sceneSwatches, w: 640, h: 400 },
  { file: 'fractal-study.png', title: '柔光渐变插画', svg: sceneSoftGradient, w: 640, h: 400 },
  { file: 'cell-pattern.png', title: '晨间看板', svg: sceneMorningBoard, w: 640, h: 400 },
  { file: 'test-card.png', title: '看板截图示意', svg: sceneDashboard, w: 640, h: 400 },
];

async function loadChromium() {
  const candidates = ['playwright-core', join(import.meta.dir, '..', '..', '..', 'client', 'personal-assistant', 'node_modules', 'playwright-core')];
  for (const c of candidates) {
    try {
      return (await import(c)).chromium;
    } catch {
      /* try next */
    }
  }
  throw new Error('playwright-core not resolvable; run from client/personal-assistant or install it');
}

const SLIDE_DIR = mkdtempSync(join(tmpdir(), 'pa-slides-'));
{
  const chromium = await loadChromium();
  const browser = await chromium.launch();
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  const shot = async (svg: string, w: number, h: number, out: string) => {
    await page.setViewportSize({ width: w, height: h });
    await page.setContent(`<html><body style="margin:0">${svg}</body></html>`);
    await page.screenshot({ path: out, clip: { x: 0, y: 0, width: w, height: h } });
  };
  for (const sc of SCENES) {
    await shot(sc.svg(), sc.w, sc.h, join(DIR, sc.file));
    catalog.push({ file: sc.file, kind: 'image', mime: 'image/png', title: sc.title, preview: { width: sc.w, height: sc.h } });
  }
  await shot(sceneWeeklyCover(), 640, 400, join(SLIDE_DIR, 'slide-1.png'));
  await browser.close();
}
// 幻灯片：周报封面 + 三张插画
const slides = [join(SLIDE_DIR, 'slide-1.png'), join(DIR, 'cell-pattern.png'), join(DIR, 'dawn-gradient.png'), join(DIR, 'test-card.png')];

writeFileSync(join(DIR, 'desk-layout.svg'), sceneRoom() + '\n');
catalog.push({ file: 'desk-layout.svg', kind: 'image', mime: 'image/svg+xml', title: '工位布局示意', preview: { width: 320, height: 220 } });

// 音频：一段和弦（WAV）与一段旋律（MP3）
ff(['-f', 'lavfi', '-i', 'aevalsrc=0.3*sin(2*PI*261.6*t)*exp(-0.6*t)+0.25*sin(2*PI*329.6*t)*exp(-0.5*t)+0.2*sin(2*PI*392*t)*exp(-0.4*t):s=16000:d=3.2', '-ac', '1', join(DIR, 'chime-chord.wav')]);
catalog.push({ file: 'chime-chord.wav', kind: 'audio', mime: 'audio/wav', title: '提示和弦小样', preview: { duration_ms: 3200 } });
ff(['-f', 'lavfi', '-i', "aevalsrc='0.35*sin(2*PI*(330+110*floor(mod(t*2,4)))*t)*(0.6+0.4*sin(PI*mod(t*2,1)))':s=22050:d=8", '-ac', '1', '-b:a', '48k', join(DIR, 'morning-loop.mp3')]);
catalog.push({ file: 'morning-loop.mp3', kind: 'audio', mime: 'audio/mpeg', title: '晨间播报配乐', preview: { duration_ms: 8000 } });

// 视频：4 张幻灯片交叉淡入淡出（约 5.4 秒）+ 轻柔提示音
{
  const hold = 1.8;
  const fade = 0.6;
  const inputs = slides.flatMap((f) => ['-loop', '1', '-t', String(hold + fade), '-i', f]);
  const vf = slides.map((_, i) => `[${i}:v]scale=480:300,crop=480:270,fps=24,format=yuv420p[v${i}]`).join(';');
  const chain = ['[v0][v1]xfade=transition=fade:duration=0.6:offset=1.2[x1]', '[x1][v2]xfade=transition=fade:duration=0.6:offset=2.4[x2]', '[x2][v3]xfade=transition=fade:duration=0.6:offset=3.6[vout]'].join(';');
  const total = slides.length * hold - (slides.length - 1) * fade;
  ff([...inputs, '-f', 'lavfi', '-i', `sine=f=440:d=${total}`, '-filter_complex', `${vf};${chain};[${slides.length}:a]volume=0.15[aout]`, '-map', '[vout]', '-map', '[aout]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '32', '-c:a', 'aac', '-b:a', '32k', '-shortest', '-movflags', '+faststart', join(DIR, 'standup-recap.mp4')]);
  catalog.push({ file: 'standup-recap.mp4', kind: 'video', mime: 'video/mp4', title: '晨会回顾短片', preview: { width: 480, height: 270, duration_ms: Math.round(total * 1000) } });
}

const docs: [string, string, string, string][] = [
  ['weekly-brief.md', 'markdown', '本周运营简报', `# 本周运营简报

## 要点

- 三项承诺已有两项拿到完成证据，另一项等待你确认。
- 收件箱里有 **2 封** 需要你亲自回复的邮件。
- 下周一的评审会议已经放进日程。

## 待你决定

1. 是否把季度复盘推迟到周五。
2. 是否给供应商回函（草稿已备好，未发送）。

> 本简报由 Bot 汇总，任何对外写入都要先经过你批准。
`],
  ['research-notes.md', 'markdown', '资料调研笔记', `# 资料调研笔记

## 结论

三份来源里两份一致，第三份日期较旧，已标记为待核实。

## 来源

| 来源 | 日期 | 可信度 |
| --- | --- | --- |
| 官方文档 | 2026-10 | 高 |
| 社区帖子 | 2026-09 | 中 |
| 旧博客 | 2025-03 | 低 |

\`\`\`
下一步：等子 Agent 回来再合并结论
\`\`\`
`],
  ['dedupe-notes.ts', 'code', '笔记去重脚本', `// 按标题与正文摘要去重；只读，不写回笔记库
export type Note = { id: string; title: string; body: string };

export function dedupe(notes: Note[]): Note[] {
  const seen = new Set<string>();
  return notes.filter((n) => {
    const key = n.title.trim().toLowerCase() + '|' + n.body.slice(0, 64);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
`],
  ['expense-summary.csv', 'table', '十月报销汇总', `日期,类别,金额,状态
2026-10-03,交通,86.00,已报销
2026-10-09,餐饮,214.50,已报销
2026-10-15,办公用品,59.90,待审批
2026-10-21,差旅,1280.00,待审批
2026-10-28,交通,42.00,已报销
`],
];
for (const [file, kind, title, body] of docs) {
  writeFileSync(join(DIR, file), body);
  const preview: Record<string, unknown> = { excerpt: body.replace(/\s+/g, ' ').trim().slice(0, 280) };
  if (kind === 'code') {
    preview.language = 'typescript';
    preview.row_count = body.trimEnd().split('\n').length;
  }
  if (kind === 'table') preview.row_count = body.trimEnd().split('\n').length - 1;
  const mime = kind === 'markdown' ? 'text/markdown; charset=utf-8' : kind === 'code' ? 'text/plain; charset=utf-8' : 'text/csv; charset=utf-8';
  catalog.push({ file, kind, mime, title, preview });
}

for (const entry of catalog) {
  if (entry.kind === 'audio') entry.preview.peaks = peaksOf(entry.file);
  const size = statSync(join(DIR, entry.file)).size;
  if (size > 300 * 1024) throw new Error(`${entry.file} is ${size} bytes (> 300KB)`);
}
writeFileSync(join(DIR, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n');

// 同步到客户端 mock 副本，并生成 mock-media-catalog.ts（目录不存在则跳过）
const CLIENT = join(import.meta.dir, '..', '..');
if (existsSync(CLIENT)) {
  const pub = join(CLIENT, 'packages', 'api-mocks', 'mock-media');
  mkdirSync(pub, { recursive: true });
  for (const e of catalog) copyFileSync(join(DIR, e.file), join(pub, e.file));
  const withSize = catalog.map((e) => ({ ...e, size_bytes: statSync(join(DIR, e.file)).size }));
  const head = `/**\n * mock 媒体夹具目录：与 agent/personal-assistant/fixtures/media/catalog.json 同一批文件\n * （副本在 packages/api-mocks/mock-media/，只在 ?mode=mock 下使用）。由夹具目录生成，勿手改。\n */\nexport interface MockMediaEntry {\n  file: string\n  kind: string\n  mime: string\n  title: string\n  size_bytes: number\n  preview: Record<string, unknown>\n}\n\nexport const MOCK_MEDIA_CATALOG: MockMediaEntry[] = `;
  writeFileSync(join(CLIENT, 'packages', 'api-mocks', 'src', 'mock-media-catalog.ts'), head + JSON.stringify(withSize.map(({ file, kind, mime, title, size_bytes, preview }) => ({ file, kind, mime, title, preview, size_bytes })), null, 2) + '\n');
}
console.log(catalog.map((e) => `${e.file}\t${statSync(join(DIR, e.file)).size}`).join('\n'));
