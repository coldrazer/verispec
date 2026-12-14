# VeriSpec demo video (target 4:30, hard limit under 5:00)

Record at 1080p. Set your terminal font to **18–20pt** so the failing and passing property output is readable inside Devpost's embedded YouTube player. Have three windows ready: Confluence (Billing Policy v2 with the macro), Jira (SHOP-42), and a terminal with Claude Code in `demo/agent-workspace`. Run the seed script without `--fix` (or click **Load sample demo** inside the macro on a blank page) before you start.

## 0:00 to 0:25 — The problem

**Screen:** Billing Policy v2 in Confluence, scrolled to the invariants. Then Fulfillment Runbook.

**Say:** "Every team writes specs in Confluence. Finance wrote this billing policy: a refunded order must never ship. The warehouse wrote their own runbook, with a sensible-sounding exception. Nobody read both. Code reviews won't catch this, because the bug is in the documents."

## 0:25 to 1:30 — Model check in Confluence

**Screen:** Back on Billing Policy v2. The VeriSpec macro loads.

**Say:** "VeriSpec compiles the prose into a state machine. It used Teamwork Graph to find the linked runbook and checked both pages together. Every state, rule and invariant links back to the exact sentence."

**Do:** Point at the sources line, then the graph. Click the INV-4 finding. Press **Play**.

**Say:** "This is a real model checker, not an LLM guess. It explored every reachable state and found the shortest path that breaks Invariant 4: submit, print a label, refund, then the runbook's exception ships a refunded order. Here are both sentences side by side."

**Do:** Step back and forth once. Show the "INV-4 breaks here" card with both citations. Scroll the findings: privilege bypass (Support Agent refunds), deadlock in Disputed, Archived unreachable.

**Say:** "It also found a privilege bypass, a dead end and a state no one can reach. And it lists the one sentence it couldn't formalize, instead of pretending."

## 1:30 to 2:00 — File the blocker

**Do:** Open the INV-4 finding, choose project SHOP, type `SHOP-42` in Blocks, press **File Contradiction Blocker in Jira**. Click the new issue.

**Say:** "One click files a blocker with the trace and both citations, linked to the work it blocks."

**Do:** Back in the macro, use **Attach to issue** with `SHOP-42`, so the spec contract travels with the ticket.

## 2:00 to 2:40 — Fix the spec, then the Done gate

**Do:** Click **Switch Runbook to fixed** in the macro header (or run `node scripts/seed-confluence.mjs --fix` in a second terminal) so the warehouse lead "fixes" the runbook. Open SHOP-42, press **Check spec again** in the VeriSpec panel.

**Say:** "The runbook is fixed. VeriSpec re-checks both pages: all four invariants are now proven for every reachable state. That proven contract is attached to the ticket."

**Do:** Try to move SHOP-42 to Done.

**Say:** "But a correct spec isn't correct code. Jira won't let this reach Done without proof."

**Show:** The validator's message, "No Verification Receipt yet".

## 2:40 to 3:45 — Proof-carrying delivery with Claude Code

**Screen:** Terminal in `demo/agent-workspace`. Ask Claude Code: *"Get the VeriSpec contract for SHOP-42, generate the property tests, run them against our order code, and submit the receipt."*

**Say:** "Claude Code connects to VeriSpec's MCP tools. It pulls the formal contract, gets property tests generated from the proven model, and runs them."

**Show:** The run fails INV-2, INV-3, INV-4 and the ship guard (the code still ships refunded orders). The receipt is rejected, and the panel lists the failures.

**Say:** "The code was written from the old runbook. VeriSpec says exactly which properties fail."

**Do:** Ask Claude Code to fix the code and resubmit. (For a reliable take, the fixed code is `order.fixed.mjs`; the adapter switches to it with `VERISPEC_IMPL=fixed`.)

**Show:** Jira panel: "12/12 properties proven", signature valid, contract matches. Move SHOP-42 to Done. It goes through.

## 3:45 to 4:15 — Rovo agent

**Title beat (on screen):** *"The AI suggests. The math decides."*

**Screen:** Rovo chat with VeriSpec Formalizer. Ask: *"Explain INV-4 in plain English and propose a verified minimal fix"* (or *"What couldn't VeriSpec formalize on Billing Policy v2?"*).

**Say:** "The AI suggests. The math decides. When a PM asks Rovo why Invariant 4 broke, it explains the trace in plain English and tests its proposed fix against the model checker in memory before showing it. And for prose the compiler can't read—like this freight sentence—every proposed rule must quote the page word for word and pass the checker before anything is saved. The AI suggests. The math decides."

## 4:15 to 4:30 — Close

**Screen:** Flash the Jira **VeriSpec** project dashboard (all checked specs, receipt scores, blockers), then the state graph, all green.

**Say:** "Edit a spec in Confluence later, and VeriSpec re-checks on publish, comments on the page, and reopens any Done ticket whose receipt expired. VeriSpec: specs you can prove, and tickets that can't ship without the proof. Built on Forge with Rovo MCP, Rovo agents and Teamwork Graph."
