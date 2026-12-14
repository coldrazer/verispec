// End-to-end: Confluence pages → IR → typed model → model-check verdict.

import { compileDocuments } from './cnl.js';
import { buildModel, contractHash } from './ir.js';
import { modelCheck } from './checker.js';

export function analyzeDocuments(docs, options = {}) {
  const { ir, stats } = compileDocuments(docs);
  return analyzeIR(ir, { ...options, stats });
}

export function analyzeIR(ir, options = {}) {
  const { model, errors } = buildModel(ir);
  const check = modelCheck(model, options);
  const typeFindings = errors.map((e, i) => ({
    id: `T${i + 1}`, kind: 'type-error', severity: 'error',
    title: 'Spec does not type-check', message: e.message, cites: [e.cite].filter(Boolean),
  }));
  const findings = [...typeFindings, ...(options.extraFindings || []), ...check.findings];
  const inv = check.invariants;
  const summary = {
    invariants: inv.length,
    proven: inv.filter((i) => i.status === 'proven').length,
    violated: inv.filter((i) => i.status === 'violated').length,
    bounded: inv.filter((i) => i.status === 'bounded').length,
    errors: findings.filter((f) => f.severity === 'error').length,
    warnings: findings.filter((f) => f.severity === 'warning').length,
    unparsed: (ir.unparsed || []).length,
  };
  summary.verdict = typeFindings.length ? 'invalid'
    : summary.errors ? 'violations'
      : !check.complete ? 'incomplete'
        : 'verified';
  return {
    ir,
    contractHash: contractHash(ir),
    stats: options.stats || null,
    check: { ...check, findings },
    summary,
    checkedAt: new Date().toISOString(),
  };
}
