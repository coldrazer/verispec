# Devpost draft: VeriSpec

**Tagline:** Model-check your Confluence specs, and let Jira ship only what's proven.

**Category:** Apps for Software Teams
**Bonus prizes:** Best Atlassian MCP (rovo:mcp), Teamwork Graph, Rovo Agents

## Inspiration

The most expensive bugs we have seen were not in the code. They were in the specs: two Confluence pages, owned by two teams, that quietly disagreed. Reviews and tests can't catch that, because every implementation faithfully follows one of the pages.

## What it does

VeriSpec turns Confluence prose, and the pages linked to it through Teamwork Graph, into a typed state machine with states, events, roles, guards and invariants. Every element cites the paragraph it came from. A deterministic model checker running in Forge explores every reachable state and reports invariant violations with the shortest counterexample, privilege bypasses, contradictions across pages, deadlocks and unreachable states.

In Confluence, an interactive replay lets you step through each counterexample on the state graph, see the exact sentences that conflict, and file a Contradiction Blocker in Jira with one click.

For delivery, VeriSpec exposes rovo:mcp tools to coding agents like Claude Code and Cursor. The agent pulls the formal contract for a Jira issue, runs property tests generated from the verified model, and submits the results. VeriSpec signs a Verification Receipt and shows it in the Jira issue panel. A workflow validator blocks Done until a valid receipt for the current spec exists, so a spec change automatically invalidates old proof.

## How we built it

- Forge Custom UI for the Confluence macro and Jira issue panel, with a hand-built SVG graph layout and trace stepper.
- A controlled-English compiler reads the patterns real PRDs use, plus tables and fenced JSON. Unreadable requirement sentences are listed, never dropped.
- An explicit-state breadth-first model checker gives shortest counterexamples and exhaustive proofs within a time and state budget sized for Forge limits.
- rovo:mcp with four tools; a Rovo agent that formalizes leftover sentences, with verbatim quotes checked before anything is saved.
- Teamwork Graph (`confluencePageLinkedConfluencePages`) to find related specs.
- HMAC-SHA256 receipts in Forge KVS; the validator reads only app storage and fails closed.
- 39 automated tests, including end-to-end flows against a simulated Atlassian site.

## Challenges

Keeping language understanding honest. We wanted an LLM's flexibility without letting it decide what is true, so the LLM only proposes, and every proposal has to survive a quote check, a type check and the model checker.

## Accomplishments

The checker found every planted problem in the demo and proves the corrected spec exhaustively in milliseconds. The Done gate can't be opened by editing issue properties or replaying an old receipt.

## What's next

Async Forge events for very large models, temporal properties ("every Paid order is eventually Shipped or Refunded"), and Bitbucket checks that run the generated tests in CI.

## Built with

Atlassian Forge, Custom UI, rovo:mcp, Rovo agents, Teamwork Graph, Forge KVS, Jira workflow validators, Node.js 22, esbuild.

## Links to fill in

- Demo video (YouTube, public, under 5 minutes):
- Forge install link (from `forge install` / the developer console distribution page):
- Repository:
