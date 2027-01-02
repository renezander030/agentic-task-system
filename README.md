
<p align="center">
  <img src="assets/logo.png" alt="Agentic Task System" width="420" />
</p>

<p align="center"><strong>Your task manager is the best agent memory you're not using.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@reneza/ats-cli"><img src="https://img.shields.io/npm/v/@reneza/ats-cli?logo=npm&label=%40reneza%2Fats-cli&color=A855F7" alt="npm version" /></a>
  <a href="https://github.com/renezander030/agentic-task-system/actions/workflows/ci.yml"><img src="https://github.com/renezander030/agentic-task-system/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-3b82f6" alt="MIT license" /></a>
  <img src="https://img.shields.io/badge/PRs-welcome-7C5CFF" alt="PRs welcome" />
</p>

`ats` is an **MCP server and CLI that keeps AI-agent context in the task systems you already maintain** — TickTick, Taskmaster, Beads, Obsidian, Notion, GitHub, Airtable, Google, or several at once through the [composite adapter](packages/adapter-composite/). It retrieves relevant tasks, notes, decisions, and runbooks with provenance, then can write results back when the active adapter supports writes. Works with Claude Code, Claude Desktop, Cursor, and any MCP client.

**Adapter, not migration.** Your task app, repository, or vault remains authoritative. ATS maps that source into a common task contract; optional caches and vector indexes improve retrieval but never become a second record that people must edit. It is **task-first**: the task is the spine, while supporting material such as GitHub issues and Notion specs is retrieved as context behind it.

