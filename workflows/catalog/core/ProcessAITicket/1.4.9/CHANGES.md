# core.ProcessAITicket 1.4.9 — reviewer verdict vocabulary

Ticket: **REACTORY-302016408/20261228/2964774098**
*[Platform] ProcessAITicket blocks approved work when the reviewer writes a verdict outside
the schema vocabulary*

## What was wrong

2 of 11 runs on 2026-12-27/28 halted in `findingsHaltTask` ("Reviewer rejected without
readable findings") on a review that had **approved** the work. The two `review.json`
artefacts are still on disk (`…/reactory-worktrees/ai-reactory-302016408-20261227-894945561/.ai-agent/review.json`
and `…-20261228-456239442/.ai-agent/review.json`); they are copied **byte-for-byte** into
`workflows/tests/core.ProcessAITicket/1.4.9/fixtures/` and pinned by sha256.

| run | what the reviewer actually wrote | 1.4.8 resolved |
|---|---|---|
| RS-01 `…/20261227/894945561` | `"verdict": "approve"` **and** `"decision": {"outcome":"accept","rationale":"…","followUp":[…]}` | `unrecognised_verdict` — `decision` was an **object**, so the only thing read was the JSON blob (the `approve` beside it was never consulted) |
| P0-04 `…/20261228/456239442` | `"verdict": "approve"` **and** `"decision": "approved_with_minor_followups"` | `unrecognised_verdict` — the word is not in the table; the plain `approve` beside it was never consulted |

Both then went `verdict: rejected` → `findingsHaltGate` → `findingsHaltTask`, which is the
halt the ticket reports. Both were reproduced against the untouched 1.4.8 body.

## What changed

1. **`outcome` is a verdict key.** `REVIEW_SCHEMA.decision` is
   `['decision', 'verdict', 'outcome']`.
2. **`approved_with_minor_followups` is an approval.** `VERDICT_WORDS.approved` gains
   `approvedwithminorfollowups` (the table holds *normalised* words, compared after
   lower-casing and punctuation stripping). The follow-ups stay non-blocking: no fix
   cycle, publishable.
3. **`resolveVerdict` reads every answer to the verdict question.** Every non-empty
   value under a decision key name is a *candidate*, in precedence order — the canonical
   `decision` first, then its aliases, wrapper before root — and the **first candidate that
   resolves to a known class wins**. An object candidate is unwrapped the same way (its
   own `decision`/`verdict`/`outcome`). Precedence is not weakened: a recognised
   `decision` (`changes_requested` beats `verdict: approved`, the case the
   `review-decision-and-verdict-conflict.json` fixture pins) is met first and still wins.
   A review whose candidates are *all* unrecognised is still `stated:true, verdict:''`
   (halt, never a guess).
4. **The prompt states the vocabulary the parser reads** — one source of truth. The
   reviewer prompt (step `review`, `instructions`) now names the two canonical values
   (`approved` / `changes_requested`) **and every synonym** in `VERDICT_WORDS`, says an
   `approved_with_minor_followups` review *is* an approval, and says a word outside the
   list stops the run for a human. The two claims the ticket quoted are gone — "it cannot
   guess a synonym" and "`decision` is the ONLY verdict key" (the parser has read
   `verdict` and a `review` wrapper since 1.4.8, so the prompt described a parser that
   does not exist). The test reads `VERDICT_WORDS` out of the shipped script and the
   prompt out of the shipped definition and compares them as normalised sets, so a word
   added to one without the other fails.
5. `captureReview`'s schema problem now says `"decision" (or "verdict" or "outcome")`.

The shared review-schema block (`// >>> shared review schema` … `// <<< shared review
schema`) was edited **identically in all three call sites** — `captureReview`,
`readVerdict`, `readPublishable`. The test asserts they are still byte-identical after
whitespace normalisation, the invariant the module suite pins.

### Deliberately not changed

* **`approved_with_comments` still halts.** It is the pinned control for "a verdict in a
  vocabulary this workflow does not know" in the reviewer-schema suite; accepting it
  would be a judgement about what that reviewer meant, not a synonym for a recorded
  payload. The prompt now names it as the example of a word that halts.
* **No prefix rule.** The list stays explicit: `approved_with_minor_followups` was added
  because it is a recorded payload, not because it starts with `approved`.
