# VeriSpec

**Formal verification and proof-carrying shipping for Confluence, Jira and coding agents.** Built on Atlassian Forge for Codegeist 2026.

Specs in Confluence say things like "A Refunded order must never be shipped." Another page, written by another team, quietly says the opposite. Nobody notices until production does.

VeriSpec reads your Confluence pages, and the pages they link to, and turns them into a typed state machine: states, events, roles, guards and invariants, each one cited back to the exact paragraph it came from. A real model checker then explores every reachable state, with no LLM anywhere in the checking. It finds:

- **Invariant violations** with the shortest counterexample (Draft → Submitted → Refunded → Shipped breaks Invariant #4 of Billing Policy v2)
- **Privilege bypasses** (a Support Agent can refund, but only a Billing Admin may)
- **Contradictions across pages** (a rule leaves a state the policy declares final)
- **Deadlocks** and **unreachable states**

You see it all in an interactive replay inside Confluence. One click files a Contradiction Blocker in Jira with the trace and both citations.

Then the same contract goes to your coding agent. Claude Code or Cursor calls the VeriSpec MCP tools, pulls the invariants for a Jira issue, runs the property tests VeriSpec generates, and posts a **signed Verification Receipt** to the issue. A Jira workflow validator blocks **Done** until a valid receipt for the current spec exists.

## What's in the box

| Module | What it does |
| --- | --- |
| `macro` **VeriSpec model check** (Confluence, Custom UI) | State graph, step-through counterexample replay, findings with citations, unparsed sentences, 1-click blocker filing, attach the contract to a Jira issue |
| `jira:issuePanel` **VeriSpec** | Receipt card (score, signature, contract match, commit, agent), the issue's invariants, state machine view, generated JS and Python tests, receipt history |
| `jira:workflowValidator` **VeriSpec proof receipt required** | The Done gate. Reads only app storage, verifies the HMAC signature and contract hash, fails closed on any error |
| `rovo:mcp` **VeriSpec** | Exposes `get_formal_contract`, `generate_property_tests`, `submit_proof_receipt`, `check_confluence_spec` to Claude Code, Cursor and other MCP clients |
| `rovo:agent` **VeriSpec Formalizer** | Explains findings, and formalizes sentences the compiler could not read, with verbatim quotes that are checked before anything is saved |
| Teamwork Graph | The macro asks the graph for pages linked to the spec (`confluencePageLinkedConfluencePages`) and checks them together. Page links in the body are the fallback |

## How the prose becomes a model

1. **Deterministic compiler.** `src/core/cnl.js` reads the controlled English most PRDs already use ("A Billing Admin can refund an Order from Submitted or Paid to Refunded", "An Order must never be Shipped unless paymentCaptured is true"), Markdown-style transition tables, and fenced ` ```verispec ` JSON blocks. Every element carries a citation: page, version, block number and the quoted sentence.
2. **Nothing is silently dropped.** Every sentence that reads as a requirement (must, can, never, only...) but does not match a known pattern is listed as *unparsed*, with a reason. The macro shows the count and the sentences.
3. **Rovo helps with the leftovers.** The VeriSpec Formalizer agent, running on the customer's own Rovo, proposes formal elements for unparsed sentences through the `propose-formal-model` action. Each proposal must quote the page verbatim (checked against the page text), is type-checked against the model, and is then model-checked by the same deterministic code. The LLM proposes. It never decides.

## Setup (about 15 minutes)

You need Node.js 22, an Atlassian developer site with Jira and Confluence (free at <https://go.atlassian.com/cloud-dev>), and Rovo turned on for the site if you want the agent and MCP tools.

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

Install Jira first. A known Forge issue can stop cross-product apps from exposing MCP tools when Confluence comes first.

Optional: `forge variables set VERISPEC_REQUIRE_CONTRACT true` makes the Done gate block issues that have no VeriSpec contract at all. By default they pass.

### Turn on the MCP tools

An org admin opens **admin.atlassian.com → Apps → Sites → Connected apps → VeriSpec → Tools** and enables the four tools. Then, in Claude Code:

```bash
claude mcp add --transport http verispec https://mcp.atlassian.com/forge/<app-uuid>
```

`<app-uuid>` is the last part of `app.id` in `manifest.yml` after `forge register`. Run `/mcp` inside Claude Code to sign in. Cursor and other clients take the same URL.

### Add the Done gate

In the Jira project's workflow editor, select the transition into **Done**, add a rule, choose **VeriSpec proof receipt required**, and publish the workflow.

### Load the demo

1. In Jira, create a project with key `SHOP` and an issue `SHOP-42` "Implement the order state machine".
2. Create a Confluence space (key `DEMO`, or set your own), then run from your computer:

```bash
CONFLUENCE_SITE=<your-site>.atlassian.net \
CONFLUENCE_EMAIL=<your Atlassian email> \
CONFLUENCE_API_TOKEN=<API token> \
CONFLUENCE_SPACE=DEMO \
node scripts/seed-confluence.mjs
```

It creates **Fulfillment Runbook** (with the bad exception) and **Billing Policy v2** (which links to it).

3. Edit Billing Policy v2, type `/VeriSpec`, insert the macro and publish. Use `--fix` on the seed script later to switch the runbook to the corrected text.

## Try it without a site

```bash
npm test               # 39 tests: compiler, checker, test generator, receipts, Forge flows, UI smoke tests
npm run demo           # check the demo pages in the terminal: 3 violated invariants, a deadlock, a privilege bypass
npm run demo:fixed     # the corrected runbook: 4/4 invariants proven
npm run preview        # builds static/ui/preview/macro.html and panel.html with real data from the demo
```

The previews open in any browser from the file system. Add `?blocked` to `panel.html` for the state before a receipt.

The agent side runs locally too:

```bash
cd demo/agent-workspace
node verispec.properties.mjs                       # buggy implementation: fails
VERISPEC_IMPL=fixed node verispec.properties.mjs   # fixed implementation: all properties hold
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

Tables with columns From, Event, To, Role and Guard work too, and so does a fenced `verispec` JSON block for anything the prose cannot say.

## Limits and how VeriSpec stays inside them

| Forge limit | VeriSpec |
| --- | --- |
| UI resolver 25 s | Checks from the macro and panel stop at 12 s and report "bounded" rather than time out. The demo model checks in a few milliseconds |
| Action / MCP tool 55 s | Agent-side checks get 30 s |
| Memory 512 MB default | `app.runtime.memoryMB: 1024`; the checker stops at 200,000 configurations |
| KVS value 240 KiB, issue property 32 KB | Stored views are compacted; issue properties hold only small read-only mirrors |
| Frontend invoke 5 MB response | Graphs and traces are a few KB |

A bounded check never claims "proven". Invariants it could not finish are shown as *bounded*.

## Security model

- **The gate trusts only app storage.** Receipts and contracts live in Forge KVS under the issue id. The issue properties `verispec.contract` and `verispec.receipt` are mirrors for display and search, so editing them cannot open the gate.
- **Signed receipts.** HMAC-SHA256 over canonical JSON, keyed by the encrypted `VERISPEC_SIGNING_KEY` (or a generated KVS secret if unset). The receipt binds the issue, the contract hash, the suite hash, the results, the commit and the agent. If the spec changes, the old receipt stops matching and the gate closes.
- **Fails closed.** Any error in the validator blocks the transition with a readable reason.
- **Acts as the user.** Reads and writes run as the signed-in person. Where Forge needs the app identity (MCP calls), VeriSpec checks that person's Jira or Confluence permission explicitly first, and denies otherwise.
- **Private analysis cache.** Results are cached per account, so one person's analysis never shows pages another cannot read.

## Test plan on a live site

- [ ] Macro on Billing Policy v2 shows 3 violated invariants and steps through the INV-4 trace
- [ ] Teamwork Graph finds Fulfillment Runbook (the sources line says how the page was found)
- [ ] "File Contradiction Blocker" creates a Bug in SHOP with the trace, both citations and a link to SHOP-42. **Check that the link reads "SHOP-101 blocks SHOP-42"**; if it is reversed, swap `inwardIssue` and `outwardIssue` in `src/forge/jira.js`
- [ ] "Attach to issue" puts the contract on SHOP-42, and the panel shows it
- [ ] Moving SHOP-42 to Done is blocked with "No Verification Receipt yet"
- [ ] Claude Code: get_formal_contract → generate_property_tests → run → submit_proof_receipt. Buggy run is rejected; fixed run gives "N/N properties proven" and the gate opens
- [ ] Run the seed script with `--fix`, press Check spec again: verified, and the old receipt no longer matches
- [ ] Ask the Rovo agent about the freight sentence; its proposal is quote-checked and type-checked

## Project layout

```
src/core/       compiler (cnl.js), expressions, IR, model checker, test generator, receipts
src/forge/      Confluence and Jira access, storage, the service layer
src/index.js    resolver, MCP actions, Done gate
static/ui/src/  Custom UI: graph layout, replay, issue panel
demo/           Billing Policy v2, Fulfillment Runbook (bad and fixed), agent workspace
test/           unit, end-to-end (fake Atlassian site) and UI smoke tests
scripts/        demo CLI, test generator, UI build, preview, Confluence seeding
```

MIT licensed.
