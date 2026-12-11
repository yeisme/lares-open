import { verticalModuleFlag } from './helpers/vertical-modules.js';
import { describe, expect, test } from 'bun:test';
import { ControlPlane, createServer } from '../src/core.js';
import { mediaServiceFor } from '../src/media/index.js';

describe('T2: Multimodal Image (Eikona) & Dual-Track Video (Aigora + Scaena) Service & HTTP Routes', () => {
  test('enforces openai/gpt-image-2.5-sunburst default, explicit pixel WxH, rejects 2k and local client paths, and supports compare_3 + adopt', async () => {
    const cp = new ControlPlane();
    const svc = mediaServiceFor(cp);

    await expect(
      svc.submitJob('yeisme', 'idem_bad_2k', { kind: 'image', prompt: 'hero portrait', size: '2k' }),
    ).rejects.toThrow('pixel canvas');

    await expect(
      svc.submitJob('yeisme', 'idem_bad_path', {
        kind: 'image',
        prompt: 'edit character coat',
        reference_uris: ['/Users/alice/Desktop/ref.png'],
      }),
    ).rejects.toThrow('filesystem paths are forbidden');

    const submitted = await svc.submitJob('yeisme', 'idem_img_cmp3', {
      kind: 'image',
      model_ref: 'gpt-image-2.5',
      aspect_ratio: '9:16',
      mode: 'compare_3',
      prompt: '赛博古风漫剧女主三视图角色设定卡',
      reference_uris: ['eikona://artifact/char_seed_01'],
    });
    const job = submitted.job as Record<string, unknown>;
    expect(job.model_ref).toBe('openai/gpt-image-2.5-sunburst');
    expect(job.size).toBe('1152x2048');
    expect(job.quality).toBe('high');
    expect((job.artifact_refs as string[]).length).toBe(3);

    const adopted = await svc.adoptCandidate('yeisme', String(job.job_ref), 'cand_2');
    expect((adopted.adopted_candidate as { candidate_id: string }).candidate_id).toBe('cand_2');
    expect(cp.artifacts.recent('yeisme', false).length).toBeGreaterThanOrEqual(3);
  });

  test('dual-track video (aigora_gateway + scaena_shot), lock-screen SSE redaction, unknown block & single-step reconcile over HTTP', async () => {
    using flag = verticalModuleFlag('1');
    const cp = new ControlPlane();
    const server = createServer(cp, 0, '127.0.0.1');
    const base = `http://127.0.0.1:${server.port}`;
    const authHeaders = { 'x-user-ref': 'yeisme' };

    try {
      const badI2v = await fetch(`${base}/v1/media/jobs`, {
        method: 'POST',
        headers: { ...authHeaders, 'content-type': 'application/json', 'idempotency-key': 'k_bad_i2v' },
        body: JSON.stringify({ kind: 'video_i2v', prompt: '女主转身拔剑' }),
      });
      expect(badI2v.status).toBe(400);

      const scaenaRes = await fetch(`${base}/v1/media/jobs`, {
        method: 'POST',
        headers: { ...authHeaders, 'content-type': 'application/json', 'idempotency-key': 'k_scaena_1' },
        body: JSON.stringify({
          kind: 'video_i2v',
          route: 'scaena_shot',
          prompt: '雨夜屋顶对峙镜头 01',
          duration_s: 10,
          resolution: '1080p',
          confirmed: true,
          reference_uris: ['eikona://artifact/lead_anchor_v1'],
          scaena_binding: {
            project_ref: 'proj_drama_01',
            episode_ref: 'ep_01',
            shot_ref: 'shot_01',
            character_anchor_refs: ['eikona://artifact/lead_anchor_v1'],
            sonora_audio_ref: 'sonora://voice/line_01',
          },
        }),
      });
      expect(scaenaRes.status).toBe(201);
      const scaenaBody = (await scaenaRes.json()) as {
        job: { status: string; artifact_refs: string[]; scaena_binding: { solocut_bundle_ref: string } };
      };
      expect(scaenaBody.job.status).toBe('succeeded');
      expect(scaenaBody.job.artifact_refs.length).toBe(1);
      expect(scaenaBody.job.scaena_binding.solocut_bundle_ref).toBe('solocut_bundle:proj_drama_01:ep_01');

      const svc = mediaServiceFor(cp);
      svc.adapter = {
        async submit() {
          return { status: 'unknown', upstream_op_ref: 'uop_timeout_99' };
        },
        async probe() {
          return { status: 'settled_succeeded', upstream_op_ref: 'uop_timeout_99', external_uris: ['aigora://video/settled_99'] };
        },
      };

      cp.store.deviceLocked.set('yeisme', false);
      const unkRes = await fetch(`${base}/v1/media/jobs`, {
        method: 'POST',
        headers: { ...authHeaders, 'content-type': 'application/json', 'idempotency-key': 'k_unk_1' },
        body: JSON.stringify({ kind: 'video_t2v', prompt: '秘密发布会开场片头', duration_s: 5, resolution: '720p' }),
      });
      expect(unkRes.status).toBe(201);
      const unkBody = (await unkRes.json()) as { job: { job_ref: string; status: string; reconcile_required: boolean } };
      expect(unkBody.job.status).toBe('unknown');
      expect(unkBody.job.reconcile_required).toBe(true);

      const dupRes = await fetch(`${base}/v1/media/jobs`, {
        method: 'POST',
        headers: { ...authHeaders, 'content-type': 'application/json', 'idempotency-key': 'k_unk_dup_retry' },
        body: JSON.stringify({ kind: 'video_t2v', prompt: '秘密发布会开场片头', duration_s: 5, resolution: '720p' }),
      });
      expect(dupRes.status).toBe(409);

      cp.store.deviceLocked.set('yeisme', true);
      const lockedGet = await fetch(`${base}/v1/media/jobs/${unkBody.job.job_ref}`, { headers: authHeaders });
      const lockedJson = (await lockedGet.json()) as {
        job: { prompt: string; redacted_preview: string; reference_uris: string[]; error_message?: string };
      };
      expect(lockedJson.job.prompt).toBe('');
      expect(lockedJson.job.reference_uris).toEqual([]);
      expect(lockedJson.job.error_message).toBeUndefined();
      expect(lockedJson.job.redacted_preview).toBe('已保护（锁屏）');

      cp.store.deviceLocked.set('yeisme', false);
      const recRes = await fetch(`${base}/v1/media/jobs/${unkBody.job.job_ref}/reconcile`, {
        method: 'POST',
        headers: authHeaders,
      });
      expect(recRes.status).toBe(200);
      const recBody = (await recRes.json()) as {
        reconciled: boolean;
        resolution: string;
        job: { status: string; artifact_refs: string[] };
      };
      expect(recBody.reconciled).toBe(true);
      expect(recBody.resolution).toBe('settled_succeeded');
      expect(recBody.job.status).toBe('succeeded');
      expect(recBody.job.artifact_refs.length).toBe(1);
    } finally {
      server.stop();
    }
  });
});
