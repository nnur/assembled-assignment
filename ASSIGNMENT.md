# Take-home: Intraday notification system (Assembled)

Source: https://you.ashbyhq.com/assembledhq/assignment/1f613151-f9a9-4bdf-a246-eb97f89976c3

## Overview
- AI use allowed and encouraged. Note briefly in the writeup which AI tools you used and how.
- Prompt is intentionally vague. Show how you handle ambiguity.
- Smaller, sharper system > sprawling half-finished one. Scope ruthlessly and explain choices.

## Evaluation (4 things)
1. **Product thinking and scope** — what to build / leave out, clear tradeoffs, would a real support team use it, simple and easy to use.
2. **Systems design** — could scale to thousands of customers and millions of events/day; sensible data model and module boundaries.
3. **Code quality** — maintainable; abstractions, APIs, DB schemas; what you tested and how.
4. **Taste and judgment with AI** — where you used AI and where not; how you verified its output.

## Context / glossary
- **Queue**: bucket of issues by topic/skill, each with an SLA.
- **SLA**: `sla_target_sec`. Snapshot reports oldest ticket wait `longest_wait_sec`. Exceeds target = breached; nearing = at risk.
- **Agent state**: available, on_call, on_break, in_meeting, offline, etc.
- **Adherence**: is the agent doing what they are scheduled to do right now.
- **Forecast**: predicted issue count for an upcoming window.

## The problem
Build an intraday notification system. Different people care about different things:
- Agent: heads-up when drifted out of adherence.
- Team lead: know the moment a queue starts breaching SLA.
- Head of support: summary only, unless something is genuinely on fire.

**The heart of the system is rule configuration.** Example rules:
- "notify me when I've been out of adherence for more than ten minutes"
- "tell me when the billing queue has more than 20 tickets waiting"
- "ping me if any of my agents has been on a single call for over 45 minutes"

Figure out: what the experience looks like, how rules are evaluated against a live event stream, how notifications reach the right person at the right time without becoming noise. Pick the audiences and justify.

## Sample data
`data/events.jsonl` — ~100 events, ~90 min, queues billing / tier_2 / vip, 8 agents.
Event types: `queue_snapshot` (~every 30s per queue), `agent_state_change` (on transition, with previous state duration), `adherence_check` (~every 60s per agent).

## Out of scope (assume solved)
- Real Slack/email/push. Use a stub, but make it visible: console, log file, or a `/notifications` endpoint/page.
- Auth, authz, multi-tenancy plumbing.
- Prod deployment, CI/CD, IaC.

## Submit
Working codebase before the review session. Any language. GitHub repo (public or shared) or zip.