* **Genuine `changes_requested` is untouched** — same verdict, same `reviewRequiredWork`,
  same `findingsResolved`, same publish gate (pinned by a control test and by the
  before/after matrix below).
* **Keys still outside the schema**: RS-01's `nonBlockingNits` and P0-04's
  `recommendedActions` / `recommendedMergeState`. They remain reported as
  `findings-shaped key(s) outside the schema: …` (drift, informational) and do not block
  an approval; adding a new *noun* to the schema is a separate decision from this
  vocabulary fix.
* **Fix direction (b), the in-session repair re-ask, is not implemented.** It needs a
  new `agent_conversation` step plus its own prepare/stamp/capture chain inside the review
  loop, and the only suite that exercises that graph (the reactor module's jest suite, in
  another repository) cannot be run from this worktree. The vocabulary widening removes
  both observed halts; a re-ask changes the loop's shape and should land with the suite
  run behind it.
* **Pre-existing and unchanged:** an approval word *with* a blocking issue records
  `"decision" says approved but N blocking issue(s) were reported` and the publish gate
  publishes anyway (verified identical on 1.4.8). Out of scope here; worth its own ticket.

## Registration — the four places, and what is *not* in this repository

`version: 1.4.9` and the PR-body footer (`Generated by core.ProcessAITicket@1.4.9`) moved
in this file. The workflow is now a catalog candidate:
`WorkflowRunner.discoverCatalogWorkflows()` registers
`<REACTORY_DATA>/workflows/catalog/<ns>/<name>/<version>/<name>.yaml` on boot with no
module declaration needed — **that is its registration**.

Two companions live in the reactor module repository
(`reactory-express-server/src/modules/reactory-reactor`, whose
`workflow/ProcessAITicket.yaml` is canonical and is copied over the catalog on every
boot) and **must ship in the same release window**, or the dispatcher — which matches the
id verbatim — refuses to dispatch:

1. `workflow/ProcessAITicket.yaml` — the identical 1.4.9 body (copy this file).
2. `workflow/index.ts` → `REACTOR_YAML_WORKFLOWS` — `version: '1.4.8'` → `'1.4.9'`.
3. `reactory-core`'s `PROCESS_AI_TICKET_WORKFLOW_ID` → `core.ProcessAITicket@1.4.9`.
4. The module suite pins the version in `ProcessAITicket.contract.test.ts`
   (`'1.4.8'` in *declares the expected identity*, `instance.id`, the footer literal and
   *keeps the workflow version pinned for the in-place hotfix*), plus the new fixtures and
   cases in `ProcessAITicket.reviewerSchema.test.ts`.

## Evidence

```
# 1.4.8 (unmodified) against the two recorded payloads: the defect reproduces
RS-01  verdict=rejected  findingsUnresolvedReason=unrecognised_verdict   publishable=false
       verdictSource = the whole JSON object under "decision"
P0-04  verdict=rejected  findingsUnresolvedReason=unrecognised_verdict   publishable=false
       verdictSource = approved_with_minor_followups

# 1.4.9 against the same two payloads
RS-01  verdict=approved  verdictSource=accept                          publishable=true
P0-04  verdict=approved  verdictSource=approved_with_minor_followups   publishable=true

# before/after matrix — 19 cases: the 10 module fixtures, the 2 ticket payloads and 7
# inline controls. 14 identical, and the 5 that move are exactly the intended ones:
#   ticket/RS-01, ticket/P0-04, outcome:accept, outcome:reject, decision:{outcome:reject}
# Captured in the run report; every module fixture — including
# review-unrecognised-verdict.json (approved_with_comments) and
# review-decision-and-verdict-conflict.json (decision beats verdict) — is byte-identical
# in behaviour.
```

Run the suite from the repository root:

```
NODE_PATH=<express-server>/node_modules \
  node workflows/tests/core.ProcessAITicket/1.4.9/reviewerVerdictVocabulary.test.js
```

(`reactory-data` has no package.json and no test runner; the test uses only Node builtins
plus `js-yaml`, which is why `NODE_PATH` is needed. `validateWorkflowYaml` reports the
definition structurally valid, and the test re-checks the step graph — no duplicate ids,
no dangling `dependsOn`.)
