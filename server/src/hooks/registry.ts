import type { Hook, HookAuditRecord, HookContext, HookResult, HookStage } from './types.js'

export class HookRegistry {
  private handlers = new Map<HookStage, Map<string, Hook>>()
  constructor(private record: (audit: HookAuditRecord) => void | Promise<void>) {}

  register(stage: HookStage, id: string, hook: Hook) {
    const handlers = this.handlers.get(stage) ?? new Map<string, Hook>()
    if (handlers.has(id)) throw new Error('Duplicate hook registration: ' + id)
    handlers.set(id, hook)
    this.handlers.set(stage, handlers)
  }
  /** Registration order is stable; a block, approval pause or hook fault short-circuits this stage. */
  async run(stage: HookStage, input: HookContext): Promise<HookResult> {
    const context = { ...input }
    let result: HookResult = { decision: 'continue', reason: 'ok' }
    for (const [hook_id, hook] of this.handlers.get(stage) ?? []) {
      try { result = await hook(context) }
      catch { result = { decision: 'block', reason: 'hook_failed' } }
      await this.record({ audit_id: crypto.randomUUID(), owner_ref: input.owner_ref, correlation_id: input.correlation_id,
        occurred_at: new Date().toISOString(), hook_id, stage, decision: result.decision, reason: result.reason,
        ...(result.output_ref ? { output_ref: result.output_ref } : {}) })
      if (result.decision !== 'continue') return result
      if ('output' in result) context.output = result.output
    }
    return { ...result, ...('output' in context ? { output: context.output } : {}) }
  }
  async runTool(context: HookContext, invoke: () => Promise<unknown>): Promise<HookResult> {
    const turn = await this.run('PreTurn', context)
    if (turn.decision !== 'continue') return turn
    let result: HookResult
    try {
      const guard = await this.run('PreToolCall', context)
      result = guard.decision === 'continue' ? await this.run('PostToolCall', { ...context, output: await invoke() }) : guard
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'context_overflow') await this.run('OnContextOverflow', context)
      await this.run('OnStepError', context)
      await this.run('PostTurn', context)
      throw error
    }
    const end = await this.run('PostTurn', context)
    return end.decision === 'continue' ? result : end
  }
}
