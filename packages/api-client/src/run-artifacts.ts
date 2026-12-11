import { type ArtifactItem, type RunStepItem, type StepSummaryItem } from '@pa/contracts'

export interface ArtifactQuery {
  runRef?: string
  botRef?: string
  teamRef?: string
  threadRef?: string
  todoRef?: string
  tag?: string
  collection?: string
  kind?: string
  cursor?: string
  limit?: number
}

export interface ArtifactPage {
  artifacts: ArtifactItem[]
  nextCursor: string | null
}

export interface RunStepsPage {
  runRef: string
  steps: RunStepItem[]
  stepSummary?: StepSummaryItem
}

export type { SpatialIndexQuery } from '@pa/contracts'