**Two layers, one CLI: tasks and a knowledge graph.** The task layer is record-based on purpose — every entry lives in one backend's projects and fields, and that backend stays authoritative. A record-based layer structurally cannot hold the other thing agents accumulate: durable knowledge **written from any source, about mixed subjects, into one space**. The knowledge-graph layer — **`ats kg`** (kg = knowledge graph) — is ATS's answer to exactly that: subject–predicate–object facts with provenance and temporal validity, proposed by agents from anywhere (a call, a task, a repo, a chat), ratified by a human, and queried in one place no matter which backend the surrounding work lives in. The built-in store is embedded and dependency-free. For a dedicated graph engine, the recommended pairing is **[Graphiti](https://github.com/getzep/graphiti) as the graph database server** and **[LadybugDB](https://github.com/LadybugDB) as the embedded graph database**: `ats kg export --cypher` emits a LadybugDB-loadable script (`--dialect neo4j|falkordb` for the server engines, re-runnable), and `ats kg export --graphiti` emits episode JSONL with the provenance record for a Graphiti ingest pipeline.

```bash
npm install -g @reneza/ats-mcp @reneza/ats-cli @reneza/ats-adapter-ticktick
ats config use ticktick
ats auth login
ats find "deployment runbook"
```

This installs three packages with Node.js and npm: `@reneza/ats-mcp` provides the `ats-mcp` server for MCP clients, `@reneza/ats-cli` the `ats` command, and the adapter connects your task app. For another app, install and select [its adapter](#available-adapters) instead of `ticktick`.

<p align="center">
  <img src="assets/demo-fusion.gif" alt="ats find — one query fused across GitHub, Notion, and TickTick, ranked by RRF" width="760" />
  <br><em>One <code>ats find</code> across <strong>GitHub + Notion + TickTick</strong>. ATS ranks the available retrieval branches with RRF and retains result provenance.</em>
</p>

## What I use today

I use **Drakt**, my custom-built replacement for TickTick, to manage all my work.

On top of Drakt, I use **Orca** for software development and always-on agents.

ATS has evolved into its successor, the **Drakt CLI**, which gives agents command-line access to my work in Drakt.

## Architecture and trust boundaries

ATS separates the authoritative record from the retrieval machinery around it:

```text
AI client or operator
        |
        | local stdio, or token-gated HTTP when self-hosted
        v
ATS CLI / MCP server
        |
        +-- Core: task contract, links, lifecycle, ledger, events
        +-- Retrieval: keyword + native + optional dense branches -> RRF
        |
        v
Adapter boundary (auth, mapping, reads, patch-style writes)
        |
        +-- TickTick / Notion / GitHub / Airtable / Google
        +-- Obsidian / Taskmaster / Beads / OKF files
        |
        +-- derived retrieval state
            corpus cache + optional Qdrant/Ollama index
```

- **The backend remains authoritative.** ATS does not ask users to edit a duplicate memory database. Writes go through the active adapter, which owns backend-specific authentication, field mapping, and deep links.
- **Retrieval state is derived, not canonical.** Core keeps a five-minute corpus cache by default. Dense retrieval is optional: adapters can provide embeddings, and the TickTick reference adapter can use Qdrant plus Ollama. Without vectors, keyword and adapter-native branches still run.
- **Credentials stay at the adapter boundary.** A composite adapter delegates authentication to each child and stores no additional cross-source credential. Its children still execute inside one ATS process; this is routing separation, not process isolation. Local stdio does not expose an MCP port. The hosted blueprint adds a bearer-token gateway, private Qdrant/Ollama services, and a separate public demo backend for the optional operator deck.
- **Core reports the failures it can see.** Retrieval branches and top-level composite corpus failures return `degraded` and `warnings`. Known omission paths inside adapter fallbacks are called out under [Tradeoffs and limits](#tradeoffs-and-limits).
- **State changes are traceable.** Results carry source provenance; `find --explain` exposes RRF contributions; writes use patch semantics, and supported writes can retain before-images for undo.

The corpus cache can contain full task records; the query log contains search text; the action ledger can contain write before-images; and Qdrant payloads can contain task text and metadata in addition to embeddings. ATS does not apply application-level encryption or runtime redaction to these copies. Scope host access, backups, retention, and deployment to the sensitivity of the underlying task systems. See [retrieval](docs/retrieval.md), [state integrity](docs/state-integrity.md), and the [deployment guide](deploy/README.md) for the exact behavior.

### Deployment choices

| Mode | Retrieval | Trust and operations boundary |
| --- | --- | --- |
| **Local stdio** | Keyword/native retrieval by default; dense retrieval only when the adapter provides it | The MCP endpoint is not network-exposed. Adapter calls may still reach their source systems; credentials and cache files stay on the machine running ATS. |
| **Composite adapter** | One combined child corpus; Core ranks keyword and unioned native-search branches, with RRF across those available branches. The composite does not currently expose child vector search. | Each child owns its auth and mapping but runs in the same ATS process. A top-level child corpus failure is reported as degraded; see the known fallback gaps below. |
| **Hosted blueprint** | Keyword/native retrieval plus private Qdrant/Ollama services | A bearer-token MCP gateway and separate optional operator-deck backend are public; Qdrant and Ollama stay on the private service network. Qdrant/Ollama have disks, while `ats-mcp` runtime files are ephemeral by default. You operate token rotation, persistence, backups, availability, and hosting cost. |

**“No migration” means no second source of truth. It does not mean zero derived storage.**

## How it compares

| Approach | Authoritative record | Additional state | Retrieval |
| --- | --- | --- | --- |
| `CLAUDE.md` / memory files | Markdown maintained for the agent | The files themselves | Whole-file or harness-specific lookup |
| Separate memory service | Agent-specific database | A corpus and ingestion path to maintain | Product-specific |
| Plain backend connector | Source task app, repository, or vault | Usually none beyond connector state | Direct fetch or backend-native search |
| **ATS** | Source task app, repository, or vault | Cache, query/action/event state; optional derived vector index | Keyword + native + optional dense retrieval, RRF, provenance, typed context |

ATS is a good fit when operational context already lives in task systems or connected work tools and agents need ranked, traceable retrieval across them. If clean Markdown is already the complete source of truth and whole-file loading stays small, a file-native workflow may be simpler.

## Task-scoped memory and session-scoped memory

Agent memory tools such as [ai-memory](https://github.com/akitaonrails/ai-memory) are **session-scoped**: hooks capture what each coding-agent session learned, and the next session (or another vendor's agent) recalls it. ATS is **task-scoped**: memory hangs on the unit of work — its notes, decisions, links and proof live on the task in the app you already use, and they stay there after every session that touched it is gone.

| | Session-scoped (ai-memory) | Task-scoped (ATS) |
| --- | --- | --- |
| Unit of memory | A session's observations, consolidated per project | One task: notes, intent, typed links, ledger |
| Written by | Hooks, automatically, as the agent works | Agents and people, on purpose, through the task app |
| Answers | "What did we learn in this codebase?" | "Where does this piece of work stand, and why?" |
| Lives in | ai-memory's store and wiki | Your task backend (TickTick, Beads, Obsidian, …) |

The two meet in `ats memory`, over the OKF v0.2 bundle format ai-memory already exports and ingests:

```bash
# ai-memory → task: append a project's decisions and gotchas to one task's notes
ai-memory export-okf --project myproject -o myproject.tar.gz
mkdir myproject && tar -xzf myproject.tar.gz -C myproject
ats memory import myproject <project> <task> --dry-run   # preview the append
ats memory import myproject <project> <task>             # add-only; a re-run adds nothing new

# task → ai-memory: hand a task's notes to the next session as a Note page
ats memory export <project> <task> --out task-bundle
cp -r task-bundle/notes <ai-memory project wiki dir>/   # its watcher ingests the page
```

Import writes through `ats update --append` with `--if-match`, so review gates, the action ledger and `ats undo` cover it. Session summaries, lint reports and pending proposals stay out unless named with `--types`.

## What you get

- **A two-way bus.** The agent reads the task fields an adapter provides; where the adapter supports writes, it writes results back where you'll see them.
- **First-fetch relevance.** Capability-driven branches — keyword and adapter-native search, plus dense retrieval when available — are RRF-fused with provenance to reduce repeated search-and-refine loops. Every `find` carries a confidence verdict from branch agreement (`--min-sources N` is the matching gate), `--project` binds it to one project, a stale corpus cache answers immediately while it refreshes in the background, and an empty exact match (`notes find`, `search`, `get`) answers with the nearest items instead of nothing.
- **Writes that survive retries and concurrency.** `update --append` / `--prepend` add to the body that is there; `--if-match <contentHash>` lands only while the body is unchanged; `create --if-absent` and `--idempotency-key` make a retried create return what the first one produced. Shared HTTP requests have deadlines and respect cancellation. Reads retry transient failures; mutations retry only explicit rate-limit rejections, so ambiguous failures do not replay a write.
- **Durable typed links.** One agent attaches a `decision` / `depends-on` / `output` / `supersedes` link; a later agent in a fresh context receives it via `ats context`. The handoff lives in the task app, not a chat log.
- **Execution context.** `ats intent` captures outcome/why/done-when; `ats lifecycle` keeps stale context from steering current work; `ats security` records scoped allow/deny decisions for cooperating clients; `ats ledger` records what an agent did and whether the task advanced; `ats promote` turns exploration into a committed goal; `ats hierarchy evaluate` checks local work still supports its parent.
- **Bounded events.** `ats events watch --json` emits deterministic `task.created/updated/completed/...` NDJSON, spooled `0600` with pending/ack recovery and stable dedup IDs. ATS only emits observations — a consumer still evaluates intent, validity, and security before acting.
- **Task graph for agents.** Tasks become structured nodes with proof, writeback, review, lifecycle, and link edges instead of free-form memory text; see [`docs/task-graph-for-agents.md`](docs/task-graph-for-agents.md).
- **A facts layer.** `ats kg` keeps durable subject–predicate–object knowledge beside the tasks: agents **propose** (one triple, or a JSONL batch with `--file`), a human **ratifies** (the only write path), and `ats kg ask` answers with deterministic lexical scoring, a confidence verdict, and full provenance — no LLM, no graph server, an append-only file that travels with `ats state export`. A gate answers before anything is staged: a duplicate is a no-op, a contradiction needs `--supersedes` or `--additive`, a fact the reviewer declined needs `--acknowledge-rejected` (exit 4); `ats kg pending` shows the reviewer what each proposal would do. Retraction and supersession close a fact's validity interval instead of deleting it, `--as-of` answers what the store believed then, `ats kg history` shows a fact's chain, `ats kg nodes` shows what the store knows about whom, `ats context` carries the facts about a task, `--semantic` adds the adapter's embedder as an opt-in dense branch, and `ats kg export` speaks LadybugDB/Kùzu, Neo4j, FalkorDB and Graphiti.
- **Session-index handoff.** Coding-agent session browsers can keep raw transcript analytics while ATS stores the durable task-linked summary; see [`docs/agent-session-index.md`](docs/agent-session-index.md).

ATS-managed execution metadata can be encoded in the task body, with typed links under `## Related` and consulted sources under `## References`. Managed helpers are designed to preserve human-authored rows and links; `update --content` replaces the complete body, so callers that add to a body use `--append` / `--prepend`, present the `contentHash` they read with `--if-match`, and verify the result. [`npm run prove:intent`](examples/intent-layer/) runs a deterministic synthetic proof of the execution-context path.

For reliable automation and freshness workflows, see [CLI reliability](docs/cli-reliability.md): scoped pagination, bounded requests, payload-bound retry/resume keys, and reviewed fact confirmations.

## Minimal adapter-neutral workflow

1. **Select and verify an adapter:** `ats config use <adapter>`, authenticate as its README describes, then run `ats doctor`.
2. **Retrieve the working set:** `ats find "deployment runbook" --json` ranks the branches available from that adapter and retains provenance.
3. **Inspect the authoritative item and its context:** `ats context <project> <task>` uses the common adapter contract and does not require an adapter-specific notes layer.
4. **Attach durable execution context:** `ats intent set <project> <task> --outcome "..." --done-when "a,b"` and `ats link add <src-project> <src-task> <dst-project> <dst-task> --type depends-on`.
5. **Verify the assembled handoff:** rerun `ats context <project> <task>` to read back linked decisions, dependencies, proof, lifecycle state, and relevant retrieval results.
6. **Write through the adapter or source app, then read back.** Keep the authoritative backend current so the next agent receives durable state rather than a chat-only handoff.

## Deploy it yourself

The optional **operator deck** is a static phone-oriented web app deployable to **Cloudflare Pages**. The supplied **Render** blueprint builds the MCP gateway/server plus private Qdrant and Ollama services.

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/renezander030/agentic-task-system)

After deploy, copy the auto-generated `ATS_MCP_TOKEN` from the **ats-mcp** service's Environment tab, point your MCP client at `https://<your-mcp-url>/mcp` with header `Authorization: Bearer <ATS_MCP_TOKEN>`, and set `TICKTICK_ACCESS_TOKEN` to read your real tasks. Prefer your own machine or a VPS? Same pieces as plain Docker containers — see [the deploy guide](deploy/README.md).

## Available adapters

Backend connectors let an agent reach Notion, GitHub, and task systems, but access alone does not provide one ranked answer to a question such as "what do I know about the auth migration?" ATS adds a common retrieval layer: the [composite adapter](packages/adapter-composite/) combines installed child corpora, namespaces their project IDs, unions supported native-search results, and lets Core rank the available branches with provenance. Each child reads its own credentials, but all configured children execute in the same ATS process.

| Adapter | Authoritative source | Retrieval or write notes |
| --- | --- | --- |
| `ticktick` | TickTick OpenAPI v1 | Keyword/native retrieval works without vectors; optional Qdrant + Ollama add dense retrieval. |
| `obsidian` | Local Markdown vault | File-native, patch-style writes preserve unknown frontmatter. Since 0.22.0, symlinks that lead outside the vault are not followed; the [adapter README](packages/adapter-obsidian/README.md#symlinks) names the limits. |
| `okf` | Open Knowledge Format Markdown bundle | Local bundle. |
| `taskmaster` | Local `.taskmaster/tasks/tasks.json` | Repository-local task state. |
| `beads` | Repository-local Beads via `bd --json` | Dependency-aware local task state. |
| `airtable` | Airtable REST API (table = project) | Adapter-scoped API access. |
| `google` | Google Sheets / Docs / Slides | Read-only. |
| `notion` | Notion databases + pages | Integration-scoped access. |
| `github` | GitHub issues + discussions | Repository-scoped access. |
| `composite` | Installed child backends | Combines child corpora, namespaces project IDs, unions native-search hits, and routes writes; it is not an independent record store and does not currently expose child embeddings. |
| `things` / `apple-notes` / `google-tasks` | — | Wishlist, not implemented. |

Per-adapter auth and mapping live in each package's README. PRs welcome — scaffold and verify against the contract:

```bash
ats adapter new linear              # writes a contract-complete skeleton
ats adapter test ./ats-adapter-linear   # pass/fail/skip per contract check
```

### Beads in each repository

Run ATS inside the repository containing `.beads`; its directory name is the default project id. To address another repository explicitly, set its root and project id for that command:

```bash
cd /path/to/my-repo
ats config use beads
export ATS_AGENT_ID=worker-a BEADS_ACTOR=worker-a
ats tasks ready --json
ats update my-repo ISSUE --claim
ats link add my-repo ISSUE my-repo PREREQUISITE --type depends-on --native --dry-run
```

Use the same worker name for `ATS_AGENT_ID` and `BEADS_ACTOR`; Beads checks the claiming actor again when a claimed issue is completed.

From another directory, use `ATS_ADAPTER=@reneza/ats-adapter-beads ATS_BEADS_ROOT=/path/to/my-repo ATS_BEADS_PROJECT_ID=my-repo ats tasks ready --json`. Ready work contributes a named RRF branch; claims and native dependency writes use the existing review gate. See the [Beads adapter guide](packages/adapter-beads/README.md) for worker identities, dependency semantics, and the real CLI proof.

## Tradeoffs and limits

- **Freshness is adapter-dependent.** Core's corpus cache has a five-minute default TTL. Backend sync behavior, pagination, and inclusion of completed work vary by adapter; ATS does not promise universal real-time reads. `ats cache sync` refreshes the cache on demand (cron-friendly) — incrementally when the adapter implements `bulkFetchDelta()`, as a full refetch otherwise.
- **Dense retrieval adds infrastructure.** Qdrant and Ollama can improve semantic recall, but they add indexing, persistence, resource, and backup work. Baseline `find` still returns keyword/native results when vectors are unavailable, although an attempted vector branch can make the response degraded; vector-only `hybrid` and `similar` operations still require that infrastructure.
- **The common contract is intentionally small.** The adapter interface defines six storage methods plus authentication lifecycle hooks, while practical write coverage, richer fields, and native search vary. Check the adapter README before assuming parity across backends.
- **Degraded results are still partial results.** ATS reports failed or timed-out Core branches, dropped corpus sources — including per-project failures inside a composite fallback fetch and TickTick project fetches — and native-search sources a backend could not read. The caller must still decide whether partial context is acceptable; `warnings` says what is missing, not whether it mattered.
- **Composite search is not semantic deduplication.** `ats dedup` is a separate analysis command. Fusion identity is namespaced per backend (`<backend>:<taskId>`), so identical raw ids from different backends stay distinct results; semantically duplicate tasks still appear separately until you link them.
- **The hosted blueprint is a reference deployment, not a managed service.** One bearer token grants the full MCP tool surface; the blueprint does not provide per-user or per-tool scopes, multi-tenant RBAC, high availability, or an SLA.
- **Hosted ATS runtime state is ephemeral by default.** The blueprint persists Qdrant and Ollama, but does not mount a disk for `ats-mcp`; its cache, query log, action ledger and undo before-images, event spool, and vector-sync metadata disappear on a restart or redeploy.
- **Events are observations, not authorization.** `ats events watch` can report task changes, but a consumer must still evaluate intent, validity, and security before taking an external action.
- **The facts layer is lexical by default and human-gated.** `ats kg ask` is deterministic keyword scoring with provenance and a confidence verdict; `--semantic` adds the active adapter's embedder as an opt-in dense branch and needs one. Nothing reaches the fact store without human ratification — a burst of agent proposals waits for review by design — and nothing that duplicates, contradicts, or repeats a declined fact reaches the review queue without saying so.
- **ATS policy is not a sandbox.** The CLI enforces the declared approval metadata — a write whose target sets `intent.approvalRequired` or lists the action in `security.approvalRequiredFor` stages into `ats review` instead of reaching the backend (`ATS_REVIEW_ALL=1` gates every write) — but this guards ATS's own write path only. `ats security check` remains an application-level decision point for cooperating clients, and nothing here intercepts shell, filesystem, network, model, or secret access outside ATS. A client calling an adapter directly bypasses the CLI gate.

## Verification and operational evidence

The [50-question synthetic recall benchmark](packages/core/bench/agent-recall.md)
compares identical memories and queries against ATS and Engram v2.2.1:

| Retrieval Path | Recall@5 |
| --- | ---: |
| ATS keyword only | 12/50 (24%) |
| ATS local dense + sparse, hybrid RRF | 47/50 (94%) |
| Engram SQLite FTS5, default `all` | 20/50 (40%) |
| Engram SQLite FTS5, `any` | 32/50 (64%) |

Engram and ATS hybrid both recalled all exact-title and terse-query targets.
This small author-written fixture tests raw natural questions over ten distinct
decision memories; it does not establish overall product superiority. The hybrid
result requires local embeddings, though it needs no vector database or hosted
model key. Dataset, raw output, failures, and reproduction steps are linked above.

- [CI](https://github.com/renezander030/agentic-task-system/actions/workflows/ci.yml) runs the full repository gate on Node 20 and 22: lint, public-claim checks, PII checks, unit tests, adapter and intent proofs, and the progress benchmark.
- The [publish-safety gate](scripts/check-no-pii.mjs) scans both the repository surface and npm package tarballs for secrets, personal paths, configured personal-data patterns, and locally configured denylist terms. It protects publication surfaces. At runtime, the composite adapter can additionally enforce per-backend trust levels with configured redaction patterns — a write routed to a `"trust": "public"` child that matches a pattern is blocked, not silently stripped (see the composite README). That screen guards ATS's own composite write path; it is not general data-loss prevention.
- [State-integrity tests and conventions](docs/state-integrity.md) cover patch-style writes, preservation of unknown fields, explicit store-to-`Task` mapping, result provenance, and explainable RRF contributions.
- [Retrieval behavior](docs/retrieval.md) documents Core's branches, the corpus cache, time budgets, graceful branch failure, usage logging, and what affects latency.

These gates verify repository behavior; they are not a production availability or security certification.

## CLI surface

```bash
# Lifecycle
ats init [adapter]                  # select an adapter and run a health check
ats config use <adapter>            # switch the active adapter
ats auth login                      # delegate login to the active adapter
ats doctor                          # inspect adapter and service health

# Retrieval  (any read command takes --json for piping to jq / agents)
ats find <query> [--explain]       # parallel + RRF + provenance + confidence verdict — DEFAULT
ats find <query> --project <id|name>   # bind retrieval to a project (--projects a,b for several)
ats find <query> --min-sources 2   # keep only results two branches agree on
ats find <query> --fresh           # refresh a stale corpus cache before answering
ats open <project> <task>          # open any adapter item by explicit ids
ats context <project> <task>       # task + valid linked/retrieved context
ats context <project> <task> --brief  # one line per related task and fact, for hooks
ats context <project> <task> --brief --max-bytes 2000  # the same within 2000 UTF-8 bytes (since 0.22.0); says when lines were left out
ats link list <project> <task>     # list portable typed links
ats hybrid <query>                 # dense+sparse retrieval when embeddings exist
ats similar <id>                   # related items when embeddings exist

# Notes-layer shortcuts (currently TickTick and Obsidian)
ats get <id-or-title> [--extract raw|json|yaml]
ats url <id-or-title>              # paste-ready note cross-reference
ats links <project> <task>         # resolve deep-links in a note body

# Authoring
ats create "<title>" [--content ..][--project <id>]
ats create <project> "<title>" --if-absent --idempotency-key <k>   # never a duplicate on retry
ats update <project> <task> [--content ..][--title ..]
ats update <project> <task> --append "- 2026-09-05: shipped" --if-match <contentHash>   # add to the body; write only if unchanged

# Agent execution context (portable across adapters)
ats intent set <project> <task> --outcome ".." --done-when "a,b"
ats promote <src-proj> <src-task> <target-proj> --outcome ".." --done-when "a,b"
ats hierarchy set <project> <task> --kind task
ats hierarchy evaluate <project> <task>
ats lifecycle set <project> <task> --status active --valid-until 2026-12-31
ats link add <src-proj> <src-task> <dst-proj> <dst-task> --type decision --dry-run --explain
ats graph <project> <task> --depth 3 --max-nodes 500
ats context <project> <task>
ats snapshot <project> <task> --depth 3 --max-nodes 500  # content-addressed context with completeness
ats history <project> <task>                   # revisions and field-level changes
ats history <project> <task> --restore <revision> --dry-run

# Facts layer (proposed by agents, ratified by you)
ats kg propose "Acme GmbH" "prefers" "invoices as PDF" --domain sales --source "call 2026-08-01"
ats kg propose "Acme GmbH" "prefers" "invoices as XML" --domain sales --supersedes <fact-id>  # replaces, in one ratification
ats kg propose --file facts.jsonl --domain sales   # one JSON object per line, every line through the gate
ats kg propose "Acme GmbH" "signed" "renewal" --source task://<project>/<task> --tier action-record
ats kg pending                                     # what each queued proposal would do to the graph
ats review approve <id> && ats kg ratify --all     # approval comes from someone other than the proposer
ats kg verify                                      # recheck every fact's source; exit 2 when one is gone or changed
ats kg ask "what does Acme prefer" --domain sales --json            # + confidence.verdict
ats kg ask "what does Acme prefer" --domain sales --as-of 2026-06-30 # what the store believed then
ats kg ask "invoices" --center "Acme GmbH" --semantic               # anchored on one entity, embedder-backed
ats kg nodes acme                                  # what the store knows about whom
ats kg history <fact-id>                           # events and supersession chain
ats kg export --cypher > facts.cypher      # load into LadybugDB / Kùzu, full provenance on every fact
ats kg export --dialect falkordb           # openCypher for FalkorDB / Neo4j, re-runnable
ats kg export --graphiti > episodes.jsonl  # Graphiti episodes with the provenance record
ats kg export --cypher --include-retracted # closed facts too, with tInvalid and who closed them

# Session memory bridge (ai-memory OKF v0.2 bundles)
ats memory import <bundle-dir> <project> <task> [--types Decision,Gotcha] [--dry-run]
ats memory export <project> <task> --out <dir>
ats ledger record <project> <task> --action release.verified --advanced true
ats ledger list --actor-kind agent --session <id>   # who acted, agent or human, in which session
ats ledger verify                                   # hash-chained ledger; prints head for --expect-head
ats security set <project> <task> --trust trusted --allow-actions read --allow-resources task:self
ats security check <project> <task> --action read --resource task:self --reason "load context"
ats events watch --json            # NDJSON observations; never launches agents

# Ops
ats create --input task.json --dry-run       # strict JSON file, or --input - for stdin
ats batch changes.jsonl --dry-run             # validate a mutation batch
ats batch changes.jsonl --journal run.jsonl   # apply and resume by stable item id
ats state doctor                              # validate local schemas and file permissions
ats state import bundle.json --force --dry-run
ats auth status --non-interactive             # bounded to 15s; override with --timeout-ms
ats tasks completed 30 --projects <id> --require-complete   # every completion in the window, paged
ats review list                 # writes staged by approvalRequired targets
ats review approve ID && ats review apply --all
ats cache sync                  # refresh the corpus cache (find also refreshes a stale one in the background)
ats cache status                # age, stale / servable / revalidating
ats bench run
ats bench score
ats bench progress --json
ats bench analyze-usage --days 7
npm run prove:intent
npm run prove:taskmaster
npm run prove:beads
npm run prove:progress
```

Reviewed task writes bind approval to the exact staged payload and check the
current task revision before applying. Only one process can claim an item.
Inspect `ats review list --all` after an interrupted apply: `applying` or `failed`
items require checking the backend before staging a fresh proposal. Older
approvals without payload digests must also be staged and approved again.

For automation that requires a complete read, use
`ats find QUERY --require-complete --fresh --json`. Stale, degraded or explicitly
incomplete results keep their JSON output and exit 2; ordinary reads preserve
their existing permissive exit behavior. Doctor supports the same strict option and bounds
each probe: `ats doctor --timeout-ms 1000 --require-complete --json`.
State import validates recognized file contents and any supplied checksums even
with `--dry-run`, before writing any file.

## Use it from any MCP client (Claude Code, Claude Desktop, Cursor, Windsurf, OpenCode)

[`@reneza/ats-mcp`](packages/mcp) exposes the active adapter as a tool set spanning retrieval, CRUD, and execution context (`find`, `get_task`, `create_task`, `set_task_intent`, `add_task_link`, `resolve_task_links`, `context_for_task`, `record_action`, `undo_write`, `poll_task_events`, and more). For Claude Code this provides persistent context between sessions without replacing the task system as the source of truth; optional caches and vector indexes remain derived retrieval state.

ATS speaks MCP over **stdio**, so any client that can launch a stdio MCP server works. Only the config file and the wrapper key differ; the binary (`ats-mcp`) and its `ATS_ADAPTER` env are the same everywhere.

| Client | Where the config lives | Wrapper key |
| --- | --- | --- |
| Claude Code | `claude mcp add` (below) | n/a |
| Claude Desktop | `claude_desktop_config.json` | `mcpServers` |
| Cursor | `~/.cursor/mcp.json` | `mcpServers` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` | `mcpServers` |
| OpenCode | `opencode.json` | `mcp` (shape differs, below) |

```bash
# Claude Code
claude mcp add ats -e ATS_ADAPTER=@reneza/ats-adapter-ticktick -- ats-mcp
```

```jsonc
// Claude Desktop / Cursor / Windsurf — identical `mcpServers` shape
{
  "mcpServers": {
    "ats": { "command": "ats-mcp", "env": { "ATS_ADAPTER": "@reneza/ats-adapter-ticktick" } }
  }
}
```

```jsonc
// OpenCode (opencode.json) — local stdio server, note `command` is an array
{
  "mcp": {
    "ats": {
      "type": "local",
      "command": ["ats-mcp"],
      "environment": { "ATS_ADAPTER": "@reneza/ats-adapter-ticktick" },
      "enabled": true
    }
  }
}
```

Install the binary and adapter on `PATH` first (`npm i -g @reneza/ats-mcp @reneza/ats-adapter-ticktick`), or use an absolute path to `ats-mcp` if your client does not inherit your shell `PATH`. The `@reneza/ats-cli` package provides the separate `ats` command.

## Conventions

- **Wiki project.** A designated project (default `Permanent Notes`) holds durable knowledge; others hold ephemeral tasks.
- **Agent-data notes** = a note whose body has a fenced ```json / ```yaml block, extracted via `ats get <title> --extract json`.
- **Cross-references** = adapter-native deep links — generate with `ats url <title>`, don't hand-write.
- Full pattern: [`docs/wiki-conventions.md`](docs/wiki-conventions.md).

## State integrity

ATS tests managed metadata rewrites for preservation of human-authored fields, requires explicit store-to-`Task` mapping, and carries result provenance (`sources`, `find --explain`). Coverage and raw-update behavior remain adapter-specific. A publication-safety gate ([`check-no-pii.mjs`](scripts/check-no-pii.mjs)) fails the build when covered personal-data patterns appear in repository or package surfaces. Full note: [`docs/state-integrity.md`](docs/state-integrity.md).

For the agent-side operating model, see [`docs/task-graph-for-agents.md`](docs/task-graph-for-agents.md): task text is the human projection, but the execution layer needs structured links, proof commands, review requirements, and writeback targets.

## Reliability in 0.23.0

- **Separate project identities.** Retrieval keeps tasks with the same ID in different projects separate, including completed history, reranking and source-agreement checks. For example, issue `1` in two repositories remains two results. A search hit with a missing project, short project ID or different letter case is reconciled with its unique corpus task; explicit conflicting projects stay separate. Delta refresh replaces a moved task by ID using every project supplied in that ID's complete delta group.

- **Distinct retrieval agreement.** Repeated hits from one named branch contribute once per task. `--min-sources 2` requires two distinct branch names, and `--explain` reports one contribution per source.

- **Stable embedding ranks.** Adapter-provided embeddings keep cosine order for very small or large finite values. Zero, empty, mismatched and non-finite vectors stay excluded from dense results.

- **Valid result counts.** Task commands require a positive safe integer for `--limit`; zero, negative, fractional and malformed counts fail before loading an adapter. Core `find` and `similar` enforce the same rule.

- **Repeatable public-write screening.** Composite redaction rules check each public create or update independently, including patterns with global (`g`) or sticky (`y`) flags.
- **Visible missing backends.** When a configured composite child cannot load, `ats find` keeps healthy results and names the missing child in its warnings with `degraded: true`. Repeated queries retain that warning until children are reloaded.
- **Claim history survives release.** After `ats tasks update PROJECT TASK --release --agent NAME` and a later claim, the generation keeps increasing. A stale client using `--generation` is refused even when it uses the same agent name. Repeated claims and releases preserve the task body byte for byte, including its whitespace and existing relationship sections.
- **Retired prerequisites keep work held.** `ats tasks ready` holds dependents of superseded or archived prerequisites even when those prerequisites are completed or fetched separately. Incoming `supersedes` links also hold completed prerequisites fetched separately. Invalid external prerequisite metadata is reported without stopping unrelated ready work. Relink work to the current prerequisite before proceeding.
- **Changed imports stay visible.** `ats memory import` compares the latest entry for a source label, page path and generated date; the CLI uses the bundle directory name as the source label. Use distinct directory names for distinct bundles sharing a path, especially undated pages. Direct callers can supply the same `{ source }` to `newAiMemoryEntries` and `entriesToNote`; without a label only path/date can distinguish bundles. Changed content, shortening and reversions append a version. Only a marker directly below an entry title counts, so a page may quote its own marker. LF, CRLF, mixed endings and trailing line/note whitespace are transport differences, including headings rendered by v0.22.0. Indentation and internal spaces remain content. Current canonical digests preserve metadata changes and avoid repeat imports after personal edits to task notes. Older digestless and raw-digest entries require a complete stored-entry text match: personal edits inside or after a legacy entry can cause one conservative extra import after upgrading, including a paragraph, checkbox, `---` rule, `####` or `##` section (with or without a blank line), or text between entries. Subsequent imports add zero. Invisible metadata in digestless imports cannot be recovered.

Project identity in retrieval compares full project IDs for equality apart from letter case. Shared beginnings are separate projects, even when one name is the complete beginning of another. Adapters returning shortened display IDs must also supply `fullProjectId`; projectless hits agree only when their task ID identifies exactly one project. The `--project` selector still accepts prefixes as a selection convenience.

Memory markers count directly below their entry title, independently of Markdown fences in pages or personal notes. Identical content already stored for the same path and generated date is reused across renamed bundle folders and moved pages. Separate bundles retain their own latest content, so changing and reverting a page remains visible. Renaming an import heading can detach its source label and cause one extra import, including for entries written by this version.

## Working on ATS

Contributions welcome — bug fixes and especially new adapters under `packages/adapter-*`.
See [CONTRIBUTING.md](CONTRIBUTING.md) for the dev setup and adapter pattern, and
[AGENTS.md](AGENTS.md) if you drive a coding agent over the repo. Working on the source,
[`pi-codegraph`](https://github.com/renezander030/pi-codegraph) gives your agent a
call-graph of the monorepo — the adapter pattern and the blast radius of a core change —
so it stops re-reading the whole tree each session.

## Releases and license

**v0.23.0** strengthens public-write screening, composite retrieval warnings, portable claims, retired prerequisites, and changed memory imports. Delta refresh and similarity candidates also retain equal IDs from different projects; the existing raw `removedIds` delta contract still removes every matching ID. Full history: [`CHANGELOG.md`](CHANGELOG.md).

MIT. See [LICENSE](LICENSE).

If ATS is useful, consider a ⭐ — it helps others find it.
