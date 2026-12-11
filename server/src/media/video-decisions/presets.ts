import {
  type DecisionQuestion,
  type DecisionQuestionsMap,
  DecisionQuestionsMapSchema,
  GEMINI_DECISIONS_MAX_QUESTIONS as LIMIT,
  VIDEO_CUT_PRESETS_SCHEMA,
  type VideoDecisionPresetId,
  type VideoDecisionPresetSpec,
  type VideoSegmentCandidate,
} from '../../../../packages/contracts/src/gemini-decisions.js';
import { ControlPlaneApiError } from '../../errors.js';

const noul = (instructions: string): DecisionQuestion => ({ type: 'noul', instructions });
const choice = (instructions: string, options: string[]): DecisionQuestion => ({
  type: 'choice',
  instructions,
  criteria: Object.fromEntries(options.map((v) => [v, v.replaceAll('_', ' ')])),
});
const score = (instructions: string): DecisionQuestion => ({
  type: 'score',
  instructions,
  criteria: { 1: 'Very weak', 2: 'Weak', 3: 'Average', 4: 'Strong', 5: 'Exceptional' },
});
const keep = noul('Would this segment contribute to the final edit?');
const rubrics = {
  talking_head_tight: {
    keep,
    is_dead_air_or_filler: noul('Is this dead air, filler or a repeated take?'),
    is_hook_candidate: noul('Does this make a strong opening line?'),
    is_technical_reject: noul('Is this take technically unusable?'),
    segment_role: choice('Identify the role in an interview.', [
      'hook',
      'core_point',
      'example',
      'transition',
      'retake_discard',
    ]),
    delivery_clarity: score('Rate delivery clarity.'),
    retention_energy: score('Rate audience retention value.'),
  },
  short_form_retention: {
    keep,
    is_first_3s_hook: noul('Can this open the first three seconds?'),
    needs_caption_emphasis: noul('Would emphasized captions clarify the payoff?'),
    is_visual_artifact: noul('Is a visual defect severe enough to reject the shot?'),
    shot_role: choice('Identify the role in a short.', [
      'cold_open_hook',
      'a_roll',
      'b_roll',
      'climax',
      'payoff',
      'filler_cut',
    ]),
    recommended_transition: choice('Choose the transition into this shot.', [
      'none',
      'dissolve',
      'dipToBlack',
      'wipe',
    ]),
    recommended_speed: choice('Choose playback treatment.', ['normal_1x', 'slowmo_0_5x', 'ramp_fast_2x']),
    visual_impact: score('Rate visual hook power.'),
    pacing_momentum: score('Rate pacing momentum.'),
  },
  vlog_highlights: {
    keep,
    is_redundant_take: noul('Does this repeat another take?'),
    is_establishing_shot: noul('Does this establish the location?'),
    is_unsteady_or_blurry: noul('Is this too unsteady or blurred to use?'),
    story_beat: choice('Identify the story beat.', [
      'intro',
      'atmosphere_broll',
      'highlight',
      'dialogue',
      'outro',
      'discard',
    ]),
    composition_craft: score('Rate shot composition.'),
    emotional_resonance: score('Rate emotional resonance.'),
  },
};
const labels = {
  talking_head_tight: [
    'Talking head tight',
    'Tighten spoken delivery',
    'Remove dead air and retakes while preserving complete ideas.',
  ],
  short_form_retention: [
    'Short-form retention',
    'Lead with the hook',
    'Find the strongest opening and keep momentum through the payoff.',
  ],
  vlog_highlights: [
    'Vlog highlights',
    'Find the story beats',
    'Select distinct moments, establishing shots and dialogue.',
  ],
  custom: ['Custom rubric', 'Use your own questions', 'Add questions to the keep decision for each segment.'],
};
export const presets = {
  schema: VIDEO_CUT_PRESETS_SCHEMA,
  presets: Object.entries(labels).map(([key, [name, tagline, description]]): VideoDecisionPresetSpec => {
    const id = key as VideoDecisionPresetId;
    const keys = Object.keys(id === 'custom' ? { keep } : rubrics[id]);
    return {
      id,
      name,
      tagline,
      description,
      default_confidence_threshold: 0.85,
      questions_per_segment: keys.length,
      max_segments_per_batch: Math.floor(LIMIT / keys.length),
      target_shape: id === 'short_form_retention' ? 'vertical' : 'original',
      target_loudness_lufs: id === 'talking_head_tight' ? -16 : -14,
      rubric_keys: keys,
    };
  }),
};

export function rubricFor(id: VideoDecisionPresetId, custom?: DecisionQuestionsMap): DecisionQuestionsMap {
  if (id !== 'custom') return rubrics[id];
  const valid = DecisionQuestionsMapSchema.safeParse(custom && Object.keys(custom).length ? { keep, ...custom } : {});
  if (!valid.success || valid.data.keep.type !== 'noul') {
    throw new ControlPlaneApiError(
      400,
      'invalid_rubric',
      'Supply a nonempty custom rubric with up to 1000 metrics and a probability-based keep decision.',
    );
  }
  return valid.data;
}

export function buildSegmentDecisionQuestions(
  segments: VideoSegmentCandidate[],
  id: VideoDecisionPresetId,
  custom?: DecisionQuestionsMap,
) {
  const metrics = Object.entries(rubricFor(id, custom));
  const batches: DecisionQuestionsMap[] = [];
  const count = Math.floor(LIMIT / metrics.length);
  for (let i = 0; i < segments.length; i += count) {
    const pairs = segments.slice(i, i + count).flatMap((s) =>
      metrics.map(([key, q]) => [
        'seg_' + s.index + '__' + key,
        {
          ...q,
          instructions: '[' + s.start_s + 's–' + s.end_s + 's] ' + q.instructions +
            (s.transcript_excerpt ? '\nTranscript: ' + s.transcript_excerpt : ''),
        },
      ])
    );
    batches.push(DecisionQuestionsMapSchema.parse(Object.fromEntries(pairs)));
  }
  return batches;
}
