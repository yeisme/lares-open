import {
  MAX_FREE_PACK_TRIALS,
  PackTrialReceiptSchema,
  type PackTrialRequest,
  PackTrialStatusSchema,
} from '../../../packages/contracts/src/commercial-growth.js'
import type { ControlPlane } from '../core.js'
import { assertDecisionWrite } from '../decisions/mutation.js'
import { ControlPlaneApiError } from '../errors.js'
import { licenseStatus } from '../commerce/license.js'
import { OFFICIAL_LARES_PACKS } from './service.js'

function official(id: string) {
  const pack = OFFICIAL_LARES_PACKS.find((p) => p.pack_id === id)
  if (!pack) throw new ControlPlaneApiError(404, 'pack_not_found', 'Official pack not found.')
  return pack
}

export function trialStatus(control: ControlPlane, owner: string, id: string) {
  official(id)
  const last = control.store.packTrials.get(JSON.stringify([owner, id]))
  return PackTrialStatusSchema.parse({
    pack_id: id,
    trial_runs_used: last?.trial_runs_used ?? 0,
    unlimited: licenseStatus(control, owner).effective_features.includes('pro_packs_unlimited'),
    last_receipt: last ?? null,
  })
}

// Fixed example artifacts keep trials reproducible and require no provider calls or installation.
const examples: Record<string, [string, string]> = {
  pack_indie_saas_opc: [
    'Release review | unit checks passed | migration review pending | hold release',
    '发布审阅 | 单测通过 | 迁移待复核 | 暂缓发布',
  ],
  pack_ai_research_studio: [
    'Competitor brief | offline search | local indexing documented | pricing unverified',
    '竞品简报 | 离线搜索 | 已记录本地索引能力 | 价格待核',
  ],
  pack_homelab_steward: [
    'Storage review | backup volume 82% used | verify retention before cleanup',
    '存储巡检 | 备份盘占用 82% | 清理前核对保留策略',
  ],
  pack_side_hustle_scout: [
    'Opportunity review | hosted search setup | repeatable installation | validate willingness to pay',
    '机会矩阵 | 托管搜索部署 | 可复用安装流程 | 待验证付费意愿',
  ],
  pack_price_deal_sentinel: [
    'Price alert | sample item | USD 89 vs target 95 | verify shipping',
    '价格提醒 | 示例商品 | 现价 89 美元，目标价 95 美元 | 运费待核',
  ],
  pack_remote_job_radar: [
    'Role shortlist | backend engineer | remote EU | confirm location eligibility',
    '职位清单 | 后端工程师 | 欧洲远程 | 待核对地域资格',
  ],
  pack_quant_data_brief: [
    'Dataset review | daily prices | 29 of 30 dates present | mark missing date',
    '数据简报 | 日频价格 | 覆盖 30 天中的 29 天 | 标记缺失日期',
  ],
}

export function runTrial(control: ControlPlane, owner: string, id: string, input: PackTrialRequest) {
  assertDecisionWrite(control, owner)
  const pack = official(id), status = trialStatus(control, owner, id)
  if (!status.unlimited && status.trial_runs_used >= MAX_FREE_PACK_TRIALS) {
    throw new ControlPlaneApiError(403, 'pack_trial_limit_reached', 'Free trial limit reached for this pack.')
  }
  const english = input.locale === 'en'
  const example = examples[id]?.[english ? 0 : 1] ?? pack.description
  const sample = [
    english ? '### Sample deliverable' : '### 示例交付物',
    example,
    input.sample_input,
    ...pack.routines.map((r) => '## ' + r.title + '\n' + r.prompt),
    ...pack.skills.map((s) => '### ' + s.name + '\n' + s.description),
  ].filter(Boolean).join('\n\n')
  const receipt = PackTrialReceiptSchema.parse({
    schema: 'lares.pack_trial_receipt.v1',
    trial_ref: 'trial_' + crypto.randomUUID(),
    pack_id: id,
    pack_name: pack.name,
    trial_runs_used: status.trial_runs_used + 1,
    unlimited: status.unlimited,
    dry_run: true,
    sample_deliverable_markdown: '# ' + pack.name + '\n\n' + sample,
    estimated_weekly_hours_saved: pack.routines.length * 0.5,
    sample_metrics: [{ label: 'Scheduled routines', value: String(pack.routines.length) }, {
      label: 'Assumed hours per weekly routine',
      value: '0.5',
    }],
    created_at: new Date().toISOString(),
  })
  control.store.packTrials.set(JSON.stringify([owner, id]), receipt)
  control.store.onMutation()
  return receipt
}
