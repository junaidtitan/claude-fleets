/**
 * fleet-review — adversarial, multi-dimension code review with independent verification.
 *
 * The pattern: fan out one reviewer per "dimension" (correctness, robustness, security,
 * tests, fit, …); each returns findings; EACH finding is then independently re-checked by
 * a skeptic that defaults to rejecting it. Only findings that survive verification are
 * returned, sorted by severity. This kills the plausible-but-wrong findings a single
 * reviewer emits, and the find→verify stages pipeline (a dimension's findings verify while
 * other dimensions are still reviewing).
 *
 * Invoke (from any project):
 *   Workflow({ name: "fleet-review", args: {
 *     base: "/abs/path/to/repo",                    // default "."
 *     context: "Ground truth the reviewers must respect (invariants, what's intentional).",
 *     target: "run `git diff origin/main` to see the changes",   // what to review
 *     dimensions: [{ key: "correctness", prompt: "…" }, …],       // default set below
 *     model: "sonnet",        // optional per-agent model override
 *   }})
 *
 * Scale the dimensions/context to the task: a few for a quick check, more for an audit.
 */

export const meta = {
  name: 'fleet-review',
  description: 'Adversarial multi-dimension review: per-dimension find -> independent verify -> confirmed findings',
  phases: [
    { title: 'Review', detail: 'one reviewer per dimension' },
    { title: 'Verify', detail: 'adversarially verify each finding' },
  ],
}

const a = (typeof args === 'object' && args) ? args : {}
const BASE = a.base || '.'
const CONTEXT = a.context ||
  'Review the changes under review for correctness and quality. State any invariants you rely on.'
const TARGET = a.target || `run \`cd ${BASE} && git diff\` to see the changes under review`
const MODEL = a.model // optional; omit to inherit the session model

const DEFAULT_DIMENSIONS = [
  { key: 'correctness', prompt: 'Real correctness bugs only: logic errors, edge cases, off-by-one, None/empty/zero handling, error paths, races, resource leaks. Not style.' },
  { key: 'robustness', prompt: 'Defensiveness against malformed/unexpected input: can any path crash where it should degrade? Exception isolation, partial failures, unbounded growth.' },
  { key: 'security-privacy', prompt: 'Injection, path traversal, secret/PII leakage, unsafe deserialization, missing escaping/sanitization, auth/permission gaps, SSRF.' },
  { key: 'tests', prompt: 'Are the changes actually covered? Tautological or over-fitted tests, masked bugs, missing edge cases the diff introduces, brittle assertions.' },
  { key: 'fit', prompt: 'Project-fit: matches conventions, no dead code / unused imports, no new deps that violate constraints, import cycles, naming, docstrings.' },
]
const DIMENSIONS = (Array.isArray(a.dimensions) && a.dimensions.length) ? a.dimensions : DEFAULT_DIMENSIONS

const FINDINGS_SCHEMA = {
  type: 'object', required: ['findings'],
  properties: { findings: { type: 'array', items: {
    type: 'object',
    required: ['title', 'severity', 'location', 'category', 'description', 'suggested_fix'],
    properties: {
      title: { type: 'string' },
      severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low', 'nit'] },
      location: { type: 'string', description: 'file:line or symbol' },
      category: { type: 'string' },
      description: { type: 'string' },
      suggested_fix: { type: 'string' },
    },
  } } },
}

const VERDICT_SCHEMA = {
  type: 'object', required: ['is_real', 'adjusted_severity', 'reasoning'],
  properties: {
    is_real: { type: 'boolean' },
    adjusted_severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low', 'nit', 'invalid'] },
    reasoning: { type: 'string' },
  },
}

const results = await pipeline(
  DIMENSIONS,
  d => agent(
    `${CONTEXT}\n\nWhat to review: ${TARGET}\nYour lens (${d.key}): ${d.prompt}\n` +
    `Read the actual code under ${BASE} before judging. Return only real, actionable findings for THIS lens. An empty list is acceptable if clean.`,
    { label: `review:${d.key}`, phase: 'Review', schema: FINDINGS_SCHEMA, model: MODEL },
  ),
  (review, d) => parallel((review.findings || []).map(f => () =>
    agent(
      `Adversarially verify this code-review finding. Read the actual code under ${BASE} and decide if it is REAL and correctly described. ` +
      `Default is_real=false if the finding is wrong, already handled, or speculative.\n\nFinding: ${JSON.stringify(f)}`,
      { label: `verify:${d.key}`, phase: 'Verify', schema: VERDICT_SCHEMA, model: MODEL },
    ).then(v => ({ ...f, dimension: d.key, verdict: v })),
  )),
)

const all = results.flat().filter(Boolean)
const confirmed = all.filter(f => f.verdict && f.verdict.is_real && f.verdict.adjusted_severity !== 'invalid')
const order = { critical: 0, high: 1, medium: 2, low: 3, nit: 4 }
confirmed.sort((x, y) => (order[x.verdict.adjusted_severity] ?? 9) - (order[y.verdict.adjusted_severity] ?? 9))

return {
  total_raised: all.length,
  confirmed_count: confirmed.length,
  confirmed: confirmed.map(f => ({
    severity: f.verdict.adjusted_severity,
    dimension: f.dimension,
    title: f.title,
    location: f.location,
    description: f.description,
    suggested_fix: f.suggested_fix,
    verify_reasoning: f.verdict.reasoning,
  })),
}
