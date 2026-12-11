import {
  ProcurementKitSchema,
  type ProcurementSecurityControl,
} from '../../../packages/contracts/src/commercial-growth.js'
import { memoryWorkspace } from '../auth/workspace-policy.js'
import type { ControlPlane } from '../core.js'
import { fleetEnabled, fleetFor } from '../fleet/service.js'
import { outboundDlp } from '../share/dlp.js'
import { auditJournal } from './journal.js'
import { verifyChain } from './chain.js'

export async function procurementKit(control: ControlPlane, owner: string, workspace = memoryWorkspace(owner)) {
  const entries = await auditJournal(control).read({ owner_ref: owner, workspace_ref: workspace })
  const verified = verifyChain(entries)
  const nodes = fleetEnabled()
    ? fleetFor(control).machines(owner).filter((m) => m.state === 'connected' && m.node_version).length
    : 0
  const controls: ProcurementSecurityControl[] = [
    {
      control_id: 'persistence',
      title: '存储',
      title_en: 'Active persistence',
      status: control.runtime.persistence === 'memory' ? 'advisory' : 'enforced',
      evidence: 'Current runtime: ' + control.runtime.persistence,
    },
    {
      control_id: 'audit',
      title: '审计链',
      title_en: 'Audit chain',
      status: verified.valid ? 'enforced' : 'degraded',
      evidence: entries.length + ' entries, verification ' + (verified.valid ? 'passed' : 'failed'),
    },
    {
      control_id: 'dlp',
      title: '分享脱敏',
      title_en: 'Outbound DLP',
      status: 'enforced',
      evidence: 'Published snapshots pass redaction and a residual-secret scan.',
    },
    {
      control_id: 'ssrf',
      title: '网络访问',
      title_en: 'Pinned research fetches',
      status: 'enforced',
      evidence: 'Research pins DNS addresses for each redirect.',
    },
    {
      control_id: 'node',
      title: '节点传输',
      title_en: 'Node transport',
      status: 'enforced',
      evidence: nodes + ' connected versioned stdio nodes. Sensitive paths blocked by default.',
    },
    {
      control_id: 'lock',
      title: '设备锁',
      title_en: 'Device lock',
      status: 'advisory',
      evidence: control.store.deviceLocked.get(owner) ? 'Locked' : 'Unlocked',
    },
    {
      control_id: 'switch',
      title: '紧急停机',
      title_en: 'Kill switches',
      status: 'advisory',
      evidence: Object.entries(control.store.killSwitches).map(([k, v]) => k + '=' + v).join(', '),
    },
  ]
  const dlp = outboundDlp()
  const markdown = dlp.redact(
    '# Security & Procurement Kit\n\n' +
      controls.map((c) => '- **' + c.title_en + '** (' + c.status + ') ' + c.evidence).join('\n'),
  )
  dlp.assertSafe(markdown)
  return ProcurementKitSchema.parse({
    schema: 'lares.procurement_kit.v1',
    owner_ref: owner,
    generated_at: new Date().toISOString(),
    deployment_mode: control.runtime.persistence === 'postgres' ? 'self_hosted_postgres' : 'local_pglite',
    version: '1',
    audit_chain_valid: verified.valid,
    audit_entries_count: entries.length,
    dlp_enforced: true,
    ssrf_pinned: true,
    zero_port_nodes_count: nodes,
    security_controls: controls,
    redacted_markdown: markdown,
  })
}
