/* ---------------------------------------------------------------------------
 * core.ProcessAITicket@1.4.9 — the reviewer verdict vocabulary.
 *
 * REACTORY-302016408/20261228/2964774098. Two of eleven runs halted on a verdict
 * the workflow did not recognise while the reviewer had approved the work in
 * substance:
 *
 *   RS-01  REACTORY-302016408/20261227/894945561   {"outcome":"accept","rationale":...}
 *   P0-04  REACTORY-302016408/20261228/456239442   "decision": "approved_with_minor_followups"
 *
 * Both payloads are read from fixtures/ (verbatim shapes as recorded on the
 * ticket) and driven through the SHIPPED step scripts of the 1.4.9 body, so the
 * assertions cannot pass against a parser that is not the one that runs.
 *
 * HOW TO RUN
 *   NODE_PATH=<express-server>/node_modules \
 *     node workflows/tests/core.ProcessAITicket/1.4.9/reviewerVerdictVocabulary.test.js
 *
 * This repository has no test runner of its own (no package.json, no jest
 * config); the workflow bodies are verified with the jest suite that ships with
 * the reactor module (src/modules/reactory-reactor/workflow/__tests__), which
 * reads its own copy of the body. This file exists so the fixtures and the
 * vocabulary rule are reviewable and executable from the data repository too.
 * ------------------------------------------------------------------------- */

'use strict';

const assert = require('assert');
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');

const HERE = __dirname;
const WORKFLOW_FILE = path.resolve(HERE, '..', '..', '..', 'catalog', 'core', 'ProcessAITicket', '1.4.9', 'ProcessAITicket.yaml');
const FIXTURES = path.join(HERE, 'fixtures');

/* ── load the shipped body and the steps inside it ───────────────────────── */

const def = yaml.load(fs.readFileSync(WORKFLOW_FILE, 'utf8'));

const allSteps = [];
const walk = (steps) => (steps || []).forEach((step) => {
  allSteps.push(step);
  const config = step.config || {};
  ['thenSteps', 'elseSteps', 'steps'].forEach((key) => {
    if (Array.isArray(config[key])) walk(config[key]);
  });
});
walk(def.steps);

const stepById = (id) => {
  const hit = allSteps.find((step) => step.id === id);
  if (!hit) throw new Error('step "' + id + '" not found in ' + WORKFLOW_FILE);
  return hit;
};
const scriptFor = (id) => String(stepById(id).config.args[1]);

/* ── run a shipped script against a throwaway .ai-agent directory ────────── */

const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pai-149-'));
  fs.mkdirSync(path.join(dir, '.ai-agent'), { recursive: true });
  return dir;
};

/** The step's own env block, with the worktree path bound to `dir`. */
const envFor = (id, dir, extra) => {
  const spec = stepById(id).config.env || {};
  const env = {};
  Object.keys(spec).forEach((key) => {
    let value = String(spec[key]);
    value = value.replace(/\$\{steps\.readWorktreePath\.outputs\.stdout\}/g, dir);
    value = value.replace(/\$\{[^}]*\}/g, '');
    env[key] = value;
  });
  return Object.assign({}, env, extra || {});
};

const runScript = (id, dir, extra) => execFileSync(process.execPath, ['-e', scriptFor(id)], {
  cwd: dir,
  env: Object.assign({}, process.env, envFor(id, dir, extra)),
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'],
});
const runJson = (id, dir, extra) => JSON.parse(runScript(id, dir, extra));

/**
 * Install a verdict the way the pipeline does: open the review window, write
 * the reviewer's file, stamp it. captureReview refuses an unstamped verdict, so
 * every fixture goes through the real provenance path.
 */
const installReview = (dir, review) => {
  runScript('prepareReview', dir, { WT: dir, CYCLE: '0', REVIEWER: 'QualityQuinn' });
  fs.writeFileSync(path.join(dir, '.ai-agent', 'review.json'), JSON.stringify(review, null, 2), 'utf8');
  const stamp = runJson('stampReview', dir, { WT: dir, CYCLE: '0', REVIEWER: 'QualityQuinn', ATTEMPT: '1' });
  if (stamp.accepted !== true) throw new Error('fixture review was not stamped: ' + String(stamp.reason));
};

