/**
 * 生成 fixtures/media/ 下的两个示例 GLB（assistant.asset_upload.v1 的 model 类型），追加进 catalog.json，
 * 并同步到 client/personal-assistant 的 mock 副本与 mock-media-catalog.ts。不依赖 three，手写 glTF 2.0 二进制。
 *
 * - bot-blocky.glb：方块机器人，节点名就是关节表（root/hips/torso/head/arm_l/…），带 Wave、Nod 两个片段，
 *   客户端按名字自动映射到关节；也是「导出 → Blender 改 → 导入」往返的模板形状。
 * - prop-plant.glb：盆栽道具，无骨骼。
 *
 * 用法：bun run scripts/gen-model-fixtures.ts
 */
import { copyFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Vec3 = [number, number, number];
type Part = { name: string; parent?: string; at: Vec3; geo?: { center: Vec3; size: Vec3; mat: number }[] };
type Clip = { name: string; seconds: number; tracks: { node: string; times: number[]; quats: [number, number, number, number][] }[] };

const DIR = join(import.meta.dir, '..', 'fixtures', 'media');

function cube() {
  // 每个面 4 个顶点，带法线；单位立方体 [-0.5, 0.5]
  const faces: { n: Vec3; u: Vec3; v: Vec3 }[] = [
    { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0] },
    { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
    { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] },
    { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
    { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
    { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] },
  ];
  const pos: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  faces.forEach(({ n, u, v }, f) => {
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      pos.push(...([0, 1, 2].map((i) => 0.5 * n[i] + 0.5 * a * u[i] + 0.5 * b * v[i]) as Vec3));
      nor.push(...n);
    }
    idx.push(f * 4, f * 4 + 1, f * 4 + 2, f * 4, f * 4 + 2, f * 4 + 3);
  });
  return { pos: new Float32Array(pos), nor: new Float32Array(nor), idx: new Uint16Array(idx) };
}

const qz = (deg: number): [number, number, number, number] => [0, 0, Math.sin((deg * Math.PI) / 360), Math.cos((deg * Math.PI) / 360)];
const qx = (deg: number): [number, number, number, number] => [Math.sin((deg * Math.PI) / 360), 0, 0, Math.cos((deg * Math.PI) / 360)];

function buildGlb(opts: { parts: Part[]; materials: { name: string; rgb: Vec3; rough: number; emissive?: Vec3 }[]; clips?: Clip[]; generator: string }) {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const views: Record<string, unknown>[] = [];
  const accessors: Record<string, unknown>[] = [];
  const push = (data: ArrayBufferView, target?: number) => {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const pad = (4 - (bytes.byteLength % 4)) % 4;
    views.push({ buffer: 0, byteOffset: offset, byteLength: bytes.byteLength, ...(target ? { target } : {}) });
    chunks.push(bytes, new Uint8Array(pad));
    offset += bytes.byteLength + pad;
    return views.length - 1;
  };
  const c = cube();
  const posAcc = accessors.push({ bufferView: push(c.pos, 34962), componentType: 5126, count: c.pos.length / 3, type: 'VEC3', min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] }) - 1;
  const norAcc = accessors.push({ bufferView: push(c.nor, 34962), componentType: 5126, count: c.nor.length / 3, type: 'VEC3' }) - 1;
  const idxAcc = accessors.push({ bufferView: push(c.idx, 34963), componentType: 5123, count: c.idx.length, type: 'SCALAR' }) - 1;
  const meshes = opts.materials.map((m, i) => ({ name: `cube_${m.name}`, primitives: [{ attributes: { POSITION: posAcc, NORMAL: norAcc }, indices: idxAcc, material: i }] }));

  const nodes: Record<string, unknown>[] = [];
  const index = new Map<string, number>();
  const kids = new Map<number, number[]>();
  for (const p of opts.parts) {
    const i = nodes.push({ name: p.name, translation: p.at }) - 1;
    index.set(p.name, i);
    if (p.parent) kids.set(index.get(p.parent)!, [...(kids.get(index.get(p.parent)!) ?? []), i]);
    (p.geo ?? []).forEach((g, k) => {
      const gi = nodes.push({ name: `${p.name}_geo${k ? k + 1 : ''}`, translation: g.center, scale: g.size, mesh: g.mat }) - 1;
      kids.set(i, [...(kids.get(i) ?? []), gi]);
    });
  }
  for (const [i, list] of kids) nodes[i].children = list;
  const roots = opts.parts.filter((p) => !p.parent).map((p) => index.get(p.name)!);

  const animations = (opts.clips ?? []).map((clip) => {
    const samplers: Record<string, unknown>[] = [];
    const channels: Record<string, unknown>[] = [];
    for (const t of clip.tracks) {
      const input = accessors.push({ bufferView: push(new Float32Array(t.times)), componentType: 5126, count: t.times.length, type: 'SCALAR', min: [t.times[0]], max: [t.times.at(-1)] }) - 1;
      const output = accessors.push({ bufferView: push(new Float32Array(t.quats.flat())), componentType: 5126, count: t.quats.length, type: 'VEC4' }) - 1;
      samplers.push({ input, output, interpolation: 'LINEAR' });
      channels.push({ sampler: samplers.length - 1, target: { node: index.get(t.node), path: 'rotation' } });
    }
    return { name: clip.name, samplers, channels };
  });

  const json = {
    asset: { version: '2.0', generator: opts.generator },
    scene: 0,
    scenes: [{ nodes: roots }],
    nodes,
    meshes,
    materials: opts.materials.map((m) => ({
      name: m.name,
      pbrMetallicRoughness: { baseColorFactor: [...m.rgb, 1], metallicFactor: 0, roughnessFactor: m.rough },
      ...(m.emissive ? { emissiveFactor: m.emissive } : {}),
    })),
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: offset }],
    ...(animations.length ? { animations } : {}),
  };
  const bin = new Uint8Array(offset);
  let at = 0;
  for (const ch of chunks) {
    bin.set(ch, at);
    at += ch.byteLength;
  }
  let text = JSON.stringify(json);
  while (text.length % 4) text += ' ';
  const jsonBytes = new TextEncoder().encode(text);
  const total = 12 + 8 + jsonBytes.byteLength + 8 + bin.byteLength;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  out.set(new TextEncoder().encode('glTF'), 0);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonBytes.byteLength, true);
  out.set(new TextEncoder().encode('JSON'), 16);
  out.set(jsonBytes, 20);
  const binAt = 20 + jsonBytes.byteLength;
  dv.setUint32(binAt, bin.byteLength, true);
  out.set([0x42, 0x49, 0x4e, 0x00], binAt + 4);
  out.set(bin, binAt + 8);
  return out;
}

