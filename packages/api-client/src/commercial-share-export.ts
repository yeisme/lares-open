import type { DlpAuditReport, DlpCategory, RoiSavingsLedger } from '@pa/contracts'

const rules: [DlpCategory, RegExp][] = [
  ['secret', /\b(?:authorization\s*:\s*)?bearer[ \t]+[^\s,;]+|\b(?:set-)?cookie\s*:[^\r\n]+/gi],
  ['secret', /(?:sk-|ghp_|AIza|xox[baprs]-)[A-Za-z0-9_./+=-]+/g],
  ['secret', /\blares_lic_v1\.[\w-]+\.[\w-]+/g],
  ['email', /[\w.!#$%&'*+/=?^_{|}~-]+@[\w.-]+\.[a-z]{2,}/gi],
  ['private_ip', /\b(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})\b/g],
  ['host_path', /(?:\/(?:Users|home)\/|\b[A-Z]:[\\/])[^\r\n<>"|]*/gi],
  ['phone', /(?<![\w-])(?:\+?\d[\s().-]*){7,14}\d(?![\w-])/g],
]
const pemBlockPattern = ['-----', 'BEGIN [^-]*(?:PRIVATE ', 'KEY|SECRET)[^-]*-----'].join('')
const residual = new RegExp(
  pemBlockPattern +
    '|(?:sk-|ghp_|AIza|xoxb-)[A-Za-z0-9_-]+|(?:api[_-]?key|access[_-]?token|client[_-]?secret|password)\\s*[:=]\\s*["\']?[^\\s"\'<&]{3,}',
  'i',
)

export function outboundDlp(customTerms: readonly string[] = []) {
  const report: DlpAuditReport = {
    schema: 'lares.dlp_audit.v1',
    passed: true,
    redaction_count: 0,
    categories: { secret: 0, email: 0, phone: 0, private_ip: 0, host_path: 0, custom_term: 0 },
  }
  const token = (category: DlpCategory) => {
    report.categories[category]++
    report.redaction_count++
    return '[redacted]'
  }
  function scan(text: string) {
    const credentialRemaining = rules.some(([kind, pattern]) =>
      kind === 'secret' && new RegExp(pattern.source, pattern.flags.replace('g', '')).test(text)
    )
    if (credentialRemaining || residual.test(text)) {
      report.passed = false
      report.blocked_reason = 'high_risk_secret_remaining'
    }
  }
  function redact(text: string) {
    for (const [category, pattern] of rules) text = text.replace(pattern, () => token(category))
    for (const term of customTerms.filter(Boolean)) {
      const pieces = text.split(term)
      if (pieces.length > 1) text = pieces.reduce((s, p) => s + token('custom_term') + p)
    }
    scan(text)
    return text
  }
  return { report, redact, scan }
}

export type ShareContent =
  | {
    kind: 'opportunity_matrix'
    dimensions: { label: string; weight: number }[]
    candidates: { title: string; detail: string; scores: number[]; links: string[] }[]
  }
  | { kind: 'swarm_replay'; steps: { title: string; detail: string; at: string }[] }
  | {
    kind: 'roi_weekly_poster'
    ledger: Pick<
      RoiSavingsLedger,
      'total_saved_usd' | 'estimated_hours_saved' | 'actual_llm_spend_usd' | 'zero_llm_skipped_checks'
    >
  }

const escape = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll(
    "'",
    '&#39;',
  )
export const shareCsp =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

function matrix(content: Extract<ShareContent, { kind: 'opportunity_matrix' }>) {
  const sliders = content.dimensions.map((dim, i) =>
    '<label>' + escape(dim.label) + ' <input type="range" min="0" max="100" value="' + dim.weight +
    '" data-weight="' + i + '"></label>'
  ).join('')
  const cards = content.candidates.map((c) =>
    '<li data-scores="' + c.scores.join(',') + '"><strong>' + escape(c.title) + '</strong> <output></output><p>' +
    escape(c.detail) + '</p>' +
    c.links.map((u) =>
      '<a href="' + escape(u) + '" rel="noreferrer noopener" target="_blank">' + escape(u) + '</a>'
    ).join(' ') + '</li>'
  ).join('')
  const points = content.candidates.map((c) =>
    '<circle cx="' + (20 + 36 * (c.scores[0] ?? 0)) + '" cy="' + (205 - 35 * (c.scores[2] ?? 0)) +
    '" r="' + (3 + (c.scores[3] ?? 0)) + '"><title>' + escape(c.title) + '</title></circle>'
  ).join('')
  return sliders +
    '<svg role="img" aria-label="Startup cost advantage versus monetization" viewBox="0 0 230 230"><path d="M20 5V205H220 M110 5V205 M20 117H220" fill="none" stroke="gray"/>' +
    points +
    '</svg><ol id="rank">' + cards + '</ol><script>' + rankScript + '</script>'
}
const rankScript = `
const sliders = Array.from(document.querySelectorAll('[data-weight]'));
const list = document.getElementById('rank');
const cards = Array.from(list.children);
function rank() {
  const weights = sliders.map(s => Number(s.value));
  const total = weights.reduce((a,b) => a+b, 0);
  const ranked = cards.map(card => {
    const score = card.dataset.scores.split(',').reduce((sum,n,i) => sum+Number(n)*weights[i], 0)/(total || 1);
    card.querySelector('output').textContent = score.toFixed(2);
    return { card, score };
  }).sort((a,b) => b.score-a.score);
  ranked.forEach(({card},i) => { card.hidden = i >= 3; list.appendChild(card); });
}
sliders.forEach(s => s.addEventListener('input',rank)); rank();`

function replay(content: Extract<ShareContent, { kind: 'swarm_replay' }>) {
  if (!content.steps.length) return '<p>No recorded steps.</p>'
  const cards = content.steps.map((s) =>
    '<article><h2>' + escape(s.title) + '</h2><time>' + escape(s.at) + '</time><p>' + escape(s.detail) +
    '</p></article>'
  ).join('')
  return '<button id="play">Play</button><label>Step <input id="step" type="range" min="0" value="0" max="' +
    (content.steps.length - 1) + '"></label>' + cards +
    `<script>const step=document.getElementById('step'), play=document.getElementById('play'), cards=Array.from(document.querySelectorAll('article'));
let timer; function show(){cards.forEach((c,i)=>c.hidden=i!==Number(step.value));} function stop(){clearInterval(timer);timer=undefined;play.textContent='Play';}
step.oninput=()=>{stop();show();};play.onclick=()=>{if(timer){stop();return;}if(step.value===step.max) step.value=0;show();play.textContent='Pause';
timer=setInterval(()=>{if(step.value===step.max){stop();return;}step.stepUp();show();},1300);};show();</script>`
}
export function renderShare(content: ShareContent, title: string, link: string, brand: string, powered: boolean) {
  let section: string
  if (content.kind === 'opportunity_matrix') section = matrix(content)
  else if (content.kind === 'swarm_replay') section = replay(content)
  else {
    const d = content.ledger
    section =
      '<svg role="img" aria-label="Weekly ROI report" viewBox="0 0 640 360"><rect width="640" height="360" fill="midnightblue"/><g fill="white" font-size="24">' +
      [
        title,
        'Estimated value saved: $' + d.total_saved_usd.toFixed(2),
        'Estimated hours saved: ' + d.estimated_hours_saved,
        'Confirmed USD spend: $' + d.actual_llm_spend_usd.toFixed(2),
        'Zero-LLM checks: ' + d.zero_llm_skipped_checks,
      ]
        .map((s, i) => '<text x="32" y="' + (50 + i * 54) + '">' + escape(s) + '</text>').join('') +
      '</g></svg>'
  }
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="' +
    shareCsp +
    '"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + escape(title) +
    '</title><style>body{font:1rem/1.55 system-ui;max-width:52rem;margin:auto;padding:2rem}label,li,footer{display:block;margin:1rem 0}li[hidden]{display:none}svg{max-width:100%;max-height:22rem;display:block}circle{fill:teal}a{overflow-wrap:anywhere}</style></head><body><main><h1>' +
    escape(title) + '</h1>' + section + '</main><footer><a href="' + escape(link) +
    '">Preview this pack in Lares</a><p>' + escape(brand) +
    (powered ? ' · Powered by Lares' : '') + '</p></footer></body></html>'
}
