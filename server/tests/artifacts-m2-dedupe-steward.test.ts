import { describe, expect, test } from 'bun:test';
import { createSeededControlPlane } from '../src/core.js';
import { assetHubFor } from '../src/http/server.js';

describe('asset library M2 duplicate steward proposals', () => {
  test('creates an idempotent archive proposal for active duplicate members', async () => {
    const c = createSeededControlPlane(undefined, 'yeisme');
    const original = c.artifacts.require('yeisme', 'art_seed_weekly_brief');
    const copy = c.artifacts.createArtifact('yeisme', { kind: original.kind, title: '副本', mime: original.mime, sensitivity: original.sensitivity, preview: original.preview, content: original.content });
    const group = c.artifacts.spatialIndex('yeisme', false, { refs: `${original.artifact_ref},${copy.artifact_ref}` }).items[0]?.dup_group;
    expect(group).toBeTruthy();
    const runtime = assetHubFor(c);
    const body = { schema: 'lares.asset_duplicate_proposal.v1', groups: [{ dup_group: group, keep_ref: original.artifact_ref, member_refs: [original.artifact_ref, copy.artifact_ref] }] };
    const proposal = c.assetLibrary.duplicateProposal('yeisme', body, 'm2-dedupe-1', false, () => c.assertWritable(), runtime.steward);
    expect(proposal).toMatchObject({ action_kind: 'archive_artifact', estimated_reclaim_bytes: 0 });
    expect(proposal.affected_assets).toHaveLength(1);
    expect(proposal.affected_assets[0]?.asset_ref).toBe(copy.artifact_ref);
    expect(proposal.affected_assets[0]?.display_name).not.toContain('/Users/');
    expect(c.assetLibrary.duplicateProposal('yeisme', body, 'm2-dedupe-1', false, () => c.assertWritable(), runtime.steward).proposal_ref).toBe(proposal.proposal_ref);
    expect(() => c.assetLibrary.duplicateProposal('yeisme', { ...body, groups: [{ ...body.groups[0], keep_ref: copy.artifact_ref }] }, 'm2-dedupe-1', false, () => c.assertWritable(), runtime.steward)).toThrow('different payload');
    const executed = await runtime.steward.decideProposal('yeisme', proposal.proposal_ref, { decision: 'approve', proposal_digest: proposal.proposal_digest });
    expect(executed.status).toBe('executed');
    expect(executed.receipt_ref).toBeTruthy();
    expect(c.artifacts.require('yeisme', copy.artifact_ref).trashed_at).toBeTruthy();
    expect(c.artifacts.require('yeisme', original.artifact_ref).trashed_at).toBeUndefined();
    expect(c.artifacts.spatialIndex('yeisme', false, { refs: `${original.artifact_ref},${copy.artifact_ref}` }).items.find((item) => item.artifact_ref === copy.artifact_ref)?.dup_group).toBeUndefined();
    c.dispose();
  });
});