// 方块机器人：Y 朝上，单位米，脚底在 y=0，高约 1.9
const BODY = 0;
const ACCENT = 1;
const DARK = 2;
const SCREEN = 3;
const bot = buildGlb({
  generator: 'personal-assistant gen-model-fixtures',
  materials: [
    { name: 'body', rgb: [0.42, 0.55, 0.86], rough: 0.6 },
    { name: 'accent', rgb: [0.96, 0.78, 0.36], rough: 0.5 },
    { name: 'dark', rgb: [0.12, 0.13, 0.17], rough: 0.8 },
    { name: 'visor', rgb: [0.2, 0.9, 0.85], rough: 0.3, emissive: [0.1, 0.55, 0.5] },
  ],
  parts: [
    { name: 'root', at: [0, 0, 0] },
    { name: 'hips', parent: 'root', at: [0, 0.82, 0], geo: [{ center: [0, 0, 0], size: [0.46, 0.18, 0.28], mat: DARK }] },
    { name: 'leg_l', parent: 'hips', at: [0.13, -0.05, 0], geo: [{ center: [0, -0.37, 0], size: [0.17, 0.72, 0.2], mat: BODY }, { center: [0, -0.74, 0.04], size: [0.2, 0.08, 0.3], mat: DARK }] },
    { name: 'leg_r', parent: 'hips', at: [-0.13, -0.05, 0], geo: [{ center: [0, -0.37, 0], size: [0.17, 0.72, 0.2], mat: BODY }, { center: [0, -0.74, 0.04], size: [0.2, 0.08, 0.3], mat: DARK }] },
    { name: 'torso', parent: 'hips', at: [0, 0.09, 0], geo: [{ center: [0, 0.3, 0], size: [0.58, 0.6, 0.34], mat: BODY }, { center: [0, 0.34, 0.175], size: [0.24, 0.16, 0.02], mat: ACCENT }] },
    { name: 'head', parent: 'torso', at: [0, 0.62, 0], geo: [{ center: [0, 0.22, 0], size: [0.46, 0.4, 0.4], mat: BODY }, { center: [0, 0.24, 0.205], size: [0.34, 0.12, 0.02], mat: SCREEN }, { center: [0, 0.5, 0], size: [0.04, 0.16, 0.04], mat: ACCENT }] },
    { name: 'arm_l', parent: 'torso', at: [0.36, 0.54, 0], geo: [{ center: [0.02, -0.19, 0], size: [0.13, 0.38, 0.14], mat: BODY }] },
    { name: 'forearm_l', parent: 'arm_l', at: [0.02, -0.38, 0], geo: [{ center: [0, -0.16, 0], size: [0.12, 0.32, 0.13], mat: ACCENT }] },
    { name: 'arm_r', parent: 'torso', at: [-0.36, 0.54, 0], geo: [{ center: [-0.02, -0.19, 0], size: [0.13, 0.38, 0.14], mat: BODY }] },
    { name: 'forearm_r', parent: 'arm_r', at: [-0.02, -0.38, 0], geo: [{ center: [0, -0.16, 0], size: [0.12, 0.32, 0.13], mat: ACCENT }] },
  ],
  clips: [
    { name: 'Wave', seconds: 1.2, tracks: [
      { node: 'arm_r', times: [0, 0.3, 0.6, 0.9, 1.2], quats: [qz(0), qz(-150), qz(-130), qz(-150), qz(0)] },
      { node: 'forearm_r', times: [0, 0.3, 0.6, 0.9, 1.2], quats: [qz(0), qz(-20), qz(25), qz(-20), qz(0)] },
    ] },
    { name: 'Nod', seconds: 1, tracks: [{ node: 'head', times: [0, 0.25, 0.5, 0.75, 1], quats: [qx(0), qx(14), qx(0), qx(14), qx(0)] }] },
  ],
});