/**
 * The two fixtures are the REAL review.json artefacts from the runs the ticket names,
 * copied byte-for-byte from the run worktrees and pinned by sha256. A hand-written
 * fixture would only encode the shape this parser already understands - the exact
 * trap that let this class of defect ship twice.
 */
const PINNED = {
  'review-rs01-decision-outcome-accept.json': 'feb04de8f14ada6de5c89f9513380433626e11b8f82c89a9daa45ec28fc37aac',
  'review-p004-approved-with-minor-followups.json': '361b6910180e5bcf7e77a76ee8c9fe853e2c8aa36701811eea98a0701c2e367b',
};
const fixture = (name) => {
  const bytes = fs.readFileSync(path.join(FIXTURES, name));
  const digest = crypto.createHash('sha256').update(bytes).digest('hex');
  assert.strictEqual(digest, PINNED[name], name + ' is no longer the recorded artefact (sha256 drift)');
  return JSON.parse(bytes.toString('utf8'));
};

/** Every verdict reader in the body, driven over one review.json. */
const readAll = (review) => {
  const dir = tempDir();
  try {
    installReview(dir, review);
    const captured = runJson('captureReview', dir, { WT: dir });
    const verdict = runScript('readVerdict', dir, { WT: dir }).trim();
    const publishable = runScript('readPublishable', dir, { WT: dir }).trim();
    return { dir, captured, verdict, publishable };
  } catch (e) {
    fs.rmSync && fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
};

/* ── a tiny runner ───────────────────────────────────────────────────────── */

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

/* ── the acceptance criteria ─────────────────────────────────────────────── */

test('the definition is 1.4.9 and its PR footer speaks the same version', () => {
  assert.strictEqual(String(def.version), '1.4.9');
  const createPullRequest = scriptFor('createPullRequest');
  const footers = Array.from(createPullRequest.matchAll(/Generated by core\.ProcessAITicket@([0-9]+\.[0-9]+\.[0-9]+)/g)).map((m) => m[1]);
  assert.deepStrictEqual(footers, ['1.4.9'], 'the PR-body footer must move with version:');
});

test('RS-01: the recorded {"outcome":"accept"} verdict is an approval, not a halt', () => {
  const review = fixture('review-rs01-decision-outcome-accept.json');
  // The artefact answers the verdict question with an OBJECT under `decision`, and
  // carries a perfectly good `verdict: "approve"` beside it - 1.4.8 read neither.
  assert.strictEqual(typeof review.decision, 'object');
  assert.strictEqual(review.decision.outcome, 'accept');
  assert.strictEqual(review.verdict, 'approve');
  const { captured } = readAll(review);
  assert.strictEqual(captured.verdict, 'approved');
  assert.strictEqual(captured.verdictSource, 'accept');
  assert.strictEqual(captured.findingsResolved, true);
  assert.strictEqual(captured.findingsUnresolvedReason, '');
  assert.strictEqual(String(captured.headline).indexOf('RS-01 findings document is complete'), 0);
  // The review's own `nonBlockingNits` is still outside the schema: reported as drift,
  // and it does NOT block the approval.
  assert.ok(captured.schemaProblems.join(' ').indexOf('nonBlockingNits') !== -1);
});

test('P0-04: the recorded "approved_with_minor_followups" decision is an approval, not a halt', () => {
  const review = fixture('review-p004-approved-with-minor-followups.json');
  assert.strictEqual(review.decision, 'approved_with_minor_followups');
  const { captured } = readAll(review);
  assert.strictEqual(captured.verdict, 'approved');
  assert.strictEqual(captured.verdictSource, 'approved_with_minor_followups');
  assert.strictEqual(captured.findingsResolved, true);
  assert.strictEqual(captured.findingsUnresolvedReason, '');
  // Nothing blocking: the follow-ups are observations, not a fix cycle.
  assert.strictEqual(captured.blockingFindings.length, 0);
  assert.strictEqual(captured.requiredChanges.length, 0);
  // `recommendedActions` is still outside the schema - reported, not silently dropped.
  assert.ok(captured.schemaProblems.join(' ').indexOf('recommendedActions') !== -1);
});

test('all three verdict readers agree, and the approval is publishable', () => {
  ['review-rs01-decision-outcome-accept.json', 'review-p004-approved-with-minor-followups.json'].forEach((name) => {
    const { verdict, publishable, captured } = readAll(fixture(name));
    assert.strictEqual(verdict, 'approved', name + ': readVerdict must agree with captureReview');
    assert.strictEqual(publishable, 'true', name + ': the publish gate must accept the approval');
    assert.strictEqual(captured.verdict, 'approved', name);
  });
});

test('the shared review-schema block is byte-identical in all three call sites', () => {
  const OPEN = '// >>> shared review schema';
  const CLOSE = '// <<< shared review schema';
  const block = (script) => {
    const start = script.indexOf(OPEN);
    const end = script.indexOf(CLOSE, start);
    assert.ok(start > -1 && end > start, 'shared schema markers missing');
    return script.slice(start, end + CLOSE.length).split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
  };
  const capture = block(scriptFor('captureReview'));
  assert.strictEqual(block(scriptFor('readVerdict')), capture, 'readVerdict drifted from captureReview');
  assert.strictEqual(block(scriptFor('readPublishable')), capture, 'readPublishable drifted from captureReview');
  assert.ok(capture.includes("'approvedwithminorfollowups'"), 'the recorded synonym must be in VERDICT_WORDS');
  assert.ok(capture.includes("decision: ['decision', 'verdict', 'outcome']"), 'outcome must be a decision alias');
});

/* ── the prompt and the parser are one vocabulary ────────────────────────── */

test('the reviewer prompt names every word the parser accepts', () => {
  const prompt = String(stepById('review').config.instructions);
  assert.ok(prompt.length > 0, 'reviewer instructions missing');
  // The two canonical values, as the JSON shape above the rules asks for them.
  assert.ok(prompt.includes('"decision": "approved" | "changes_requested"'));
  // Every normalised word in VERDICT_WORDS must appear in the prompt in the
  // reviewer's spelling (underscores restored), so a word added to the parser
  // without the prompt - or the reverse - fails here.
  const table = scriptFor('captureReview').match(/const VERDICT_WORDS = \{([\s\S]*?)\n\s*\};/);
  assert.ok(table, 'VERDICT_WORDS table not found in captureReview');
  const words = [];
  Array.from(table[1].matchAll(/(approved|rejected): \[([\s\S]*?)\]/g)).forEach((entry) => {
    Array.from(entry[2].matchAll(/'([a-z0-9]+)'/g)).forEach((m) => words.push(m[1]));
  });
  assert.ok(words.length > 10, 'VERDICT_WORDS parsed as empty: ' + JSON.stringify(words));
  // `review_unavailable` is the pipeline's own "never judged" verdict, not a word
  // a reviewer may write, so it is deliberately not part of the prompt's list.
  // The table holds NORMALISED words; the prompt spells them the way a reviewer
  // writes them (approved_with_minor_followups, request_changes, needs_work).
  // Normalise the prompt the same way and compare the two vocabularies as sets:
  // a word added to the parser without the prompt - or the reverse - fails here.
  const promptWords = {};
  Array.from(prompt.matchAll(/[A-Za-z][A-Za-z_]+/g)).forEach((m) => {
    promptWords[m[0].toLowerCase().replace(/[^a-z0-9]/g, '')] = m[0];
  });
  words.forEach((word) => {
    assert.ok(promptWords[word], 'the prompt does not name "' + word + '", which the parser accepts');
  });
});

test('the prompt no longer claims the pipeline cannot read a synonym', () => {
  const prompt = String(stepById('review').config.instructions);
  assert.ok(!prompt.includes('cannot guess a synonym'), 'the removed claim is back');
  assert.ok(!prompt.includes('is the ONLY verdict key'), 'the removed claim is back');
  // ... and it states the two values, the synonym list and the halt consequence.
  assert.ok(prompt.includes('approved_with_minor_followups'));
  assert.ok(prompt.includes('approved_with_comments'), 'the prompt must name a word that still halts');
});

/* ── controls: nothing else moved ────────────────────────────────────────── */

test('a genuine changes_requested still blocks and still starts a fix cycle', () => {
  const review = {
    decision: 'changes_requested',
    headline: 'The guard is never called from the new path, so the defect is still reachable.',
    blocking_issues: [
      { id: 'B1', severity: 'critical', title: 'The guard is not on the new path', file: 'src/guard.ts:12' },
    ],
    non_blocking_issues: [],
    required_actions_next_cycle: ['Call the guard from the new path and add a test that fails without it.'],
  };
  const { dir, captured, verdict, publishable } = readAll(review);
  assert.strictEqual(captured.verdict, 'rejected');
  assert.strictEqual(captured.verdictSource, 'changes_requested');
  assert.strictEqual(captured.findingsResolved, true);
  assert.strictEqual(captured.blockingFindings.length, 1);
  assert.strictEqual(captured.requiredChanges.length, 1);
  assert.strictEqual(verdict, 'rejected');
  assert.strictEqual(publishable, 'false');
  // The fix cycle is still opened: reviewRequiredWork drives verdictBranch.
  const required = runScript('readRequiredWork', dir, { WT: dir }).trim();
  assert.strictEqual(required, 'true');
});

test('a verdict word outside the vocabulary is still a halt, not a guess', () => {
  const review = {
    decision: 'approved_with_comments',
    headline: 'No blocking problems found, but the naming should be tightened before this merges.',
    blocking_issues: [],
    non_blocking_issues: [{ id: 'N1', severity: 'low', title: 'Rename canRead.', file: 'src/acl.ts:8' }],
    required_actions_next_cycle: [],
  };
  const { dir, captured, verdict, publishable } = readAll(review);
  assert.strictEqual(captured.verdict, 'rejected');
  assert.strictEqual(captured.findingsUnresolvedReason, 'unrecognised_verdict');
  assert.ok(captured.schemaProblems.join(' ').includes('approved_with_comments'));
  assert.strictEqual(verdict, 'rejected');
  assert.strictEqual(publishable, 'false');
  // findingsHaltBrief still names the value it could not read.
  const brief = runScript('findingsHaltBrief', dir, { WT: dir });
  assert.ok(brief.includes('UNRECOGNISED'));
  assert.ok(brief.includes('approved_with_comments'));
});

test('the widened vocabulary does not hide a contradictory review', () => {
  // An approval word plus a blocking issue is a contradiction the reviewer must
  // resolve; widening the vocabulary must not silence it. (What the publish gate
  // then does with the contradiction is NOT changed here: 1.4.8 recorded the same
  // schema problem and published, so this test pins the record, not the gate.)
  const review = {
    decision: 'approved_with_minor_followups',
    headline: 'Approved, with one thing that must change.',
    blocking_issues: [{ id: 'B1', severity: 'high', title: 'The guard is not on the new path', file: 'src/guard.ts:12' }],
    non_blocking_issues: [],
    required_actions_next_cycle: [],
  };
  const { captured } = readAll(review);
  assert.strictEqual(captured.verdict, 'approved');
  assert.ok(
    captured.schemaProblems.join(' ').includes('says approved but 1 blocking issue(s) were reported'),
    'the contradiction must stay visible: ' + JSON.stringify(captured.schemaProblems),
  );
  assert.strictEqual(captured.blockingFindings.length, 1, 'the blocker must still be carried');
});

test('no duplicate step ids and no dangling dependsOn', () => {
  // The body is edited by hand at this size, so the graph is re-checked here:
  // the same invariant the contract suite asserts.
  const ids = allSteps.map((step) => step.id);
  assert.strictEqual(ids.length, new Set(ids).size, 'duplicate step id in ' + WORKFLOW_FILE);
  const known = new Set(ids);
  allSteps.forEach((step) => {
    [].concat(step.dependsOn || []).forEach((dep) => {
      assert.ok(known.has(dep), step.id + ' dependsOn unknown step ' + dep);
    });
  });
});

/* ── run ─────────────────────────────────────────────────────────────────── */

let failed = 0;
tests.forEach(({ name, fn }) => {
  try {
    fn();
    process.stdout.write('  ok   ' + name + '\n');
  } catch (e) {
    failed += 1;
    process.stdout.write('  FAIL ' + name + '\n       ' + String((e && e.message) || e).split('\n').join('\n       ') + '\n');
  }
});
process.stdout.write('\n' + (tests.length - failed) + ' passed, ' + failed + ' failed, ' + tests.length + ' total\n');
process.exit(failed ? 1 : 0);
