<p align="center">
  <img src="docs/images/banner.png" alt="VeriSpec: model-check your Confluence specs, ship only what's proven" width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-6E5DC6"></a>
  <img alt="Built on Atlassian Forge" src="https://img.shields.io/badge/built%20on-Atlassian%20Forge-0C66E4">
  <img alt="Rovo MCP" src="https://img.shields.io/badge/Rovo-MCP%20%2B%20Agent-8270DB">
  <img alt="Tests: 45 passing" src="https://img.shields.io/badge/tests-45%20passing-22A06B">
  <img alt="Node 22" src="https://img.shields.io/badge/node-22-5E4DB2">
  <a href="https://youtu.be/pjuJeqY2P1w"><img alt="Watch Demo Video" src="https://img.shields.io/badge/YouTube-Watch%20Demo%20(3%3A45)-FF0000?logo=youtube&logoColor=white"></a>
  <img alt="Codegeist 2026" src="https://img.shields.io/badge/Codegeist-2026-172B4D">
</p>

<p align="center">
  <b>Formal verification and proof-carrying shipping for Confluence, Jira and coding agents.</b><br>
  An Atlassian Forge app built for Codegeist 2026, track: Apps for Software Teams.
</p>

---

Specs in Confluence say things like *"A Refunded order must never be shipped."* Another page, written by another team, quietly says the opposite. Nobody reads both. Code review won't catch it, because the bug is in the documents. Production catches it.

**VeriSpec** reads your Confluence pages, and the pages they link to, and compiles them into a typed state machine: states, events, roles, guards and invariants, each cited back to the exact paragraph it came from. A real model checker then explores **every reachable state**. There is no LLM anywhere in the checking. When a rule can break an invariant, you get the shortest step-by-step counterexample and both sentences that cause it, side by side.

Then the same contract goes to your coding agent. Claude Code or Cursor pulls it over MCP, runs property tests generated from the proven model, and posts a **signed Verification Receipt** to the Jira issue. Jira won't move the issue to **Done** without one.

## Demo video

<p align="center">
  <a href="https://youtu.be/pjuJeqY2P1w">
    <img src="https://img.youtube.com/vi/pjuJeqY2P1w/maxresdefault.jpg" alt="Watch the VeriSpec Codegeist 2026 demo video on YouTube" width="92%">
  </a>
  <br>
  <a href="https://youtu.be/pjuJeqY2P1w"><b>▶ Watch the full 3:45 demo on YouTube</b></a>
</p>

<p align="center">
  <img src="docs/images/replay.png" alt="VeriSpec macro in Confluence replaying the INV-4 counterexample, step 4 of 4: the Warehouse ships a Refunded order" width="92%">
</p>

## Contents

