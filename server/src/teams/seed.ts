import type { AgentTeamDependency, AgentTeamHandoff } from '../core.js';

type SeededTeamProjection = {
  members: Record<string, { capabilities: string[]; max_concurrent_runs: number }>;
  dependencies?: AgentTeamDependency[];
  handoffs?: AgentTeamHandoff[];
};

/**
 * Seed-only metadata for the workbench fixtures. Runtime-created teams remain
 * sparse until their source provides these optional projections.
 */
export const SEEDED_TEAM_PROJECTIONS: Record<string, SeededTeamProjection> = {
  team_daily_steward: {
    members: {
      bot_hermes_steward: { capabilities: ['scheduling', 'triage'], max_concurrent_runs: 1 },
      bot_pinax_archivist: { capabilities: ['writing', 'archiving'], max_concurrent_runs: 1 },
      pane_pa_lead_01: { capabilities: ['review'], max_concurrent_runs: 1 },
    },
    dependencies: [],
    handoffs: [
      {
        handoff_ref: 'handoff_daily_review_01',
        from_member_ref: 'bot_hermes_steward',
        to_member_ref: 'pane_pa_lead_01',
        handed_at: '2026-11-08T01:30:00Z',
        status: 'completed',
      },
    ],
  },
  team_research_cell: {
    members: {
      bot_research_lead: { capabilities: ['research', 'synthesis'], max_concurrent_runs: 2 },
      pane_pa_research_02: { capabilities: ['research'], max_concurrent_runs: 1 },
      pane_pa_research_03: { capabilities: ['source_review'], max_concurrent_runs: 1 },
    },
    dependencies: [
      { waiting_member_ref: 'bot_research_lead', blocking_member_ref: 'pane_pa_research_02' },
      { waiting_member_ref: 'bot_research_lead', blocking_member_ref: 'pane_pa_research_03' },
    ],
    handoffs: [
      {
        handoff_ref: 'handoff_research_synthesis_01',
        from_member_ref: 'pane_pa_research_02',
        to_member_ref: 'bot_research_lead',
        handed_at: '2026-11-08T02:05:00Z',
        status: 'accepted',
      },
    ],
  },
};
