---
title: "A board agents show up on, or a memory agents query: Multica and ATS"
published: false
description: "Two answers to 'where does agent work live?': Multica gives people and coding agents one shared web board; ATS gives agents an MCP/CLI task memory over the task system you already run."
tags: ai, agents, mcp, productivity
canonical_url:
---

<!--
DRAFT ONLY. Not posted anywhere. Targets: dev.to and renezander-blog (canonical on the blog).
Sources checked 2026-12-01:
  - ATS: README.md, CHANGELOG.md (0.20.0), packages/mcp/server.js (32 MCP tools) in this repository.
  - Multica: public README at github.com/multica-ai/multica (repo About text and README, read 2026-12-01).
Every Multica statement below is taken from that README; re-read it before publishing, it moves fast.
-->

# A board agents show up on, or a memory agents query

Once you run more than one coding agent, a boring question gets loud: **where does the work live?**
Which task is next, who has it, what was decided last week, and how does the agent that starts
tomorrow in a fresh context find out?

This month one answer is trending on GitHub: [Multica](https://github.com/multica-ai/multica),
"a shared task board where people and AI coding agents work as teammates." I maintain a different
answer, [ATS (agentic-task-system)](https://github.com/renezander030/agentic-task-system), an MCP
server and CLI that keeps agent context in the task systems you already use. They solve neighbouring
problems from opposite ends, so it is worth laying them side by side.

## Multica: agents as teammates on one board

Multica's README headline is "Agents that show up on the board." You assign an issue to an agent the
way you would assign it to a person. From the README:

- **One workspace for humans and agents.** Issues, comments, projects, an inbox, roles and access
  scopes, and review gates where finished work lands in review.
- **Agents as assignees.** A daemon on your machine (a "runtime") detects the coding-agent CLIs you
  have installed (the README lists 31, among them Claude Code, Codex, Cursor Agent, Copilot CLI and
  OpenCode) and spawns them for assigned issues. Agents comment as they go and move the issue to review.
  Mentions, scheduled "Autopilots" and webhooks can also start work.
- **Its own system of record.** A Go backend on PostgreSQL, a Next.js web app, an Electron desktop app
  and a mobile app, offered as a hosted cloud, a desktop app, or self-hosted with Docker Compose or Helm.
- **Licence.** Source-available under the "Multica License": the Apache 2.0 text plus extra conditions
  on hosted services, commercial embedding and branding. Self-hosting for internal use is free.

If your team wants one place where humans watch, assign and review agent work, and you are happy to
move the work into that place, this is a coherent design. The board is the product.

## ATS: the task system you already have, made queryable

ATS starts from the opposite assumption: **your work already lives somewhere** (TickTick, Notion,
GitHub issues, an Obsidian vault, Taskmaster, Beads, Airtable, Google Sheets), and that place should
stay the source of truth. ATS adds no board and no new database for people to keep current. It is an
adapter layer plus a retrieval and coordination core that agents call directly:

- **MCP and CLI, no UI required.** `ats-mcp` exposes 32 tools over stdio (`find`, `get_task`,
  `create_task`, `update_task`, `context_for_task`, `add_task_link`, `record_action`, `undo_write`,
  `poll_task_events` and more) to Claude Code, Cursor, Claude Desktop or any MCP client. The same
  operations exist as `ats` commands with `--json` for scripts.
- **Adapter, not migration.** Each backend is one package implementing a small contract. Writes go
  back through the adapter, so the result shows up where you already look. A composite adapter queries
  several backends at once.
- **Retrieval with provenance.** `ats find` runs keyword and backend-native search (plus dense search
  when embeddings are configured), fuses them with reciprocal rank fusion, and returns where each hit
  came from, with a confidence verdict. `--explain` shows each branch's contribution.
- **Handoff that survives a fresh context.** Typed links (`depends-on`, `decision`, `output`,
  `supersedes`) are written into the task itself; the next agent reads them back with `ats context`.
- **Coordination without a server.** Since 0.20.0, `ats tasks ready` lists unblocked work on every
  adapter, computed from those links, and `ats tasks ready --claim --agent NAME --lease 30m` claims the
  next ready task in one call. A second agent is refused while the claim is live; claims carry
  generations so a stale client cannot renew or release its successor's claim.
- **Gated writes and facts.** A target can require approval, which stages the write into
  `ats review` instead of the backend. `ats kg` keeps durable facts that agents propose and a human
  ratifies.

ATS is MIT-licensed and installs with `npm install -g @reneza/ats-cli` plus one adapter package.

## Where they actually differ

| | Multica | ATS |
| --- | --- | --- |
| Primary user | People and agents on one shared board | Agents (and scripts) calling tools |
| Interface | Web, desktop and mobile apps; CLI and API | MCP server and CLI; no UI required |
| System of record | Multica's own PostgreSQL | Your existing task app, repo or vault |
| How agents get work | Assigned an issue; a local daemon spawns the CLI | The agent asks: `find`, `context`, `tasks ready --claim` |
| Memory between sessions | Issue history and comments on the board | Typed links, intent, ledger and ratified facts in the task system |
| Running it | Cloud, desktop app, or self-host (Docker/Helm, Postgres) | A local stdio process; optional hosted blueprint |
| Licence | Source-available (Apache 2.0 text plus conditions) | MIT |

The short version: **Multica pushes work to agents; ATS lets agents pull context and work.** Multica
decides which agent runs and starts it. ATS starts nothing: it answers the agent that is already
running, and leaves orchestration to whatever you use for that (your own scripts, a scheduler, or a
tool like Multica).

## Which one fits

Reach for a shared board like Multica when:

- humans assign and review most agent work and want to see it happen in one UI,
- you are starting fresh or are willing to move issues into a new tracker,
- you want the tool to spawn and supervise the coding-agent CLIs for you.

Reach for ATS when:

- the work already lives in a task app, repository or vault you do not want to migrate,
- the agent itself needs to search across that work and get ranked, sourced answers,
- several agents must coordinate (ready work, claims, leases) without another server and database,
- you want decisions and dependencies to outlive the chat that produced them.

They are not mutually exclusive. A board decides who runs; a task memory decides what that run
knows. An agent spawned from a board can still call ATS over MCP to pull the decisions and
dependencies that live in the rest of your tools.

## Limits, stated plainly

- ATS is retrieval and coordination, not a supervisor. It never launches an agent, and its policy
  checks guard its own write path only; they are not a sandbox.
- Freshness and write support vary by adapter; the common contract is deliberately small.
- Dense retrieval is optional and needs local embeddings. Without them, `find` still answers from
  keyword and native search.
- The Multica column comes from its public README on 2026-12-01; check the current README before
  relying on any detail.

## Try it

```bash
npm install -g @reneza/ats-cli @reneza/ats-adapter-github
export ATS_GITHUB_TOKEN=<a fine-grained token>
ats config use github
ats find "auth migration" --explain
claude mcp add ats -e ATS_ADAPTER=@reneza/ats-adapter-github -- ats-mcp
```

The repository is [renezander030/agentic-task-system](https://github.com/renezander030/agentic-task-system).
Adapters for new backends are welcome; `ats adapter new <name>` scaffolds one against the contract.