- [Why VeriSpec](#why-verispec)
- [The demo, step by step](#the-demo-step-by-step)
- [What's in the box](#whats-in-the-box)
- [How it works](#how-it-works)
- [Setup on your own site](#setup-on-your-own-site)
- [Try it without an Atlassian site](#try-it-without-an-atlassian-site)
- [Writing specs VeriSpec can read](#writing-specs-verispec-can-read)
- [Forge limits and how VeriSpec stays inside them](#forge-limits-and-how-verispec-stays-inside-them)
- [Security model](#security-model)
- [Test plan on a live site](#test-plan-on-a-live-site)
- [Project layout](#project-layout)
- [About the screenshots](#about-the-screenshots)
- [Roadmap](#roadmap)
- [License](#license)

## Why VeriSpec

| Today | With VeriSpec |
| --- | --- |
| Specs are prose. Contradictions between pages are found by accident, usually in production. | Specs compile to a model. Every contradiction that matters shows up as a concrete trace the moment the page is checked. |
| "Did anyone read the runbook?" | Teamwork Graph finds the linked pages and checks them together. |
| AI reviewers guess, and can't show their work. | A deterministic model checker proves or refutes each invariant over all reachable states. The LLM only suggests formalizations, and those are checked too. |
| A ticket reaches Done when someone drags it there. | A ticket reaches Done when a signed receipt shows the code passes every property of the current spec. |

## The demo, step by step

The demo is a small e-commerce order lifecycle, written the way real teams write it: a **Billing Policy v2** page owned by Finance and a **Fulfillment Runbook** owned by the Warehouse. All files are in [`demo/`](demo/), and every number below comes from running them.

### 1. Two pages that each look fine

**Billing Policy v2** ([`demo/billing-policy-v2.md`](demo/billing-policy-v2.md)) defines the order lifecycle:

- States Draft, Submitted, Paid, Shipped, Refunded, Disputed and Archived. Shipped, Refunded and Archived are final.
- Roles Customer, Billing Admin, Warehouse and Support Agent, plus the System.
- Two tracked flags: `labelPrinted` and `paymentCaptured`, both false at the start.
- Six rules (submit, capture payment, print a label, ship, refund, chargeback).
- Four invariants:
  - **INV-1** Only a Billing Admin can refund an Order.
  - **INV-2** An Order must never be Shipped unless `paymentCaptured` is true.
  - **INV-3** A Disputed Order must never become Shipped.
  - **INV-4** A Refunded Order must never be Shipped.

It ends with a link to the Fulfillment Runbook.

**Fulfillment Runbook** ([`demo/fulfillment-runbook.md`](demo/fulfillment-runbook.md)) has an "Exceptions" section that sounds reasonable on its own:

> The Warehouse can ship an Order from Refunded to Shipped when labelPrinted is true, so printed labels are not wasted.
>
> A Support Agent can refund an Order from Submitted to Refunded.
>
> Packages over 30 kg should be booked with the freight carrier.

Each page passes a normal review. Together they are broken.

### 2. Check the spec in Confluence

Insert the **VeriSpec model check** macro (`/VeriSpec`) on Billing Policy v2. The macro:

1. Reads the page through the Confluence REST API, as the signed-in user.
2. Asks **Teamwork Graph** for linked pages (`confluencePageLinkedConfluencePages`) and finds the Fulfillment Runbook. If the graph has nothing yet, it falls back to page links in the body. The sources line says which way the page was found.
3. Compiles both pages into one model and runs the checker.

The verdict comes back in about a millisecond:

<p align="center"><img src="docs/images/terminal-check.png" alt="Terminal output of npm run demo: 14 configurations, 18 transitions, INV-1, INV-2 and INV-4 violated, INV-3 proven" width="92%"></p>

- **14 reachable configurations, 18 transitions**, explored exhaustively (a configuration is a state plus the values of both flags).
- **18 of 19** requirement-like sentences were formalized. The one left over is the freight sentence, which VeriSpec lists as *unparsed* instead of pretending to understand it.
- **3 invariants violated, 1 proven.**

### 3. Read the findings

<p align="center"><img src="docs/images/findings.png" alt="Findings list: INV-4 and INV-2 violated, privilege bypass, rule leaving a final state, deadlock in Disputed, Archived unreachable" width="92%"></p>

| # | Finding | What it means |
| --- | --- | --- |
| F1 | **INV-4 can be violated** | Draft → Submitted → Submitted (print a label) → Refunded → Shipped. The runbook exception ships an order Finance already refunded. |
| F2 | **INV-2 can be violated** | The same path ships an order whose payment was never captured. |
| F3 | **Privilege bypass: Support Agent can refund (INV-1)** | The runbook gives Support Agents a refund the policy reserves for Billing Admins. |
| F4 | **A rule moves an Order out of final state Refunded** | The policy says Refunded is final; the runbook's ship rule leaves it. |
| F5 | **Deadlock: Order gets stuck in Disputed** | Disputed is reachable, isn't final, and no rule lets anyone move an Order out of it. |
| F6 | **Archived can never be reached** (warning) | No sequence of allowed actions takes an Order from Draft to Archived. |

Five errors and one warning. INV-3 is proven only because, in this version, nothing ever leaves Disputed, which is exactly what F5 reports.

### 4. Replay the counterexample

Click F1 and press **Play** (or step with **Previous** and **Next**). The graph lights the path one step at a time, with numbered badges on each state:

| Step | Who | Action | State after | Flags |
| --- | --- | --- | --- | --- |
| 0 | | start | Draft | labelPrinted false, paymentCaptured false |
| 1 | Customer | submit | Submitted | |
| 2 | Warehouse | print a label | Submitted | labelPrinted true |
| 3 | Billing Admin | refund | Refunded | |
| 4 | Warehouse | ship (runbook exception) | **Shipped** | **INV-4 broken** |

At step 4 the card **"INV-4 breaks here"** shows the two sentences that collide: *Billing Policy v2, paragraph 21* and *Fulfillment Runbook, paragraph 4*. That is the screenshot at the top of this page.

### 5. File the blocker in one click

In the finding, choose a Jira project, optionally type the issue it blocks (`SHOP-42`), and press **File Contradiction Blocker in Jira**. VeriSpec creates a Bug with the trace, both citations and a Blocks link. Then **Attach to issue** puts the spec contract on `SHOP-42`, so the requirement travels with the ticket.

### 6. Fix the spec

The warehouse lead removes the two bad exceptions and adds the two missing rules ([`demo/fulfillment-runbook-fixed.md`](demo/fulfillment-runbook-fixed.md)):

```diff
- The Warehouse can ship an Order from Refunded to Shipped when labelPrinted is true, so printed labels are not wasted.
- A Support Agent can refund an Order from Submitted to Refunded.
+ A Billing Admin can resolve a dispute for an Order from Disputed to Refunded.
+ The System can archive an Order from Draft to Archived.
```

Press **Check spec again**:

<p align="center"><img src="docs/images/terminal-fixed.png" alt="Terminal output of npm run demo:fixed: 15 configurations, 17 transitions, 4 of 4 invariants proven, verdict VERIFIED" width="92%"></p>

All four invariants are now **proven for every one of the 15 reachable configurations**. The contract hash changes (`8ced240bc4c3`), so anything signed against the old spec stops matching.

### 7. Jira blocks Done until there's proof

Try to move `SHOP-42` to **Done**. The **VeriSpec proof receipt required** validator stops it: *"No Verification Receipt yet."* A correct spec isn't correct code.

### 8. The coding agent proves the code over MCP

In Claude Code, inside [`demo/agent-workspace/`](demo/agent-workspace/):

> Get the VeriSpec contract for SHOP-42, generate the property tests, run them against our order code, and submit the receipt.

Claude Code calls the VeriSpec tools on the Atlassian MCP endpoint:

1. `get_formal_contract` returns the proven model for `SHOP-42`: states, rules, guards, invariants, and the contract hash.
2. `generate_property_tests` returns a self-contained property-test suite (JavaScript or Python) generated from the model: one property per invariant plus one guard property per action. 12 in total for this spec.
3. The agent runs the suite against the code. It explores the implementation through 15 spec states, 600 commands and 300 random walks, comparing what the code allows with what the model allows.
4. `submit_proof_receipt` sends the results. VeriSpec re-checks the contract hash and suite hash, and signs a receipt only if every property holds.

The first run is against code written from the old runbook:

<p align="center"><img src="docs/images/terminal-agent.png" alt="Property test run: the old implementation fails INV-2, INV-3, INV-4 and GUARD:ship, 8 of 12 hold; the fixed implementation holds 12 of 12" width="92%"></p>

**8/12** hold. INV-2, INV-3, INV-4 and the `ship` guard fail, each with the exact command sequence that breaks it (for example `Customer:submit, Warehouse:print a label, Billing Admin:refund, Warehouse:ship`). The receipt is rejected and the Jira panel lists the failures. The agent fixes the code ([`order.fixed.mjs`](demo/agent-workspace/order.fixed.mjs)) and runs again: **12/12**, receipt signed.

### 9. Done, with a receipt

<p align="center"><img src="docs/images/receipt.png" alt="Jira issue panel for SHOP-42: Ready for Done, Verification Receipt 12/12 properties proven, signature valid, contract matches" width="70%"></p>

The issue panel shows **Ready for Done**: 12/12 properties proven, HMAC-SHA256 signature valid, contract hash matching the current spec, the commit and repository, who ran it, and the coverage. `SHOP-42` moves to Done.

### 10. Rovo for the sentences the compiler can't read

Ask the **VeriSpec Formalizer** Rovo agent: *"What couldn't VeriSpec formalize on Billing Policy v2?"* It explains the freight sentence and can propose a formal rule for it. Every proposal must quote the page word for word (checked against the page text), is type-checked against the model, and is then model-checked by the same deterministic code before anything is saved. The AI suggests. The math decides.

A shot-by-shot script for the under-5-minute video is in [`DEMO_SCRIPT.md`](DEMO_SCRIPT.md).

## What's in the box

| Module | What it does |
| --- | --- |
| `macro` **VeriSpec model check** (Confluence, Custom UI) | State graph, step-through counterexample replay, findings with citations, unparsed sentences, 1-click sample demo loader & fixed/buggy toggle, 1-click blocker filing, attach contract to a Jira issue |
| `jira:issuePanel` **VeriSpec** | Receipt card (score, signature, contract match, witness replay, commit, agent), the issue's invariants, state machine view, generated JS and Python tests, receipt history |
| `jira:projectPage` **VeriSpec** | Project dashboard listing every checked spec, its verdict, linked Jira issues with live receipt scores & Done gate status, and filed contradiction blockers |
| `jira:workflowValidator` **VeriSpec proof receipt required** | The Done gate. Reads only app storage, verifies the HMAC signature and contract hash, fails closed on any error |
| `trigger` (`avi:confluence:updated:page`) | Re-checks edited specs and dependent parent specs on publish, comments on Confluence if rules break, expires stale Jira receipts, `@mentions` the assignee, and moves Done issues back to In Progress (best-effort) |
| `rovo:mcp` **VeriSpec** | Exposes `get_formal_contract`, `generate_property_tests`, `submit_proof_receipt`, `check_confluence_spec` and `verify_proposed_fix` to Claude Code, Cursor and other MCP clients |
| `rovo:agent` **VeriSpec Formalizer** | Explains counterexamples in plain English, proposes minimal fixes verified in memory by the model checker before presenting them, and formalizes unparsed sentences with verbatim quotes |
| Teamwork Graph | The macro asks the graph for pages linked to the spec (`confluencePageLinkedConfluencePages`) and checks them together. Page links in the body are the fallback |

Codegeist bonus categories covered: **Rovo MCP**, **Rovo agents** and **Teamwork Graph**.

## How it works

```mermaid
flowchart LR
  subgraph Confluence
    P1[Billing Policy v2] -->|links| P2[Fulfillment Runbook]
    M[VeriSpec macro]
  end
  TG[(Teamwork Graph)] -.linked pages.-> M
  P1 & P2 --> C[Controlled-English compiler<br/>typed IR + citations]
  C --> K[Explicit-state model checker<br/>BFS, shortest counterexamples]
  K --> M
  M -->|File Contradiction Blocker| J[Jira issue SHOP-42]
  K --> G[Property-test generator]
  subgraph Agent[Claude Code / Cursor]
    T[Run property tests]
  end
  G -->|rovo:mcp generate_property_tests| T
  T -->|submit_proof_receipt| R[Signed receipt<br/>HMAC-SHA256 in Forge KVS]
  R --> V{Done gate<br/>workflow validator}
  V -->|valid + contract matches| D[Done]
  A[Rovo agent: Formalizer] -->|quoted proposals| C
```

**Compiler** ([`src/core/cnl.js`](src/core/cnl.js)). Reads the controlled English most PRDs already use, Markdown-style transition tables, and fenced `verispec` JSON blocks. It produces a typed intermediate representation ([`src/core/ir.js`](src/core/ir.js)) in which every state, rule, guard and invariant carries a citation: page, version, block number and the quoted sentence. Every sentence that reads like a requirement (must, can, never, only...) but matches no pattern is listed as *unparsed*, with a reason. Nothing is dropped silently.

**Model checker** ([`src/core/checker.js`](src/core/checker.js)). Breadth-first search over configurations (state plus variable values), so the first counterexample found for each invariant is the shortest. Besides invariants it reports privilege bypasses, rules that leave final states, deadlocks and unreachable states. It stops at 200,000 configurations or a time budget, and anything it could not finish is reported as *bounded*, never *proven*.

**Contract hash.** Computed over the semantic core of the model only, not the citations. Rewording a sentence without changing its meaning keeps receipts valid; changing a rule or invariant invalidates them.

**Test generator** ([`src/core/testgen.js`](src/core/testgen.js)). Turns the proven model into a property suite for JavaScript or Python. The suite drives the implementation through an adapter ([`verispec.adapter.mjs.template`](demo/agent-workspace/verispec.adapter.mjs.template)), checks each invariant after every step, and checks that the code accepts exactly the actions the model allows.

**Receipts** ([`src/core/receipt.js`](src/core/receipt.js)). HMAC-SHA256 over canonical JSON binding the issue, contract hash, suite hash, results, commit and agent.

## Setup on your own site

About 15 minutes. You need Node.js 22, an Atlassian developer site with Jira and Confluence (free at <https://go.atlassian.com/cloud-dev>), and Rovo turned on for the site if you want the agent and the MCP tools.

```bash
npm install -g @forge/cli          # once
npm install                        # in this folder
forge login                        # uses an Atlassian API token
forge register "VeriSpec"          # writes your app id into manifest.yml
npm run build:ui                   # builds the Custom UI into static/ui/build
forge variables set --encrypt VERISPEC_SIGNING_KEY "$(openssl rand -hex 32)"
forge deploy
forge install --site <your-site>.atlassian.net --product jira
forge install --site <your-site>.atlassian.net --product confluence
```

**Install Jira first.** A known Forge issue can stop cross-product apps from exposing MCP tools when Confluence comes first.

Optional: `forge variables set VERISPEC_REQUIRE_CONTRACT true` makes the Done gate also block issues that have no VeriSpec contract. By default those pass.

### Turn on the MCP tools

An org admin opens **admin.atlassian.com → Apps → Sites → Connected apps → VeriSpec** and turns on **Expose tools to MCP-compatible apps** (a single toggle on the Jira connection, verified live Dec 14, 2026). Then, in Claude Code:

```bash
claude mcp add --transport http verispec https://mcp.atlassian.com/forge/<app-uuid>
```

`<app-uuid>` is the last part of `app.id` in `manifest.yml` after `forge register`. Run `/mcp` inside Claude Code to sign in. Cursor and other MCP clients take the same URL.

### Add the Done gate

In the Jira project's workflow editor, select the transition into **Done**, add a rule, choose **VeriSpec proof receipt required**, and publish the workflow.

### Load the demo pages

**Option A — 1-click inside Confluence (fastest for testing a shared install):**

1. Create a blank Confluence page in any space, type `/VeriSpec`, insert **VeriSpec model check**, and publish.
2. Click **Load sample demo**. VeriSpec creates **Fulfillment Runbook** (buggy version) in the same space, updates the current page into **Billing Policy v2** (keeping the macro on the page and linking to the Runbook), and immediately runs the model check.
3. Later, click **Switch Runbook to fixed** right in the macro header to update the Runbook and re-check (no CLI or API token needed).

**Option B — From your terminal with the seed script:**

1. In Jira, create a project with key `SHOP` and an issue `SHOP-42` "Implement the order state machine".
2. Create a Confluence space (key `DEMO`, or your own), then run from your computer:

```bash
CONFLUENCE_SITE=<your-site>.atlassian.net \
CONFLUENCE_EMAIL=<your Atlassian email> \
CONFLUENCE_API_TOKEN=<API token> \
CONFLUENCE_SPACE=DEMO \
node scripts/seed-confluence.mjs            # add --dry-run to see what it would send
```

It creates **Fulfillment Runbook** (with the bad exceptions) and **Billing Policy v2** (which links to it).

3. Edit Billing Policy v2, type `/VeriSpec`, insert the macro and publish.
4. Later, `node scripts/seed-confluence.mjs --fix` switches the runbook to the corrected text for step 6 of the demo.

For coding agents, [`demo/agent-workspace/SKILL.md`](demo/agent-workspace/SKILL.md) documents the four MCP tool calls in order.

## Try it without an Atlassian site

Everything except the Atlassian UI runs locally:

```bash
npm install
npm test               # 45 tests: compiler, checker, patch verifier, test generator, receipts, Forge flows & triggers on a fake site, UI smoke tests
npm run demo           # check the demo pages in the terminal: 3 violated invariants, a deadlock, a privilege bypass
npm run demo:fixed     # the corrected runbook: 4/4 invariants proven
npm run preview        # builds static/ui/preview/macro.html, panel.html and dashboard.html with real data from the demo
npm run art            # regenerates the images in docs/images (needs: pip install cairosvg)
```

The previews open in any browser from the file system. Add `?blocked` to `panel.html` for the state before a receipt.

The agent side runs locally too:

```bash
cd demo/agent-workspace
node verispec.properties.mjs                       # code written from the old runbook: 8/12, exits 1
VERISPEC_IMPL=fixed node verispec.properties.mjs   # fixed code: 12/12
```

## Writing specs VeriSpec can read

```
An Order has the states Draft, Submitted, Paid, Shipped and Refunded.
A new Order starts in Draft.
Shipped and Refunded are final states.
Roles: Customer, Billing Admin, Warehouse.
Track labelPrinted as a boolean, initially false.

- A Customer can submit an Order from Draft to Submitted.
- The Warehouse can print a label for a Submitted Order, which sets labelPrinted to true.
- The Warehouse can ship an Order from Paid to Shipped when labelPrinted is true.
- When a chargeback is received, the System moves an Order from Paid to Disputed.

- Invariant #1: Only a Billing Admin can refund an Order.
- Invariant #2: A Refunded Order must never be Shipped.
- Invariant #3: An Order must never be Shipped unless paymentCaptured is true.
```

| Pattern | Example |
| --- | --- |
| States | `An Order has the states A, B and C.` |
| Initial and final | `A new Order starts in A.` / `B and C are final states.` |
| Roles | `Roles: Customer, Billing Admin.` |
| Variables | `Track labelPrinted as a boolean, initially false.` |
| Rule | `A <Role> can <verb> an <Entity> from <State> [or <State>] to <State> [when <guard>] [, which sets <var> to <value>].` |
| System event | `When <event>, the System moves an <Entity> from <State> to <State>.` |
| Never | `A <State> <Entity> must never be/become <State>.` |
| Unless | `An <Entity> must never be <State> unless <var> is <value>.` |
| Only | `Only a <Role> can <verb> an <Entity>.` |

Tables with columns From, Event, To, Role and Guard work too, and so does a fenced `verispec` JSON block for anything the prose cannot say.

## Forge limits and how VeriSpec stays inside them

| Forge limit | VeriSpec |
| --- | --- |
| UI resolver 25 s | Checks from the macro and panel stop at 12 s and report *bounded* rather than time out. The demo model checks in about a millisecond |
| Action / MCP tool 55 s | Agent-side checks get 30 s |
| Memory 512 MB default | `app.runtime.memoryMB: 1024`; the checker stops at 200,000 configurations |
| KVS value 240 KiB, issue property 32 KB | Stored views are compacted; issue properties hold only small read-only mirrors |
| Frontend invoke 5 MB response | Graphs and traces are a few KB |

A bounded check never claims *proven*.

## Security model

- **The gate trusts only app storage.** Receipts and contracts live in Forge KVS under the issue id. The issue properties `verispec.contract` and `verispec.receipt` are mirrors for display and search, so editing them cannot open the gate.
- **Signed receipts & witness replay.** HMAC-SHA256 over canonical JSON, keyed by the encrypted `VERISPEC_SIGNING_KEY` (or a generated KVS secret if unset). The receipt binds the issue, the contract hash, the suite hash, the results, the commit and the agent. If the spec changes, the old receipt stops matching and the gate closes. Before signing, VeriSpec also replays each transition witness trace submitted by the test runner against the current model as a consistency proof.
- **Trust boundary.** A Verification Receipt proves that a complete result set for the current contract and generated suite was submitted to and accepted by VeriSpec, bound to the contract hash, the suite hash, the commit, and the submitting agent. It does not by itself prove honest execution, so for high assurance the generated suite should run in CI, where the runner submits results and the coding agent never touches the submission path.
- **Fails closed.** Any error in the validator blocks the transition with a readable reason.
- **Acts as the user.** Reads and writes run as the signed-in person. Where Forge needs the app identity (MCP calls), VeriSpec checks that person's Jira or Confluence permission explicitly first, and denies otherwise.
- **Private analysis cache.** Results are cached per account, so one person's analysis never shows pages another cannot read.
- **No LLM in the decision path.** The Rovo agent can only propose quoted, type-checked elements; whether an invariant holds is decided by deterministic code.

## Test plan on a live site

- [ ] Macro on Billing Policy v2 shows 3 violated invariants and steps through the INV-4 trace
- [ ] Teamwork Graph finds Fulfillment Runbook (the sources line says how the page was found)
- [ ] "File Contradiction Blocker" creates a Bug in SHOP with the trace, both citations and a link to SHOP-42. **Check that the link reads "SHOP-101 blocks SHOP-42"**; if it is reversed, swap `inwardIssue` and `outwardIssue` in `src/forge/jira.js`
- [ ] "Attach to issue" puts the contract on SHOP-42, and the panel shows it
- [ ] Moving SHOP-42 to Done is blocked with "No Verification Receipt yet"
- [ ] Claude Code: get_formal_contract → generate_property_tests → run → submit_proof_receipt. The first run is rejected; the fixed run gives "12/12 properties proven" and the gate opens
- [ ] Run the seed script with `--fix`, press Check spec again: verified, and an older receipt no longer matches
- [ ] Ask the Rovo agent to explain INV-4 in plain English and propose a verified minimal fix (`verify_proposed_fix`), then ask about the freight sentence (`propose_formal_model`)
- [ ] Edit and publish Fulfillment Runbook manually: confirm VeriSpec comments on the Confluence page when an invariant breaks, comments/`@mentions` the assignee on SHOP-42 when its receipt expires, and reopens SHOP-42 to In Progress
- [ ] Open **VeriSpec** in the Jira project sidebar (`jira:projectPage`) and verify the dashboard lists Billing Policy v2, SHOP-42's receipt score, and filed contradiction blockers

## Project layout

```
src/core/       compiler (cnl.js), expressions, IR, model checker, test generator, receipts
src/forge/      Confluence and Jira access, storage, the service layer
src/index.js    resolver, MCP actions, Done gate
static/ui/src/  Custom UI: graph layout, replay, issue panel
demo/           Billing Policy v2, Fulfillment Runbook (bad and fixed), agent workspace
test/           unit, end-to-end (fake Atlassian site) and UI smoke tests
scripts/        demo CLI, test generator, UI build, preview, Confluence seeding, README images
docs/           project page (index.html), Devpost draft, images
```

## About the screenshots

The images on this page are rendered from the app's own code and the demo data, not captured from a live Atlassian site. The replay graph is the Custom UI's real SVG output at step 4 of the trace; the findings, receipt and terminal images use the exact text and numbers the app and CLI produce. `npm run art` rebuilds them. The receipt card shows the preview's sample commit (`4be07d3 in acme/shop`). Screenshots from a deployed site will replace these after deployment.

## Roadmap

- Temporal properties ("every Paid order is eventually Shipped or Refunded") with fairness
- Spec diffs on page edits: re-check on publish and comment on the page when a change breaks an invariant
- More languages for generated property tests (Java, Go)
- A Bitbucket pipeline step that submits receipts from CI, not only from an agent

## License

Copyright 2026 coldrazer and the VeriSpec contributors. Licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE).