// 盆栽：花盆 + 三层叶团
const plant = buildGlb({
  generator: 'personal-assistant gen-model-fixtures',
  materials: [
    { name: 'pot', rgb: [0.78, 0.45, 0.32], rough: 0.85 },
    { name: 'soil', rgb: [0.25, 0.18, 0.12], rough: 0.95 },
    { name: 'leaf', rgb: [0.3, 0.62, 0.36], rough: 0.7 },
    { name: 'leaf_light', rgb: [0.46, 0.76, 0.42], rough: 0.7 },
  ],
  parts: [
    { name: 'plant', at: [0, 0, 0], geo: [
      { center: [0, 0.18, 0], size: [0.42, 0.36, 0.42], mat: 0 },
      { center: [0, 0.37, 0], size: [0.36, 0.03, 0.36], mat: 1 },
      { center: [0, 0.62, 0], size: [0.5, 0.42, 0.5], mat: 2 },
      { center: [0.06, 0.92, -0.04], size: [0.36, 0.32, 0.36], mat: 3 },
      { center: [-0.04, 1.14, 0.03], size: [0.2, 0.2, 0.2], mat: 2 },
    ] },
  ],
});

writeFileSync(join(DIR, 'bot-blocky.glb'), bot);
writeFileSync(join(DIR, 'prop-plant.glb'), plant);

type Entry = { file: string; kind: string; mime: string; title: string; preview: Record<string, unknown> };
const catalogPath = join(DIR, 'catalog.json');
const catalog = JSON.parse(readFileSync(catalogPath, 'utf8')) as Entry[];
const add: Entry[] = [
  { file: 'bot-blocky.glb', kind: 'model', mime: 'model/gltf-binary', title: '方块机器人（可绑到 Bot）', preview: {} },
  { file: 'prop-plant.glb', kind: 'model', mime: 'model/gltf-binary', title: '盆栽道具', preview: {} },
];
const next = [...catalog.filter((e) => !add.some((a) => a.file === e.file)), ...add];
writeFileSync(catalogPath, JSON.stringify(next, null, 2) + '\n');

const CLIENT = join(import.meta.dir, '..', '..');
if (existsSync(CLIENT)) {
  const pub = join(CLIENT, 'packages', 'api-mocks', 'mock-media');
  for (const e of add) copyFileSync(join(DIR, e.file), join(pub, e.file));
  const tsPath = join(CLIENT, 'packages', 'api-mocks', 'src', 'mock-media-catalog.ts');
  const src = readFileSync(tsPath, 'utf8');
  const marker = 'export const MOCK_MEDIA_CATALOG: MockMediaEntry[] = ';
  const at = src.indexOf(marker);
  const withSize = next.map((e) => ({ file: e.file, kind: e.kind, mime: e.mime, title: e.title, preview: e.preview, size_bytes: statSync(join(DIR, e.file)).size }));
  writeFileSync(tsPath, src.slice(0, at + marker.length) + JSON.stringify(withSize, null, 2) + '\n');
}
console.log(`bot-blocky.glb\t${bot.byteLength}\nprop-plant.glb\t${plant.byteLength}`);
