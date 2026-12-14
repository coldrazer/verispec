---
name: verispec-proof-delivery
description: Fetch a Jira issue's VeriSpec formal contract over MCP, generate and run its property-based test suite against real code, and submit a Verification Receipt to open the Done gate.
---

# VeriSpec Proof-Carrying Delivery

Use this workflow whenever a Jira issue carries a VeriSpec contract and requires a Verification Receipt before moving to **Done**.

## Tool Calls (In Order)

1. **`get_formal_contract`** (`issueKey`)
   Read the proven state machine, roles, guards, effects, invariants, and paragraph citations for the Jira issue. Confirm `specVerdict` is `verified` before implementing.
2. **`generate_property_tests`** (`issueKey`, `language`: `javascript` or `python`)
   Save the generated test runner file (`verispec.properties.mjs` or `verispec_properties.py`) verbatim—do not edit it, because VeriSpec verifies the `suiteHash` on submission. Wire the adapter (`verispec.adapter.mjs` / `verispec_adapter.py`) to drive the real implementation.
3. **Run the generated test runner locally**
   Execute the exact command returned in `run` (for example `node verispec.properties.mjs > verispec-results.json`). If any property fails, inspect the failing command sequence, fix the implementation code, and re-run until every property passes.
4. **`submit_proof_receipt`** (`issueKey`, `results`, `commit`, `repository`, `agent`)
   Pass the complete JSON output of `verispec-results.json` as `results`. VeriSpec verifies the contract hash, suite hash, and transition witness traces, signs an HMAC-SHA256 Verification Receipt, and opens the Jira Done gate when all properties pass.

*(Optional: call **`check_confluence_spec`** with a Confluence page ID or URL if you need to re-check a spec page directly.)*

## Non-Negotiable Rule

- **Results come only from a real test run.** Never fabricate, summarize, or hand-edit `verispec-results.json` or its witness traces. Always run the generated test suite against the actual implementation and submit its unmodified JSON output.
