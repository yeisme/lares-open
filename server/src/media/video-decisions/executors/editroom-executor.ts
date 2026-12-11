import type {
  VideoCutExecuteRequest,
  VideoCutExecutionReceipt,
  VideoCutPlan,
} from '../../../../../packages/contracts/src/gemini-decisions.js';
import { ControlPlaneApiError } from '../../../errors.js';
import type { Editroom } from '../editroom.js';
import { keptClips } from './headless-executor.js';
import { safeVideoPath } from '../segmenter.js';

export async function executeEditroom(
  room: Editroom | undefined,
  plan: VideoCutPlan,
  input: VideoCutExecuteRequest,
  receipt: VideoCutExecutionReceipt,
  checkpoint: () => void | Promise<void>,
) {
  const clips = keptClips(plan);
  const required = [
    'add_clip',
    'save_project',
    ...(clips.some((s) => !s.asset_id) ? ['import_media'] : []),
    ...(input.export_after_edit ? ['export'] : []),
  ];
  if (!room || required.some((n) => !room.has(n))) {
    throw new ControlPlaneApiError(
      503,
      'editroom_unavailable',
      'Connect an Editroom server with the required timeline tools.',
    );
  }
  const sources = new Map<string, string>();
  for (const s of clips) {
    if (!s.asset_id && !sources.has(s.source_ref)) sources.set(s.source_ref, await safeVideoPath(s.source_ref));
  }
  try {
    const assets = new Map<string, string>();
    for (const [ref, path] of sources) {
      const row = await room.call('import_media', { paths: [path] });
      const imported = Array.isArray(row)
        ? row[0]
        : Array.isArray(row.items)
        ? row.items[0]
        : Array.isArray(row.assets)
        ? row.assets[0]
        : row;
      const id = imported?.asset_id ?? imported?.id;
      if (typeof id !== 'string' || !id) throw Error();
      assets.set(ref, id);
    }
    for (const s of clips) {
      const result = await room.call('add_clip', {
        asset_id: s.asset_id ?? assets.get(s.source_ref),
        source_start: s.start_s,
        duration: s.duration_s,
        track: 'V1',
      });
      const added = Array.isArray(result.clips) ? result.clips.find((c) => c.track === 'V1') : result;
      const clip_id = added?.clip_id ?? added?.id;
      if (typeof clip_id !== 'string' || !clip_id) throw Error();
      receipt.applied_clip_ids.push(clip_id);
      await checkpoint();
      const hints = s.edit_hints;
      if (
        input.include_speed_ramps !== false && hints?.speed_hint && hints.speed_hint !== 'normal_1x' &&
        room.has('set_speed_ramp')
      ) await room.call('set_speed_ramp', { clip_id, speed: hints.speed_hint === 'slowmo_0_5x' ? 0.5 : 2 });
      if (
        receipt.applied_clip_ids.length > 1 && input.include_transitions !== false && hints?.transition &&
        hints.transition !== 'none' && room.has('set_transition')
      ) await room.call('set_transition', { clip_id, kind: hints.transition });
      if (input.include_grade && hints?.grade_look && room.has('set_grade')) {
        await room.call('set_grade', { clip_ids: [clip_id], look: hints.grade_look });
      }
      if (
        input.include_captions !== false && (s.transcript_excerpt || hints?.caption_emphasis) &&
        room.has('set_captions')
      ) await room.call('set_captions', { clip_ids: [clip_id], highlight: hints?.caption_emphasis ?? false });
    }
    await room.call('save_project', {});
    if (input.export_after_edit) {
      await room.call('export', { wait: true, shape: input.shape, loudness: input.loudness_lufs });
    }
    receipt.status = 'succeeded';
    receipt.undo_hint = 'editroom.history';
  } catch {
    receipt.status = 'unknown';
    receipt.reconcile_required = true;
    receipt.error_code = 'editroom_outcome_unknown';
    receipt.error_message = 'Editroom could not confirm completion. Inspect the existing project.';
  }
  return receipt;
}
export async function reconcileEditroom(room: Editroom | undefined, receipt: VideoCutExecutionReceipt) {
  if (!room?.has('get_project')) {
    throw new ControlPlaneApiError(503, 'editroom_unavailable', 'Connect Editroom to inspect the project.');
  }
  // Seeing the acknowledged clips cannot prove a timed-out save, export or extra clip succeeded.
  const snapshot = await room.call('get_project', {});
  const tracks = Array.isArray(snapshot.tracks) ? snapshot.tracks : [];
  const clips = Array.isArray(snapshot.clips)
    ? snapshot.clips
    : tracks.flatMap((t) => Array.isArray(t?.clips) ? t.clips : []);
  return {
    observed_clip_ids: receipt.applied_clip_ids.filter((id) => clips.some((c) => c?.clip_id === id || c?.id === id)),
    reconcile_required: true,
  };
}
