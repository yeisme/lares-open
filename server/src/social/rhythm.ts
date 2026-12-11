import type { Group } from './service.js';
import type { SocialRecord } from './repository.js';
import type { SocialService } from './service.js';
import { conflict, invalid, isObj, notFound, oneOf, REDACTED, rid, str, stripSecrets } from './util.js';

interface BriefRec extends SocialRecord { kind: 'morning' | 'eod'; date: string; opened_count: number }
interface Item { item_id: string; kind: 'needs_you' | 'done' | 'plan' | 'note'; text: string; sensitivity: 'private'; redacted_preview: string }

export class Rhythm {
  constructor(private readonly svc: SocialService) {}

  brief(owner: string, spaceRef: string, kindRaw: string) {
    const kind = oneOf(kindRaw, ['morning', 'eod'] as const, 'kind');
    const space = this.svc.space(owner, spaceRef);
    const date = this.svc.today();
    const locked = this.svc.isLocked(owner);
    const items: Item[] = [];
    const add = (k: Item['kind'], text: string) => items.push({ item_id: `it_${items.length}`, kind: k, text, sensitivity: 'private', redacted_preview: REDACTED });
    const groups = this.svc.groups(owner, spaceRef);
    const gs = this.svc.genomes(owner, spaceRef);
    if (kind === 'morning') {
      for (const g of groups) {
        const o = this.svc.orch(owner, g.ref);
        if (o.pending_ruling) add('needs_you', `「${g.name}」等你裁决：${String(o.pending_ruling.block.question ?? '')}`);
        for (const r of o.overtime_requests.filter((x) => x.status === 'pending')) add('needs_you', `${this.svc.genome(owner, r.bot_ref).name} 申请加班`);
      }
      const open = this.svc.repo.list<{ title?: string; state?: string } & SocialRecord>('mission', owner, (m) => m.state !== 'done');
      for (const m of open.slice(0, 5)) add('plan', `进行中：${m.title ?? ''}`);
      add('note', `今日预算：空间余额 ${this.svc.budget(owner, space).remaining_units} 单位`);
    } else {
      const done = this.svc.repo.list<{ title?: string; state?: string } & SocialRecord>('mission', owner, (m) => m.state === 'done');
      for (const m of done.slice(0, 5)) add('done', `已完成：${m.title ?? ''}`);
      add('note', `《昨日小记》${date}：今天共 ${groups.reduce((n, g: Group) => n + g.messages.filter((m) => m.kind === 'turn').length, 0)} 条发言，已用 ${gs.reduce((n, g) => n + this.svc.spentToday(g), 0)} 单位。`);
    }
    const sparks = this.svc.repo.list<SocialRecord & { day?: string; bot_refs?: string[]; card?: { text: string } }>('spark', owner, (s) => s.space_ref === spaceRef && s.day === date)
      .map((s) => ({ spark_id: s.ref, bot_refs: s.bot_refs!, text: s.card!.text }));
    const refId = `brief_${spaceRef}_${kind}_${date}`;
    const prior = this.svc.repo.get<BriefRec>('brief', refId, owner);
    const first = !prior || prior.opened_count === 0;
    const rec: BriefRec = { ref: refId, owner_ref: owner, space_ref: spaceRef, revision: (prior?.revision ?? 0) + 1, kind, date, opened_count: (prior?.opened_count ?? 0) + (locked ? 0 : 1), items, sparks } as BriefRec;
    this.svc.repo.put('brief', rec);
    return {
      schema: 'assistant.rhythm.v1', brief_id: refId, kind, space_ref: spaceRef, date, first_open_today: first && !locked, batch_dispatch: kind === 'morning',
      items: items.map((i) => (locked ? { ...i, text: '' } : i)),
      sparks: sparks.map((s) => (locked ? { ...s, text: REDACTED } : s)), locked,
    };
  }

  /** Successful run / completed group thread -> PromptApp draft (never persisted as a PromptApp automatically). */
  extractPlaybook(owner: string, input: Record<string, unknown>, lookupRun: (ref: string) => { status: string; summary?: string } | undefined) {
    const kind = oneOf(input.source_kind, ['group', 'run'] as const, 'source_kind');
    const ref = str(input.source_ref, 'source_ref', 120);
    const steps: Array<{ step: number; role: string; instruction: string }> = [];
    let goal = '';
    if (kind === 'group') {
      const g = this.svc.repo.get<Group>('group', ref, owner);
      if (!g) throw notFound('group', ref);
      const o = this.svc.orch(owner, ref);
      if (o.status !== 'idle' || g.completed_turns < 1) throw conflict('source_not_completed', 'Only completed group threads can be extracted.');
      goal = g.messages.find((m) => m.author_kind === 'human' && m.channel === 'group')?.text ?? '';
      let n = 0;
      for (const m of g.messages.filter((x) => x.kind === 'turn' && x.channel === 'group')) steps.push({ step: ++n, role: m.author_ref, instruction: stripSecrets(m.text).slice(0, 200) });
    } else {
      const run = lookupRun(ref);
      if (!run) throw notFound('run', ref);
      if (run.status !== 'completed') throw conflict('source_not_completed', 'Only successfully completed runs can be extracted.');
      goal = run.summary ?? ref;
      steps.push({ step: 1, role: 'run', instruction: stripSecrets(goal).slice(0, 200) });
    }
    if (!steps.length) throw conflict('source_not_completed', 'Source has no reusable steps.');
    const title = typeof input.title === 'string' && input.title ? stripSecrets(input.title).slice(0, 60) : `SOP：${stripSecrets(goal).slice(0, 40)}`;
    return {
      schema: 'assistant.prompt_app_draft.v1', draft_ref: rid('draft'), status: 'draft', persisted: false, title,
      template: `目标：{{goal}}\n按以下步骤执行：\n${steps.map((s) => `${s.step}. ${s.instruction}`).join('\n')}`,
      params: [{ name: 'goal', label: '目标', default: stripSecrets(goal).slice(0, 200) }], steps, source: { kind, ref },
    };
  }
}
void invalid; void isObj;
