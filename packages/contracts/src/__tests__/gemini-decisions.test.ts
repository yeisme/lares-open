import { describe, expect, it } from 'bun:test'
import {
  DecisionEvaluateRequestSchema,
  DecisionQuestionsMapSchema,
  GEMINI_DECISIONS_MAX_QUESTIONS,
  VIDEO_CUT_PLAN_SCHEMA,
  VideoCutAnalyzeRequestSchema,
  VideoCutPlanSchema,
} from '../gemini-decisions'

describe('gemini-decisions shared contracts (DOM-free)', () => {
  it('validates noul, choice, and score questions and enforces 1..1000 question bounds', () => {
    const valid = DecisionEvaluateRequestSchema.parse({
      input: 'Clip transcript excerpt',
      questions: {
        keep: { type: 'noul', instructions: 'Should this segment stay in the rough cut?' },
        role: {
          type: 'choice',
          instructions: 'Select segment role',
          criteria: { hook: 'Opening hook', a_roll: 'Main dialogue' },
        },
        pacing: {
          type: 'score',
          instructions: 'Rate pacing 1 to 5',
          criteria: { '1': 'Slow', '3': 'Balanced', '5': 'Punchy' },
        },
      },
    })
    expect(Object.keys(valid.questions)).toHaveLength(3)

    expect(() => DecisionQuestionsMapSchema.parse({})).toThrow()

    const tooMany: Record<string, { type: 'noul'; instructions: string }> = {}
    for (let i = 0; i <= GEMINI_DECISIONS_MAX_QUESTIONS; i += 1) {
      tooMany[`q_${i}`] = { type: 'noul', instructions: 'Check?' }
    }
    expect(() => DecisionQuestionsMapSchema.parse(tooMany)).toThrow()
  })

  it('rejects choice/score questions with fewer than 2 criteria options', () => {
    expect(() =>
      DecisionQuestionsMapSchema.parse({
        bad_choice: {
          type: 'choice',
          instructions: 'Only one choice',
          criteria: { only_one: 'Invalid' },
        },
      }),
    ).toThrow()
  })

  it('validates lares.video_cut_plan.v1 with 3-zone segments and zero output tokens', () => {
    const req = VideoCutAnalyzeRequestSchema.parse({
      source: { kind: 'local_file', path: '/tmp/sample.mp4' },
      preset_id: 'short_form_retention',
    })
    expect(req.preset_id).toBe('short_form_retention')

    const plan = VideoCutPlanSchema.parse({
      schema: VIDEO_CUT_PLAN_SCHEMA,
      plan_ref: 'vcp_demo_01',
      owner_ref: 'yeisme',
      title: 'Demo Cut Plan',
      source: { kind: 'local_file', path: '/tmp/sample.mp4' },
      preset_id: 'short_form_retention',
      status: 'needs_ruling',
      confidence_threshold: 0.85,
      model: 'gemini-decision-1',
      version: 1,
      summary: {
        total_segments: 1,
        auto_keep_count: 0,
        needs_you_count: 1,
        auto_cut_count: 0,
        zoom_rescored_count: 1,
        source_duration_s: 12,
        kept_duration_s: 4.5,
        reduction_pct: 62.5,
        estimated_input_tokens: 4200,
        estimated_output_tokens: 0,
        estimated_cost_usd: 0.00042,
      },
      segments: [
        {
          segment_id: 'seg_001',
          index: 0,
          source_ref: '/tmp/sample.mp4',
          start_s: 0,
          end_s: 4.5,
          duration_s: 4.5,
          zone: 'needs_you',
          effective_action: 'keep',
          order_index: 0,
          keep_prob: 0.71,
          confidence: 0.78,
          shot_role: 'cold_open_hook',
          reason: 'High hook energy but slight camera shake',
          scores: { hook_power: 4.4, visual_craft: 3.1, pacing_energy: 4.2 },
          flags: { is_hook_candidate: true, conflict_detected: true },
          zoom_rescored: true,
        },
      ],
      execution_receipts: [],
      created_at: '2026-12-08T10:00:00Z',
      updated_at: '2026-12-08T10:00:00Z',
    })
    expect(plan.summary.estimated_output_tokens).toBe(0)
    expect(plan.segments[0]?.zone).toBe('needs_you')
  })
})
