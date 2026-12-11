import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { VideoCutExecuteRequest, VideoCutPlan } from '../../../../../packages/contracts/src/gemini-decisions.js';
import { ControlPlaneApiError } from '../../../errors.js';
import { mediaInput, probeMedia, runMediaCommand, safeVideoPath } from '../segmenter.js';

export function keptClips(plan: VideoCutPlan) {
  if (plan.segments.some((s) => s.zone === 'needs_you')) {
    throw new ControlPlaneApiError(409, 'ruling_required', 'Resolve all review segments before exporting.');
  }
  const kept = plan.segments.filter((s) => s.effective_action !== 'cut').sort((a, b) =>
    a.order_index - b.order_index || a.index - b.index
  );
  if (!kept.length) throw new ControlPlaneApiError(409, 'empty_cut', 'The cut has no retained segments.');
  return kept;
}
export async function renderRoughCutMp4(
  plan: VideoCutPlan,
  outPath: string,
  opts: Pick<VideoCutExecuteRequest, 'loudness_lufs' | 'shape'> = {},
) {
  const clips = keptClips(plan);
  const refs = [...new Set(clips.map((s) => s.source_ref))];
  const input = await Promise.all(refs.map(async (ref) => {
    const path = await safeVideoPath(ref);
    return { path, info: await probeMedia(path) };
  }));
  const [w, h] = opts.shape === 'vertical'
    ? [720, 1280]
    : opts.shape === 'square'
    ? [720, 720]
    : opts.shape === 'portrait'
    ? [720, 900]
    : [Math.max(2, input[0].info.width & ~1), Math.max(2, input[0].info.height & ~1)];
  const filters: string[] = [], labels: string[] = [];
  for (const [i, s] of clips.entries()) {
    const idx = refs.indexOf(s.source_ref);
    const trim = 'start=' + s.start_s + ':end=' + s.end_s;
    filters.push(
      '[' + idx + ':v:0]trim=' + trim + ',setpts=PTS-STARTPTS,scale=' + w + ':' + h +
        ':force_original_aspect_ratio=decrease,pad=' + w + ':' + h +
        ':(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v' + i + ']',
    );
    const audio = input[idx].info.audio
      ? '[' + idx + ':a:0]atrim=' + trim
      : 'anullsrc=r=48000:cl=stereo,atrim=duration=' + s.duration_s;
    filters.push(audio + ',asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo[a' + i + ']');
    labels.push('[v' + i + '][a' + i + ']');
  }
  filters.push(labels.join('') + 'concat=n=' + clips.length + ':v=1:a=1[vout][acat]');
  const lufs = opts.loudness_lufs;
  if (lufs !== undefined) {
    if (!Number.isFinite(lufs) || lufs < -24 || lufs > -9) {
      throw new ControlPlaneApiError(400, 'invalid_loudness', 'Invalid loudness target.');
    }
    filters.push('[acat]loudnorm=I=' + lufs + ':TP=-1:LRA=11[aout]');
  }
  await runMediaCommand('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    ...input.flatMap((s) => mediaInput(s.path)),
    '-filter_complex',
    filters.join(';'),
    '-map',
    '[vout]',
    '-map',
    lufs === undefined ? '[acat]' : '[aout]',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    '-movflags',
    '+faststart',
    '-n',
    outPath,
  ]);
  return outPath;
}

const xml = (s: string) =>
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replaceAll('&', '&amp;').replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const frame = (t: number) => Math.round(30 * t);
const time = (f: number) => f + '/30s';
export function generateFcpxml11(plan: VideoCutPlan) {
  const clips = keptClips(plan);
  const sources = [...new Set(clips.map((s) => s.source_ref))];
  const resources = sources.map((ref, i) => {
    const duration = Math.max(...plan.segments.filter((s) => s.source_ref === ref).map((s) => frame(s.end_s)));
    return '<asset id="r' + (i + 2) + '" name="' + xml(basename(ref)) + '" hasVideo="1" start="0s" duration="' +
      time(duration) + '" format="r1"><media-rep kind="original-media" src="' + xml(pathToFileURL(ref).href) +
      '"/></asset>';
  });
  let cursor = 0;
  const spine = clips.map((s) => {
    const start = frame(s.start_s), duration = Math.max(1, frame(s.end_s) - start);
    const item = '<asset-clip ref="r' + (sources.indexOf(s.source_ref) + 2) + '" name="' + xml(s.segment_id) +
      '" offset="' + time(cursor) + '" start="' + time(start) + '" duration="' + time(duration) + '"/>';
    cursor += duration;
    return item;
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE fcpxml>',
    '<fcpxml version="1.11"><resources>',
    '<format id="r1" name="FFVideoFormat1080p30" frameDuration="1/30s" width="1920" height="1080"/>',
    ...resources,
    '</resources><library><event name="Lares"><project name="' + xml(plan.title) +
    '"><sequence format="r1" duration="' + time(cursor) + '" tcStart="0s" tcFormat="NDF"><spine>',
    ...spine,
    '</spine></sequence></project></event></library></fcpxml>',
  ].join('\n');
}
function tc(f: number) {
  return [Math.floor(f / 108000), Math.floor(f / 1800) % 60, Math.floor(f / 30) % 60, f % 30].map((n) =>
    String(n).padStart(2, '0')
  ).join(':');
}
export function generateCmx3600Edl(plan: VideoCutPlan) {
  const lines = ['TITLE: ' + plan.title.replace(/[\r\n]/g, ' '), 'FCM: NON-DROP FRAME', ''];
  let cursor = 0;
  for (const [i, s] of keptClips(plan).entries()) {
    const start = frame(s.start_s), end = Math.max(start + 1, frame(s.end_s)), next = cursor + end - start;
    lines.push(
      [String(i + 1).padStart(3, '0'), 'AX', 'V', 'C', tc(start), tc(end), tc(cursor), tc(next)].join('  '),
      '* FROM CLIP NAME: ' + basename(s.source_ref).replace(/[\r\n]/g, ' '),
      '',
    );
    cursor = next;
  }
  return lines.join('\n');
}
