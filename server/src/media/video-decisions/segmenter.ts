import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { VideoSegmentCandidate, VideoSourceInput } from '../../../../packages/contracts/src/gemini-decisions.js';
import { ControlPlaneApiError } from '../../errors.js';
import { resolveDecisionFile } from '../../decisions/paths.js';
import type { ControlPlane } from '../../core.js';
import { connectedEditroom, type Editroom } from './editroom.js';

export type CommandRunner = (command: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
const exec = promisify(execFile);
export const runMediaCommand: CommandRunner = async (cmd, args) => {
  try {
    return await exec(cmd, args, { timeout: 600_000, maxBuffer: 32 * 1024 * 1024 });
  } catch {
    throw new ControlPlaneApiError(502, 'media_command_failed', cmd + ' could not process the media.');
  }
};
export const safeVideoPath = (path: string) => resolveDecisionFile(path, true);
export function mediaInput(path: string) {
  return ['-protocol_whitelist', 'file', '-f', /\.(mkv|webm)$/i.test(path) ? 'matroska' : 'mov', '-i', path];
}
export async function probeMedia(path: string, run = runMediaCommand) {
  const { stdout } = await run('ffprobe', [
    '-v',
    'error',
    '-show_format',
    '-show_streams',
    '-of',
    'json',
    ...mediaInput(path),
  ]);
  const info = JSON.parse(stdout);
  const video = info.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
  const duration = Number(info.format.duration);
  if (!video || !Number.isFinite(duration) || duration <= 0) {
    throw new ControlPlaneApiError(400, 'invalid_media', 'A finite video stream is required.');
  }
  const [n, d] = String(video.avg_frame_rate).split('/').map(Number);
  return {
    duration,
    width: Number(video.width),
    height: Number(video.height),
    fps: n / d,
    audio: info.streams.some((s: { codec_type: string }) => s.codec_type === 'audio'),
  };
}

function intervals(duration: number, cuts: number[]) {
  const edges = [0];
  for (const t of [...new Set(cuts)].sort((a, b) => a - b)) {
    if (t - edges.at(-1)! >= 2 && duration - t >= 2) edges.push(t);
  }
  edges.push(duration);
  return edges.slice(1).flatMap((end, i) => {
    const start = edges[i], count = Math.ceil((end - start) / 15);
    return Array.from(
      { length: count },
      (_, k) => [start + (end - start) * k / count, start + (end - start) * (k + 1) / count],
    );
  });
}
export async function makeProxy(
  path: string,
  output: string,
  fps: number,
  run = runMediaCommand,
  clip?: { start_s: number; duration_s: number },
) {
  await run('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    ...(clip ? ['-ss', String(clip.start_s)] : []),
    ...mediaInput(path),
    ...(clip ? ['-t', String(clip.duration_s)] : []),
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-vf',
    'fps=' + fps + ',scale=-2:480',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-preset',
    'ultrafast',
    '-crf',
    '30',
    '-c:a',
    'aac',
    '-ac',
    '1',
    '-b:a',
    '64k',
    '-movflags',
    '+faststart',
    '-n',
    output,
  ]);
}
type MediaRow = {
  kind?: string;
  name?: string;
  folder?: string;
  duration?: number;
  score?: number;
  asset_id?: string;
  id?: string;
  path?: string;
  file_path?: string;
  start?: number;
  end?: number;
  start_s?: number;
  end_s?: number;
  text?: string;
};
function rows(data: Record<string, unknown>, ...fields: string[]): MediaRow[] {
  const list = Array.isArray(data) ? data : fields.map((k) => data[k]).find(Array.isArray);
  return (list ?? []).filter((v: unknown) => v && typeof v === 'object');
}
export async function segmentVideo(
  control: ControlPlane,
  owner: string,
  source: VideoSourceInput,
  opts: { proxy_fps?: number; run?: CommandRunner; editroom?: Editroom } = {},
) {
  const run = opts.run ?? runMediaCommand;
  const dir = await mkdtemp(join(tmpdir(), 'lares-precut-'));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  const sources: { path: string; ref: string; asset_id?: string; moments?: MediaRow[]; transcript?: MediaRow[] }[] =
    [];
  try {
    if (source.kind === 'local_file') {
      const path = await safeVideoPath(source.path);
      sources.push({ path, ref: path });
    } else if (source.kind === 'artifact_ref') {
      const { artifact, bytes } = control.artifacts.readRawBytes(
        owner,
        source.artifact_ref,
        !!control.store.deviceLocked.get(owner),
      );
      const extension = ({
        'video/mp4': '.mp4',
        'video/webm': '.webm',
        'video/quicktime': '.mov',
        'video/x-matroska': '.mkv',
      } as Record<string, string>)[artifact.mime];
      if (!extension) throw new ControlPlaneApiError(400, 'invalid_media', 'Artifact is not a supported video.');
      const path = join(dir, 'source' + extension);
      await writeFile(path, bytes);
      sources.push({ path, ref: source.artifact_ref });
    } else {
      const editroom = opts.editroom ?? connectedEditroom(control, owner);
      if (!editroom) {
        throw new ControlPlaneApiError(503, 'editroom_unavailable', 'Connect Editroom or select a local video.');
      }
      const media = rows(await editroom.call('list_media', {}), 'assets', 'media', 'items');
      for (const row of media) {
        const id = row.asset_id ?? row.id;
        if (!id || (row.kind && row.kind !== 'video') || (source.asset_ids && !source.asset_ids.includes(id))) {
          continue;
        }
        const path = await safeVideoPath(
          row.path ?? row.file_path ?? (row.folder && row.name ? row.folder + '/' + row.name : ''),
        );
        const analysis = await editroom.call('analyze_media', { asset_id: id });
        const transcript = await editroom.call('get_transcript', { asset_id: id });
        sources.push({
          path,
          ref: path,
          asset_id: id,
          moments: rows(analysis, 'moments', 'scenes', 'segments'),
          transcript: rows(transcript, 'sentences', 'segments', 'words', 'transcript'),
        });
      }
      if (!sources.length || source.asset_ids?.some((id) => !sources.some((s) => s.asset_id === id))) {
        throw new ControlPlaneApiError(404, 'media_missing', 'Requested Editroom media was not found.');
      }
    }
    const groups = [];
    let index = 0;
    for (const [i, src] of sources.entries()) {
      const info = await probeMedia(src.path, run);
      const cuts: number[] = [];
      const silence: [number, number][] = [];
      if (src.moments?.length || src.transcript?.length) {
        for (const m of [...(src.moments ?? []), ...(src.transcript ?? [])]) {
          cuts.push(Number(m.start_s ?? m.start), Number(m.end_s ?? m.end));
        }
      } else {
        const { stderr } = await run('ffmpeg', [
          '-nostdin',
          '-hide_banner',
          '-nostats',
          ...mediaInput(src.path),
          '-vf',
          'scdet=threshold=12',
          ...(info.audio ? ['-af', 'silencedetect=n=-35dB:d=0.45'] : []),
          '-f',
          'null',
          '-',
        ]);
        for (const m of stderr.matchAll(/lavfi\.scd\.time:\s*([\d.]+)/g)) cuts.push(Number(m[1]));
        let start = 0;
        for (const m of stderr.matchAll(/silence_(start|end):\s*([\d.]+)/g)) {
          const t = Number(m[2]);
          cuts.push(t);
          if (m[1] === 'start') start = t;
          else silence.push([start, t]);
        }
      }
      const segments: VideoSegmentCandidate[] = [];
      for (const [start, end] of intervals(info.duration, cuts)) {
        const thumb = join(dir, 'thumb-' + index + '.jpg');
        await run('ffmpeg', [
          '-nostdin',
          '-v',
          'error',
          '-ss',
          String((start + end) / 2),
          ...mediaInput(src.path),
          '-frames:v',
          '1',
          '-vf',
          'scale=240:-2',
          '-q:v',
          '6',
          thumb,
        ]);
        const excerpt = src.transcript?.filter((m) =>
          Number(m.start_s ?? m.start) < end && Number(m.end_s ?? m.end) > start
        ).map((m) => m.text).filter(Boolean).join(' ');
        segments.push({
          segment_id: 'seg_' + index,
          index: index++,
          source_ref: src.ref,
          asset_id: src.asset_id,
          start_s: start,
          end_s: end,
          duration_s: end - start,
          thumbnail_url: 'data:image/jpeg;base64,' + (await readFile(thumb)).toString('base64'),
          transcript_excerpt: excerpt,
          pre_metrics: info.audio && !src.moments
            ? {
              silence_ratio: Math.min(
                1,
                silence.reduce((s, [a, b]) => s + Math.max(0, Math.min(end, b) - Math.max(start, a)), 0) /
                  (end - start),
              ),
            }
            : undefined,
        });
      }
      const proxyPath = join(dir, 'proxy-' + i + '.mp4');
      await makeProxy(src.path, proxyPath, opts.proxy_fps ?? 1.5, run);
      groups.push({ sourcePath: src.path, proxyPath, segments, info });
    }
    return { groups, dir, cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
