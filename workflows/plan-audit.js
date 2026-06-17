/**
 * plan-audit — re-audit a plan / design doc against ground truth, section by section.
 *
 * Sibling of fleet-review, but for PLANS rather than code diffs. Fans out one auditor per
 * section/dimension; each reads the plan + the real system and returns a structured verdict
 * (what still holds, what's stale/wrong, what's missing, concrete updates). High-severity
 * "this is stale/wrong" claims are then adversarially cross-checked against ground truth so a
 * confidently-wrong auditor can't rewrite a plan that was actually right.
 *
 * Invoke:
 *   Workflow({ name: "plan-audit", args: {
 *     base: "/abs/path/to/repo",
 *     context: "Plan path, the real system, and what changed since the plan was written.",
 *     dimensions: [{ key: "schema", prompt: "Audit the schema section against real data…" }, …],
 *     model: "opus",
 *   }})
 */

export const meta = {
  name: 'plan-audit',
  description: 'Re-audit a plan/design against ground truth: per-section audit -> cross-check high-severity staleness',
  phases: [
    { title: 'Audit', detail: 'one auditor per section, grounded in the real system' },
    { title: 'Cross-check', detail: 'adversarially verify each high-severity staleness claim' },
  ],
}

const a = (typeof args === 'object' && args) ? args : {}
const BASE = a.base || '.'
const CONTEXT = a.context ||
  'Re-audit the plan against the real system. Cite the plan and the real artifacts you check.'
const DIMENSIONS = (Array.isArray(a.dimensions) && a.dimensions.length) ? a.dimensions : [
  { key: 'assumptions', prompt: 'Audit the plan\'s core assumptions/theses against the real system. Which are still true? Which have been invalidated?' },
  { key: 'architecture', prompt: 'Audit the proposed architecture/abstractions: still the right shape? Over/under-engineered? Validated by reality?' },
  { key: 'scope-gaps', prompt: 'What does the plan miss entirely that it should cover, given the current state of the system?' },
  { key: 'risks-sequencing', prompt: 'Audit the risk register and sequencing/milestones: still accurate? Any retired or newly-emerged risks?' },
]
const MODEL = a.model

const AUDIT_SCHEMA = {
  type: 'object',
  required: ['section', 'overall_status', 'confirmed', 'stale_or_wrong', 'missing', 'recommended_updates'],
  properties: {
    section: { type: 'string' },
    overall_status: { type: 'string', enum: ['sound', 'needs-update', 'significantly-stale', 'partially-done'] },
    confirmed: { type: 'array', items: { type: 'string' } },
    stale_or_wrong: { type: 'array', items: {
      type: 'object', required: ['claim', 'reality', 'severity'],
      properties: { claim: { type: 'string' }, reality: { type: 'string' }, severity: { type: 'string', enum: ['high', 'medium', 'low'] } },
    } },
    missing: { type: 'array', items: { type: 'string' } },
    recommended_updates: { type: 'array', items: { type: 'string' } },
  },
}

const VERIFY_SCHEMA = {
  type: 'object', required: ['holds', 'reasoning', 'adjusted_severity'],
  properties: { holds: { type: 'boolean' }, reasoning: { type: 'string' }, adjusted_severity: { type: 'string', enum: ['high', 'medium', 'low', 'invalid'] } },
}

phase('Audit')
const audits = (await parallel(DIMENSIONS.map(d => () =>
  agent(`${CONTEXT}\n\nYOUR SECTION (${d.key}): ${d.prompt}\nRead the plan AND the real system under ${BASE} before judging. Return a thorough structured audit of THIS section only.`,
    { label: `audit:${d.key}`, phase: 'Audit', schema: AUDIT_SCHEMA, model: MODEL }),
))).filter(Boolean)

const highs = []
audits.forEach(au => (au.stale_or_wrong || []).forEach(s => { if (s.severity === 'high') highs.push({ section: au.section, ...s }) }))

phase('Cross-check')
const verified = (await parallel(highs.map(h => () =>
  agent(`Adversarially verify this claimed plan-staleness against the REAL system under ${BASE}. Is the "reality" correct, or is the plan actually right? Default holds=false if the critique is wrong.\n\nPlan claims: ${h.claim}\nAuditor says reality is: ${h.reality}\nSection: ${h.section}`,
    { label: `verify:${(h.section || 'x').slice(0, 16)}`, phase: 'Cross-check', schema: VERIFY_SCHEMA, model: MODEL })
    .then(v => ({ ...h, verdict: v })),
))).filter(Boolean)

return {
  audits,
  high_severity_confirmed: verified.filter(v => v.verdict && v.verdict.holds).map(v => ({ section: v.section, claim: v.claim, reality: v.reality, why: v.verdict.reasoning })),
  high_severity_rejected: verified.filter(v => v.verdict && !v.verdict.holds).map(v => ({ claim: v.claim, why_rejected: v.verdict.reasoning })),
}
