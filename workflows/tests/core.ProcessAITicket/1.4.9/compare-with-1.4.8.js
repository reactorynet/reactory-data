/* Diffs captureReview + readVerdict + readPublishable between 1.4.8 and 1.4.9 over every
 * recorded fixture in the module suite plus the two ticket payloads.
 *
 * Not an assertion suite: a regression MATRIX for the change. It runs the shipped
 * prepareReview -> stampReview -> captureReview -> readVerdict -> readPublishable chain of
 * the 1.4.8 body and of the 1.4.9 body over the same payload and prints whether the two
 * agree. Anything that changed must be a case this ticket intended to change.
 *
 *   NODE_PATH=<express-server>/node_modules \
 *     node workflows/tests/core.ProcessAITicket/1.4.9/compare-with-1.4.8.js
 *
 * Reads the 1.4.8 baseline from $REACTORY_DATA/workflows/catalog and the module fixtures
 * from $REACTORY_SERVER/src/modules/reactory-reactor/workflow/__tests__/fixtures.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const yaml = require('js-yaml');

const OLD = path.join(process.env.REACTORY_DATA || '/Users/wernerw/Projects/reactory/reactory-data', 'workflows/catalog/core/ProcessAITicket/1.4.8/ProcessAITicket.yaml');
const NEW = path.resolve(__dirname, '..', '..', '..', 'catalog', 'core', 'ProcessAITicket', '1.4.9', 'ProcessAITicket.yaml');

const stepsOf = (file) => {
  const doc = yaml.load(fs.readFileSync(file, 'utf8'));
  const all = [];
  const walk = (steps) => (steps || []).forEach((s) => {
    all.push(s);
    const c = s.config || {};
    ['thenSteps', 'elseSteps', 'steps'].forEach((k) => { if (Array.isArray(c[k])) walk(c[k]); });
  });
  walk(doc.steps);
  return (id) => {
    const hit = all.find((s) => s.id === id);
    if (!hit) throw new Error('no step ' + id + ' in ' + file);
    return hit;
  };
};

const envFor = (step, dir, extra) => {
  const env = {};
  Object.keys(step.config.env || {}).forEach((k) => {
    let v = String(step.config.env[k]).replace(/\$\{steps\.readWorktreePath\.outputs\.stdout\}/g, dir).replace(/\$\{[^}]*\}/g, '');
    env[k] = v;
  });
  return Object.assign({}, env, extra || {});
};

const run = (step, dir, extra) => execFileSync(process.execPath, ['-e', String(step.config.args[1])], {
  cwd: dir,
  env: Object.assign({}, process.env, envFor(step, dir, extra)),
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'],
});

const evaluate = (file, review) => {
  const step = stepsOf(file);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmp-'));
  fs.mkdirSync(path.join(dir, '.ai-agent'), { recursive: true });
  run(step('prepareReview'), dir, { WT: dir, CYCLE: '0', REVIEWER: 'QualityQuinn' });
  fs.writeFileSync(path.join(dir, '.ai-agent', 'review.json'), JSON.stringify(review), 'utf8');
  run(step('stampReview'), dir, { WT: dir, CYCLE: '0', REVIEWER: 'QualityQuinn', ATTEMPT: '1' });
  const captured = JSON.parse(run(step('captureReview'), dir, { WT: dir }));
  const out = {
    verdict: captured.verdict,
    verdictSource: captured.verdictSource,
    findingsResolved: captured.findingsResolved,
    findingsUnresolvedReason: captured.findingsUnresolvedReason,
    schemaProblems: captured.schemaProblems,
    blocking: captured.blockingFindings.length,
    required: captured.requiredChanges.length,
    headline: captured.headline,
    readVerdict: run(step('readVerdict'), dir, { WT: dir }).trim(),
    publishable: run(step('readPublishable'), dir, { WT: dir }).trim(),
  };
  fs.rmSync(dir, { recursive: true, force: true });
  return out;
};

const MODULE_FIXTURES = path.join(process.env.REACTORY_SERVER || '/Users/wernerw/Projects/reactory/reactory-express-server', 'src/modules/reactory-reactor/workflow/__tests__/fixtures');
const TICKET_FIXTURES = path.join(__dirname, 'fixtures');

const cases = [];
fs.readdirSync(MODULE_FIXTURES).filter((f) => f.endsWith('.json')).forEach((f) => {
  cases.push({ name: 'module/' + f, review: JSON.parse(fs.readFileSync(path.join(MODULE_FIXTURES, f), 'utf8')) });
});
fs.readdirSync(TICKET_FIXTURES).filter((f) => f.endsWith('.json')).forEach((f) => {
  cases.push({ name: 'ticket/' + f, review: JSON.parse(fs.readFileSync(path.join(TICKET_FIXTURES, f), 'utf8')) });
});
// Inline controls for the shapes the ticket names.
cases.push({ name: 'inline/plain approved', review: { decision: 'approved', headline: 'ok', blocking_issues: [] } });
cases.push({ name: 'inline/verdict alias approved', review: { verdict: 'approved', headline: 'ok', blocking_issues: [] } });
cases.push({ name: 'inline/outcome accept', review: { outcome: 'accept', headline: 'ok', blocking_issues: [] } });
cases.push({ name: 'inline/outcome reject', review: { outcome: 'reject', headline: 'no', blocking_issues: [{ id: 'B1', title: 'x' }] } });
cases.push({ name: 'inline/decision object reject', review: { decision: { outcome: 'reject', rationale: 'no' }, blocking_issues: [{ id: 'B1', title: 'x' }] } });
cases.push({ name: 'inline/changes_requested', review: { decision: 'changes_requested', headline: 'no', blocking_issues: [{ id: 'B1', title: 'x' }] } });
cases.push({ name: 'inline/review wrapper', review: { review: { decision: 'changes_requested', blocking_issues: [{ id: 'B1', title: 'x' }] } } });

let changed = 0;
cases.forEach((c) => {
  const before = evaluate(OLD, c.review);
  const after = evaluate(NEW, c.review);
  const same = JSON.stringify(before) === JSON.stringify(after);
  if (!same) changed += 1;
  console.log((same ? 'same  ' : 'DIFF  ') + c.name);
  if (!same) {
    console.log('   1.4.8: ' + JSON.stringify(before));
    console.log('   1.4.9: ' + JSON.stringify(after));
  }
});
console.log('\n' + cases.length + ' cases, ' + changed + ' changed');
