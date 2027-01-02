
# Changelog

## 0.23.0

- Packed server dependencies retain Node 20 compatibility: pin the tested SDK and Node server, and constrain Hono to its compatible major.
- Retrieval compares full project IDs apart from case, keeps prefix-named projects separate, and requires adapters to supply full IDs alongside shortened display IDs. Projectless hits agree only for a unique task. Project filtering now also excludes out-of-scope hits from caller-supplied retrievers.
- Memory imports recognize title-adjacent markers regardless of fences and reuse identical path/date content across bundle folder renames. Renaming an import heading can cause one extra import.

- Keep equal task IDs from different projects separate during retrieval, completed-history inclusion and reranking.

- Count each named retrieval source once per task, so repeated hits cannot inflate scores or satisfy a multi-source agreement gate.

- Preserve cosine ranking for very small and large finite embeddings without admitting zero or invalid vectors.

- Task commands and core retrieval reject invalid result limits before reading storage or calling embeddings. Caller change: core `find` and `similar` now refuse `Infinity` and numeric strings such as `"3"`; pass a positive safe integer.

- Refresh transitive runtime and development dependencies to address the cross-spawn, Hono, Node server and glob-matching advisories. Pin `@hono/node-server` to 2.1.3 within its prior range to retain Node 20 installation support.

- Memory imports distinguish changed page content at the same path and timestamp, including shortened older pages. Only the marker immediately below an entry title counts. The latest entry for a source label, path and generated date is compared, keeping bundles with shared paths apart; the CLI uses the bundle directory name as its source label. Direct callers can pass `{ source }` to both `newAiMemoryEntries` and `entriesToNote`; use distinct labels for distinct undated bundles. Reverting content within that identity appends the reversion. LF, CRLF, mixed endings and trailing line/note whitespace are transport differences, including v0.22.0's partly unnested CRLF headings. Current digests cover invisible metadata edits and remain known after personal edits. Digestless or raw-digest entries require complete stored-text equality: personal edits anywhere in or after a legacy entry, including checkboxes, rules, sections and text between entries, can cause one conservative extra import after upgrading. Subsequent imports add zero. Legacy invisible metadata is unrecoverable.
- Delta refresh replaces a moved task by ID. Each changed ID is replaced by its complete delta group, so two projects survive when the delta supplies both. Raw `removedIds` continues to remove every matching ID. Similarity retains candidates from another project with the same ID. Retrieval reconciles missing, short and case-varied project references only when one corpus identity matches; real conflicts stay separate.

- Ready work stays held by superseded or archived prerequisites even when they are completed or fetched outside the initial corpus, including retirement through incoming supersedes links. Invalid external prerequisite metadata is reported without stopping the ready list.

- Composite retrieval names configured adapters that could not load and marks the result degraded while keeping available results.

- Portable claims keep increasing their generation after release, so stale clients cannot renew or release a later claim. Claim and release updates preserve the task body byte for byte without adding blank lines.

- Public composite writes apply global and sticky screening rules independently on every attempt.

## 0.22.0 - Obsidian symlink checks and a size limit for compact context

- **Install steps that include the MCP server.** The README install commands now name every package they need: `@reneza/ats-mcp` for the `ats-mcp` server, `@reneza/ats-cli` for the `ats` command, and the adapter for your task app.
- **Missing-adapter message.** Starting `ats-mcp` without its selected adapter prints one line that names the package and the command to install it. Errors inside an installed adapter keep their original details.
- **Doctor deadlines.** `ats doctor --timeout-ms` limits only the checks against your task app. Loading the adapter has its own four-second limit, so a short timeout no longer reports a slow start as a broken adapter.
- **Obsidian links out of the vault are not followed.** The Obsidian adapter refuses to read or update a note through a symlink that leads outside the vault, or whose target is missing, and to create a note in a folder reached that way. Links to places inside the vault keep working, and the vault folder itself may be a link. A note is checked after it is opened. Limits remain when another program moves or swaps files during an operation: an empty file or folder can be left outside the vault, and a note moved out after its check is still read or written at its new place. macOS and Windows have further limits; the adapter README describes them.
- **New Obsidian notes never replace a file.** If the title is already taken, also by a link or by a note that appears at the same moment, the new note gets the next free name.
- **Size limit for compact context.** `ats context PROJECT TASK --brief --max-bytes N` keeps the text index within N bytes (plain digits, at least 64), for session-start hooks with a fixed budget. Lines are kept whole, and the last line says when context was left out. With `--require-complete`, incomplete compact context now exits with status 2.

## 0.21.1 - The installed ats-mcp command starts the server

- **`ats-mcp` starts when run as an installed command.** The server compared its own path with the path it was started from without resolving symlinks, so `ats-mcp` and `npx @reneza/ats-mcp` (npm's bin link, the command the MCP client configs in the README use) exited at once without serving. The started path is now resolved to its real file first. A test starts the server through a symlink and runs the MCP handshake and tool listing.

## 0.21.0 - ai-memory bridge and a retrieval regression pack

- **ai-memory bridge.** `ats memory import BUNDLE PROJECT TASK` appends the concept pages of an unpacked ai-memory OKF v0.2 export (decisions, gotchas, procedures, notes) to one task's notes through `update --append --if-match`; a re-run adds only pages that are new or changed. `ats memory export PROJECT TASK --out DIR` writes the task as an OKF v0.2 bundle ai-memory ingests. The README explains task-scoped memory (ATS) next to session-scoped memory (ai-memory).
- **Retrieval regression pack.** `packages/core/bench/xerj-recall.js` runs the frozen agent-recall fixture through ATS `find()` and an external agent-memory MCP server and scores Recall@1/5/10, MRR@10 and latency, as a reusable regression check for hybrid RRF retrieval.

## 0.20.0 - Ready work and claims on every adapter

- **Ready work on every adapter.** `ats tasks ready` now answers on adapters without a dependency engine of their own (TickTick, Notion, Obsidian, OKF, GitHub, Airtable, Google), computed from the ATS links in task bodies: a task waits on its `depends-on` targets and on every task that `blocks` it. `--held` lists each held task with its reasons; `--links` forces this view on Beads. Results carry `complete` and honor `--require-complete`.
- **Held parents hold their children.** A task whose parent is held by its own dependencies is held too, with the parent named, down the whole hierarchy. An open parent alone holds nothing.
- **Superseded dependencies hold their dependents.** A dependency that was superseded or archived holds the tasks waiting on it, naming the replacement, until they are linked to it, so no agent builds on a retired plan.
- **Dependency cycles are refused.** `ats link add` with `depends-on`, `blocks` or `parent`, and `ats hierarchy set --parent-*`, refuse a link that would make tasks wait on each other forever, name the loop, and write nothing.
- **Portable claims.** `ats tasks update --claim --agent NAME` works on every adapter: the claim is stored in the task's frontmatter, written only on the body it was decided on, read back, recorded in the ledger, and passes the same approval gate as other writes. A second agent is refused with exit 3 while the claim is live. Beads keeps its native claim.
- **Claim leases.** `--lease 30m` gives a claim an expiry; an expired claim can be taken over by another agent with the next generation, and the previous holder is reported.
- **Claim generations.** Every new claim increments its generation. `--renew` and `--release` with `--generation N` are refused (exit 3) once the claim has moved on, so a stale client cannot extend or drop its successor's claim.
- **Claim the next ready task.** Ready work leaves out tasks another agent holds a live claim on (your own stay listed), and `ats tasks ready --claim --agent NAME [--lease D]` claims the first ready task in one call, moving on to the next when another agent wins it first.
- **Typed links read back on every adapter.** A link to an Obsidian, GitHub, Notion, Airtable or Google task is read back with its ids, so graph, context, ready work and link removal see it. When the adapter's deep link does not carry the ids, the Related line records them as the link's title (`[Title](url "ats:project/task")`); TickTick lines are unchanged.
- **Duplicate detection in every script.** `ats dedup` compares words of every script: identical Japanese or near-identical Greek titles now cluster, and different German words no longer match on their ASCII fragments.

## 0.19.1 - Retrieval integrity and source verification

- Validate optional reranker results as a permutation of the candidate pool. Invalid results fall back to fused order with a degraded warning; ranking cannot replace candidate content or provenance.
- Preserve non-ASCII letters, numbers and combining marks in sparse retrieval and built-in reranking.
- Treat task-source DNS, cancellation, authentication and non-missing HTTP failures as unverifiable rather than deleted, avoiding unwarranted stale-source retraction proposals.

## 0.19.0 - Safe short ids and an agent-safe command line

- **Ambiguous short ids are refused.** A TickTick task or project id prefix that matches more than one id is refused with the matching ids listed, instead of resolving to whichever came first. A prefix that is unique inside the named project still resolves there.
- **Unknown subcommands fail.** `ats tasks|kg|review|projects|state|auth|adapter|notes <unknown>` exits 1 with a message on stderr instead of printing help and exiting 0. The bare command still prints its help.
- **Usage errors in JSON.** With `--format json`, a missing argument leaves through the standard error envelope (`ok: false`, `kind: validation`); text mode keeps the plain usage line and exit 1.
- **Unknown options are reported.** An option the CLI does not know is named on stderr with the closest known option (`--reminders` → `--reminder`); the command still runs.
- **Numeric priorities.** The TickTick adapter accepts its own levels 0, 1, 3 and 5 as numbers or digit strings, as structured input sends them; other numbers are refused with the valid levels.
- **One-line text rows.** Line breaks and tabs in titles, project names and tags no longer break text-mode rows, and terminal control characters are dropped.
- **`ats context --brief`.** A short text index of a task's context: one line per related task and fact, titles only, untrusted items marked, for session-start hooks and other small budgets.
- **Repeat rules.** `ats tasks create|update --repeat <RRULE|none>` sets or clears a task's repeat rule on adapters that declare it (TickTick); other adapters refuse the write instead of dropping the field. Adapters list such optional fields in `taskFields`.
- **Dependency maintenance.** The MCP transport resolves the patched `@hono/node-server` 2.x and the lockfile the patched releases of the other flagged packages; `npm audit` reports no findings.
- **Tidy-up.** Eight behavior-preserving refactors: one token request for TickTick OAuth, one cache loader, one locked review-queue write, one write pipeline for complete and delete, one task read and write path, one agent identity, and one schedule-field mapping for TickTick create and update.

## 0.18.0 - Complete listings, accountable writes and verifiable facts

Released 2026-10-08.

- **Complete completed-task listings.** `ats tasks completed [DAYS]` pages through the completion window past the backend's per-call limit, deduplicates boundary entries, and reports `pages` and `complete`; a listing that stops at its page budget warns and fails `--require-complete`.
- **Actor on every write.** Ledger records carry `actor: { id, kind, session? }` for agents, humans and unattributed callers. A global `--agent` names the acting agent for one invocation; `ATS_ACTOR_KIND` and `ATS_SESSION_ID` are honored, and `ats ledger list` filters by `--actor-kind` and `--session`.
- **Fact source verification.** `ats kg verify` rechecks every active fact's source against the system that holds it — task references through the adapter, files on disk, URLs with `--network` — and reports `verified`, `changed`, `stale` or `unverifiable`. Stale or changed sources exit 2; `--propose-retract` stages reviewed retractions.
- **Lossless body normalization.** The Goal+Log normalizer keeps every word it receives; a body it cannot restructure without loss is written verbatim with a warning naming the words, and one-line bodies of literal `\n` sequences get a hint to pass real line breaks.
- **Review separation of duties.** Approvals come from an identity other than the one that staged the item (exit 4 otherwise); `ATS_REVIEW_REQUIRE_HUMAN=1` also requires a human approver. Items record the staging and deciding actor, and `review approve|reject` accept `--note`.
- **Provenance policy for facts.** `kg propose --require-source any|checkable`, or `ATS_KG_REQUIRE_SOURCE` with optional `ATS_KG_REQUIRE_SOURCE_DOMAINS`, refuses unsourced proposals with verdict `unsourced` and exit 4, per line in batches too.
- **Lossless frontmatter updates.** Obsidian and OKF updates rewrite only the keys they change; block lists, nested maps, comments, key case and unknown keys stay byte for byte.
- **Hash-chained action ledger.** Each record carries `prevHash`; `ats ledger verify` checks the chain, names breaks by line, exits 2, and prints a `head` hash that `--expect-head` compares.
- **Ratification tiers.** `kg propose --tier source-fact|action-record|statement|belief` records the kind of claim; `kg pending` counts and filters by tier, and ratified facts and exports keep it.
- **Dependency maintenance.** The lockfile resolves the patched proxy-addr release; `npm audit` reports no findings.
- **Release preparation.** Document batching pending consumer changes before review and merging repository-only maintenance without publishing unchanged packages.
- **Beads worker setup.** Document matching ATS and Beads actor identities for claiming and completing owned issues.
- **Cache refresh validation.** Wait for the refreshed corpus and lease cleanup together in the stale-cache CLI proof, preserving the bounded deadline and final cleanup assertion.

## 0.17.0 - Beads ready work, atomic claims and native dependencies

Released 2026-10-03.

- **Ready retrieval.** `ats tasks ready` lists blocker-aware ready work through Beads. Matching ready issues add a scoped `ready` branch to RRF search; failures retain healthy results and report degradation. Project-name scopes also retain native results whose project id was resolved from the corpus.
- **Explicit claims.** `ats update PROJECT ISSUE --claim --agent NAME` delegates to an atomic Beads claim, verifies the owner, and supports same-actor retries. Claims honor review requirements and cannot be combined with field patches.
- **Native dependencies.** `ats link add|remove --type depends-on --native` writes native Beads blocking edges with previews, approval gates, target revision checks and readback. Different native relationship types are preserved, and Beads cycle checks remain enabled. Claims and native edges are audited without task-body restore snapshots, so generic undo refuses them.
- **Named undo.** `ats undo ACTION_ID` restores the requested action, including an older revision, and refuses unknown ids instead of selecting the latest write.
- **Real CLI validation.** The Beads proof now exercises an official CLI and disposable embedded Dolt database, including competing claims, approval application, source changes during review, dependency preservation and write conformance. CI pins Beads 1.3.1 with SHA-256 verification on Node 20 and 22. The offline fixture proof remains available as `prove:beads:synthetic`.
- **Dependency maintenance.** Refresh compatible dependency versions to resolve seven npm audit findings while keeping the Hono Node adapter on its major-1 line.
- **Documentation.** Correct the 0.16.0 release date, completed refactor checklist and available adapter descriptions; document per-repository Beads setup.

## 0.16.0 - Complete source reads, safe retries and fact freshness

Released 2026-10-03.

- **Scoped native search.** GitHub and Notion search follow result pages and retain configured repository/database scope. GitHub's 1000-match cap, server incompleteness, and missing/repeated Notion cursors become explicit search warnings.
- **HTTP deadlines and cancellation.** Shared HTTP requests use a 30-second deadline through retries and response-body consumption (`ATS_HTTP_TIMEOUT_MS`). Caller cancellation stops retry waits and prevents another attempt.
- **Per-project corpus failures.** GitHub and Notion keep healthy project records when another project fails, with source warnings that propagate through retrieval. Partial corpora remain uncached.
- **Reviewed fact freshness.** `ats kg stale --days N` lists active facts due for review. `ats kg confirm FACT --source REF` stages new evidence for approval; ratification appends a confirmation without changing original validity or provenance.
- **Safe mutation retries.** Reads retain transient retry behavior. Mutating requests retry only explicit rate-limit rejections; ambiguous network and gateway failures return without replay. Adapter read-only POST requests can opt in to safe retries. Long server reset times return the rejection instead of retrying too early.
- **Fact ratification integrity.** Fact writes verify the approved payload, serialize store checks with the append, recheck conflicts, and deduplicate repeated ratification by proposal id. CLI ratification claims the approved review item before writing.
- **Bound create keys.** Idempotency keys bind the effective request to its source configuration and acquire a durable claim before writing, including reviewed creates. Changed bindings, concurrent attempts and uncertain outcomes fail closed.
- **Bound batch resumes.** Journals bind each item to its payload and source, record an applying claim before execution, and skip only matching completed operations. Changed, interrupted, failed or legacy unbound entries require inspection. Dry runs preserve journal bytes.
- **Source fact dates.** `kg propose --valid-at ISO --learned-at ISO` records when a fact happened and when it was learned separately from ratification. JSONL accepts `validAt`/`learnedAt`; timestamps normalize to UTC and future/planned dates are refused. Cypher and Graphiti exports retain both times.


## 0.15.0 - Reviewed writes and CLI state integrity

Released 2026-10-02.

- **Restore preflight.** State exports carry per-file SHA-256 checksums. Import validates all recognized files, JSON/JSONL shapes, schema versions and supplied checksums before its first write; dry-run performs the same validation. Valid older bundles remain compatible.
- **Reviewed target checks.** Staged task writes capture a revision of the target's logical fields. Apply re-reads the target and refuses changed or unreadable state with exit 3, including title, body, tags, status and relationships. The check is optimistic: backend writes without native conditional-update support can still race after the read.
- **Exclusive review apply.** One process durably claims an approved task write before calling its adapter. Other apply processes cannot execute that item. A crashed claim stays `applying`; an uncertain failure stays `failed`, requiring backend inspection and a fresh proposal instead of automatic retry.
- **Argument contracts.** Known boolean flags preserve following positionals, `--flag=false` stays false, `--` preserves literal flag-shaped arguments, and known value flags reject missing values through the JSON error contract.
- **Approval payload binding.** Approval records a digest of the staged kind and payload. Modified payloads and older approvals without a digest cannot apply; stage and approve a fresh proposal.
- **Bounded diagnostics.** Doctor bounds import, auth, adapter-cache, vector and full retrieval probes with `--timeout-ms` (4 seconds per probe by default). Degraded retrieval reports warnings; timed-out commands flush their diagnostic document before exiting.
- **Strict read option.** `--require-complete` returns exit 2 for stale, degraded or explicitly incomplete read results while preserving stdout. Doctor uses the same option for warning-only reports; hard diagnostic failures remain exit 1. `--fresh` and `--no-cache` bypass corpus cache reads.
- **Source-scoped corpus cache.** The CLI tags its corpus cache with a digest of adapter identity, working directory and source configuration. Fresh, stale and delta paths reject other scopes. An untagged cache refreshes once; custom adapters can set `ATS_CACHE_NAMESPACE` for additional source identity.
- **Lock ownership.** State locks record PID and host. Age alone cannot reclaim a living local owner, and a holder's cleanup preserves a replacement lock. Old metadata-free locks retain stale recovery.


## 0.14.0 - Versioned context and reliable automation contracts

Released 2026-09-17.

- **Version-addressed task history.** Every CLI write now records a compact post-write snapshot and deterministic revision beside the existing before-image. `ats history PROJECT TASK` renders field-level changes; `--restore REVISION` reuses the guarded undo path, and `--dry-run` shows the restoration plan without touching the backend.
- **Previewable, verifiable mutations.** Task create, update, complete, and delete accept `--dry-run`; applied writes return a receipt with the operation, target, requested and observed state, ledger action, revision, and verification result. Existing task fields remain at the top level, so scripts written against earlier responses keep working.
- **State compatibility checks.** `ats state doctor` validates every known JSON/JSONL store, reports schema mismatches and overly broad file permissions, and performs no writes. `ats state import --dry-run` reports the exact local files it would create or replace. Core cache and usage paths now consistently honor `XDG_CONFIG_HOME`.
- **Content-addressed snapshots.** `ats snapshot PROJECT TASK` assembles the task, intent, valid context, facts, and bounded task graph into one schema-versioned document. Its SHA-256 revision excludes capture time, so unchanged state has the same address, and `completeness` names truncation, unresolved links, metadata errors, and degraded retrieval.
- **Explainable relationship writes.** `ats link add|remove --dry-run --explain` exposes the stable source, target, relationship type, reason, and whether the operation changes state before it writes. Applied link writes carry the same mutation receipt as task writes.
- **Resumable mutation batches.** `ats batch FILE|-` accepts JSON arrays or JSONL for create, update, complete, delete, and link operations. Stable item ids, per-item results, partial-failure exit 5, `--dry-run`, and an append-only `--journal` make interrupted batches safe to inspect and resume.
- **Bounded noninteractive authentication.** Every auth operation forwards a noninteractive contract to the active adapter. `--non-interactive` supplies a 15-second default deadline, while `--timeout-ms` sets an explicit one; a timeout returns a stable machine-readable error and exit 6 instead of hanging an agent process.
- **Bounded graph traversal.** `ats graph` and `ats snapshot` validate depth, cap traversal with `--max-nodes`, and report `complete`, `truncated`, and omitted edges. Callers can distinguish a whole dependency view from a deliberately bounded one.
- **Strict structured input and typed failures.** `ats create|update --input FILE|-` accepts one allowlisted JSON object, rejects unknown fields, and lets explicit CLI arguments override file values. JSON-mode failures use stable validation, precondition, authentication, timeout, transport, and internal categories with retryability and documented exit codes.

## 0.13.0 - Facts layer: proposal gate, supersession, point-in-time asks, entity view, semantic ask; work streams

Released 2026-09-13.

- **A gate in front of every proposal.** `ats kg propose` checks the triple against the store and the review queue before staging: a duplicate of an active or already-queued fact is a no-op (`staged: false`, exit 0); a contradiction — same subject and predicate, another object — is refused unless `--supersedes <id>` names the fact it replaces or `--additive` declares a multi-valued predicate; a triple the reviewer already declined is refused until `--acknowledge-rejected <id>` names that decision. A refusal prints the report and exits 4, an exit code an agent can branch on next to 3 for a failed `--if-match`. Matching is normalized (case, whitespace, trailing punctuation) and scoped to the domain.
- **Supersession.** A proposal with `--supersedes` closes the old fact and adds its replacement in one ratification, written as one append: the old fact reads `superseded` with `supersededBy`, the new one carries `supersedes`. A closed fact is never closed twice — retracting or superseding a fact that is already retracted or superseded is refused at proposal time and again at ratification, so two retractions staged before either lands cannot move the first closing time. `ats kg stats` counts `superseded` beside `retracted`.
- **Point-in-time asks and history.** `ats kg ask … --as-of DATE` and `ats kg facts --as-of DATE` answer from the validity intervals — what the store believed at that instant, closed facts included; a bare date means the end of that day. `ats kg history FACT_ID` lists the events that touched a fact and its supersession chain in both directions.
- **Facts inside `ats context`.** The context bundle carries `facts`: those proposed from the task (`ats kg propose … --task P/T`) as `linked`, then the best lexical matches on the task's title and intent as `related`, each with provenance. `--no-facts` leaves the layer out; `--facts-limit` and `--domain` scope it.
- **Batch proposals.** `ats kg propose --file FILE` (or `--file -` for stdin) reads one JSON object per line — `{subject, predicate, object, domain?, source?, confidence?, task?, supersedes?, additive?, acknowledgeRejected?}` — and stages every line on its own through the gate: bad lines are named, in-batch duplicates are no-ops, and `--domain` / `--source` / `--confidence` fill what a line does not carry. The report exits 0 when every line staged or was already known, 4 when any line was refused or unreadable.
- **Export dialects and Graphiti episodes.** `ats kg export --dialect ladybug|kuzu|neo4j|falkordb`: the embedded engines keep the typed DDL; Neo4j and FalkorDB get openCypher with an index on `Entity.name`, entities MERGEd by name and every fact MERGEd by id with its properties SET, so the same script runs again after facts close or arrive. `ats kg export --graphiti` emits episode JSONL — `name`, `content` (the fact as a sentence; a closed fact says so), `source`, `source_description` (the provenance record), `reference_time`, `group_id`, `uuid`, validity — ready for `add_episode_bulk`. Every export now carries `supersedes` / `supersededBy`.
- **The reviewer's view: `ats kg pending`.** Every fact proposal not yet in the store (pending, or approved and not ratified), grouped by domain, with what ratifying it would do (`add`, `add, superseding <id>`, `add (additional value)`, `retract <id>`) and a verdict against the store as it is now: `clear`, `duplicate` (its twin got ratified meanwhile), `contradiction`, `rejected`, or `stale` (the fact it retracts or supersedes is already closed).
- **A confidence verdict on every ask, and `--semantic`.** `ats kg ask` returns `confidence: { verdict, reason, coverage }` — `strong`, `moderate`, `weak`, `none` — read from how much of the question the top fact carries. `--semantic` (or `ATS_KG_ASK_SEMANTIC=1`; `--lexical` overrides) adds a dense branch over the same facts through the active adapter's embedder — the contract's `embeddings(texts)`, or the TickTick adapter's Ollama client behind `__ext.embedding` — fused with the lexical branch by reciprocal rank fusion, with `confidence` read from branch agreement the way `find` does. Fact vectors are cached per embedder (`kg-vectors.json`, `ATS_KG_VECTORS`), so a repeat ask embeds only the question; a failing embedder degrades the ask to the lexical branch and says so (`degraded`, `branches`). Lexical stays the default.
- **An entity view.** `ats kg nodes [QUERY]` lists the subjects and objects the store knows with how much it knows about each — fact count, which side, domains, predicates — most-known first; spellings that normalize alike are one entity. `ats kg facts --entity NAME` reads both directions, and `ats kg ask … --center NAME` anchors an answer on one entity.
- **Work streams: `ats workstream`.** One parent task plus two or three sub-tasks, each carrying a review date and a named verification, behind a gate that opens only once every item has a recorded PASS with evidence — what reaches a human is small, scannable, dated, and already verified. It stores nothing of its own: membership is real sub-tasks, outcome and done-when are `intent` metadata, the verification log is the action ledger, the review date is the task due date, so `ats intent get`, `ats hierarchy get`, `ats ledger list` and `ats undo` read a work stream as an ordinary task graph. `ats workstream template | lint | create | verify | ready` (`lint` exits 2 until the spec is clean; `ready` exits 0 once every item passed). Adapter capabilities behind it, all additive: `tasks create --parent <id>` creates a real nested sub-task; `tasks get|update --live` bypasses the local cache and drops the cached merge base on update; `tasks create|update --raw` is the per-call form of `format-skip`; the TickTick mapping surfaces `parentId` and `childIds`; vector sync honors an injected embedder; highlight colour follows gate state (cyan outcome, yellow review date, green verified, red failed).

## 0.12.0 - Retry policy, stale-while-revalidate, scoped find, safe writes

Released 2026-09-05.

- **One retry policy for every adapter's HTTP path.** A 429, a gateway 5xx, a 500 whose body names a query or rate limit (TickTick's `exceed_query_limit`), a 403 carrying `Retry-After` or an exhausted rate-limit window (GitHub), and dropped connections are retried with jittered exponential backoff that honors `Retry-After` and `x-ratelimit-reset`. TickTick, Notion, GitHub, Airtable and Google ride the same `@reneza/ats-core/retry`; a plain 4xx returns on the first attempt. Knobs: `ATS_HTTP_RETRIES` (3; 0 disables), `ATS_HTTP_RETRY_BASE_MS`, `ATS_HTTP_RETRY_MAX_MS`.
- **Stale-while-revalidate corpus cache.** Past the 5-minute TTL, `find` answers immediately from the stale copy — the result says `corpus.stale: true, revalidating: true` — while a detached `ats cache sync` refreshes the cache for the next call. One refresh lease at a time; concurrent calls share it. `ATS_CORPUS_STALE_MAX_MS` (24h) is the ceiling past which a read refreshes first; `ats find … --fresh` always refreshes first. `ats cache status` and `ats doctor` show stale / servable / revalidating. The TickTick adapter gains `bulkFetch()` in retrieval shape, so `ats cache sync`, `find`, `dedup` and `garden` all read the same cache.
- **Scoped retrieval: `ats find … --project <id|name>` / `--projects a,b`.** The corpus is filtered before any branch runs and branches that reach past it (hybrid, native search) are filtered on the way back. A project may be its full id, short id, composite `backend:id`, or name (leading decorations ignored); a partial name resolves when it names exactly one project, and several matches come back as `scope.candidates`. The result carries `scope: { projects, matched, of }`.
- **A confidence verdict on every `find`.** `confidence: { verdict, reason, branchesRun, topAgreement }` reads branch agreement on the top hit: `strong` (two or more branches agree, or the title is the query), `weak` (several ran, one found it), `moderate` (one branch ran), `none`. `--min-sources N` is the matching precision gate. The verdict lands in the usage log and the `ats agent-setup` policy block tells agents to read it before acting.
- **Additive updates and compare-and-swap.** `ats update … --append "…"` / `--prepend "…"` add to the body that is there; `--if-match <hash>` lands the write only while the body still carries that `contentHash` (exit 3 otherwise, with the current hash in the message). `ats get` and `ats update` return `contentHash`; a staged compare-and-swap write is re-verified at apply time. The argument parser binds values that begin with a dash when they are not flag-shaped (`--append "- 2026-09-05: shipped"`) and accepts `--key=value`.
- **Idempotent creates.** `ats create … --if-absent` returns the active task that already carries the title in the project instead of creating another; `--idempotency-key <k>` records what the first call produced — a task, or a staged review item — and a repeat with the same key replays it. Keys age out after `ATS_IDEMPOTENCY_TTL_MS` (7 days).
- **One review gate for every write surface.** `guardWrite` in `@reneza/ats-core` is the enforcement of `intent.approvalRequired`, `security.approvalRequiredFor` and `ATS_REVIEW_ALL`; the CLI and the MCP server's `create_task` / `update_task` both stage through it, so a gated target holds whichever surface an agent uses.
- **Zero-result recovery.** An empty `ats notes find` answers `{ query, count: 0, notes: [], suggestions, hint }` with the nearest items from the fused find; an empty `ats tasks search` carries the same `suggestions`; a missed `ats get` names the nearest items in its error. A hit keeps its shape.
- **Full provenance in `ats kg export --cypher`.** Every `FACT` relationship carries status, `tValid` / `tInvalid`, confidence, source, proposer, proposal id, ratifier and ratification time, task reference, and — for retracted facts — who retracted it and why. `--include-retracted` adds the closed facts, so the script is a complete record of what the store believed and when.

## 0.11.0 - Facts layer, reviewed writes, delta sync, no silently dropped sources

Released 2026-08-22.

- **A facts layer: `ats kg`.** Durable subject–predicate–object knowledge beside the tasks, in an embedded append-only log (no graph server). Agents **propose** facts and retractions; a human **ratifies** — the only write path — and every fact carries proposer, ratifier, source, and temporal validity. `ats kg ask` answers with deterministic lexical scoring plus provenance (zero LLM); retraction closes a fact's validity interval instead of deleting it, so "what did we believe then" stays answerable. `ats kg export --cypher` emits a load script for embedded graph engines (LadybugDB/Kùzu dialect); the store travels with `ats state export`. Recommended pairing for dedicated graph engines, stated in the README: Graphiti as the graph database server, LadybugDB as the embedded graph database.
- **Reviewed writes: `approvalRequired` is now enforced.** A write whose target task declares `intent.approvalRequired` — or lists the action (or generic `write`) in `security.approvalRequiredFor` — stages into a review queue instead of reaching the backend; `ATS_REVIEW_ALL=1` gates every write, including creates. `ats review list/show/approve/reject/apply` runs the queue; applied writes go through the normal adapter path with the approver recorded in the action ledger, so they stay undoable. A failed apply keeps the item approved with its error — never silently lost.
- **No silently dropped sources.** The remaining paths where a failed source could vanish without reaching `warnings` now surface: per-project failures inside the composite fallback fetch, a composite child whose native search errors, and TickTick project fetches in the adapter's own corpus loader, search, hybrid keyword pool, and vector sync. The TickTick loader also stops caching a known-partial corpus — previously it cached whatever survived and served the subset as complete for the whole TTL.
- **Composite fusion identity is namespaced.** Task ids from composite children are prefixed `<backend>:<taskId>` like project ids, so two backends emitting the same raw id can no longer merge into one fused result. Routing accepts both namespaced and raw ids; ids copied from `find` output resolve unchanged.
- **`ats cache sync` works for every adapter.** Previously it errored unless the adapter shipped its own cache extension, while `doctor` could report the corpus cache stale with no way to refresh it. The cache subcommands now fall back to Core's corpus cache (status/sync/clear, cron-friendly), and Core gains an optional `bulkFetchDelta({cursor, since})` adapter hook: changed tasks apply as whole-item replacements over the prior corpus — never a field merge — with the adapter's cursor persisted for the next round. Backends without a changes API keep the full-refresh path.
- **Completed-task history in retrieval.** The adapter contract gains optional `listCompletedTasks()`; `ats find --include-completed` appends completed items per query (never into the shared cache), each carrying `status: 'completed'`. TickTick maps its existing completed-tasks support onto the contract; the composite unions children and names the ones that cannot answer; an adapter without the method degrades the result with an explicit warning instead of silently answering from active tasks only.
- **Safe under concurrent agents.** A shared lock/atomic-write module now guards every state file: the corpus cache is replaced atomically under a lock (a torn cache was previously possible), the action ledger appends under a lock (before-image lines can exceed the size the OS appends atomically), and the whole undo critical section holds the ledger lock so two concurrent undos of the same action can never double-apply against the backend.
- **Trust boundaries between backends.** Composite children can be marked `"trust": "public"`; a write routed to a public child is screened against configured redaction patterns and blocked with the matching rule named — never silently stripped — so content picked up from a private backend cannot flow into a public one through ATS unnoticed. Invalid patterns fail loudly at config load.
- **Portable state: `ats state export|import`.** The ledger, undo before-images, review queue, event checkpoint and spool, usage log, caches, and index metadata bundle into one JSON document and restore elsewhere. Credentials are never bundled (whitelist), and import writes only to the local known state paths — a crafted bundle cannot redirect a write. Also the persistence answer for ephemeral hosted deployments.
- **Hygiene that acts, carefully.** `ats dedup apply` turns a detected duplicate cluster into typed links (`supersedes`/`conflicts-with`) and optionally closes the duplicates — through the normal write path, so everything is ledgered, undoable, and review-gated. `ats garden` sweeps for active tasks untouched past a threshold and prints a per-task archive command; detection only, by design.
- **One-command agent onboarding.** `ats agent-setup` emits the CLAUDE.md/AGENTS.md policy block for the current install — active adapter, retrieval-first discipline with degraded-result honesty, the review-gate stop rule, and the facts-layer propose-not-write rule — generated from live configuration so it always matches the machine it runs on.
- **Vector backfill drains itself.** `ats sync vector --all` loops rounds of the per-run embedding cap until the backfill is exhausted, stopping on any round without forward progress; a sync that had to skip unreadable projects now says so in its report.

## 0.10.1 - Qdrant API-key authentication

Released 2026-08-20.

- **Key-protected Qdrant.** The TickTick adapter sends an `api-key` header when `QDRANT_API_KEY` is set, so a Qdrant started with `QDRANT__SERVICE__API_KEY` — which answers `401` on every path except `/` — is usable rather than apparently absent. The header is scoped to the Qdrant base URL on purpose: the same HTTP helper also calls Ollama, which must never receive the key. With the variable unset, behaviour is unchanged.
- **Health checks name the real fault.** `checkHealth` now separates a `401`/`403` refusal from an unreachable service and points at `QDRANT_API_KEY` instead of reporting `Qdrant not reachable` for a service that is up and simply refusing. The old message sent you hunting ports, containers and firewall rules while retrieval quietly degraded to keyword-only — every query still answering, just worse, with no error to notice.

## 0.10.0 - Degraded-retrieval transparency, reranking, usage observability, dedup, reactive auth

Released 2026-07-20.

- **Degraded-retrieval transparency.** `find` now tells the caller when a result is partial instead of silently serving a subset. A dropped corpus source (a composite child backend that errored, or a single project that failed to list) and a retrieval branch that errored or timed out roll up into a top-level `degraded` boolean plus a `warnings` list and `corpus.sourcesFailed`; a known-partial corpus is no longer cached as if it were complete. The composite adapter records which child it dropped instead of filtering it away silently.
- **Optional reranking.** `find` gains a second-stage reranker over the RRF-fused pool: `rerank: true` uses a built-in, dependency-free lexical scorer (query-term coverage with title/phrase weighting), or pass a function to plug a cross-encoder/LLM. It fuses a wider `rerankDepth` pool then trims to `limit`; a failing reranker degrades to the fused order (surfaced via `degraded`). CLI: `ats find --rerank [--rerank-depth N]`.
- **Usage observability.** Retrieval calls now log `durationMs`, and `ats usage` reports per-tool volume, empty/error/degraded rates, latency (avg + p95), re-query pairs, and top queries (`--json` for machine output, markdown otherwise). The analysis lives in one core `summarize()` shared by the CLI and the `bench/analyze-usage` renderer, so both agree by construction.
- **Duplicate / contradiction detection.** `ats dedup` scans the corpus for near-duplicate task clusters (dependency-free Jaccard over title + content + tags, transitively grouped) and flags field-level disagreements (status/priority/due) within a cluster as potential contradictions — the candidates you then link with `conflicts-with` / `supersedes`. Detection only; it never edits.
- **Reactive token refresh.** The TickTick adapter now refreshes its OAuth token and retries once on a `401` — the revoked / invalidated-early / wrong-stored-expiry cases the proactive clock-based refresh misses — then surfaces an actionable "run `ats auth login`" if the refresh does not resolve it.

## 0.9.0 - Undo, forward links, path-traversal hardening, broader MCP clients

Released 2026-07-03.

- **Reversible writes.** `ats undo [ACTION_ID]` and the `undo_write` MCP tool reverse a recorded write from a before-image the ledger now captures on every update: an updated task is restored to its prior title/body/tags/due, and a created task is deleted. Omit the id to undo the most recent undoable write. Each undo appends a compensating `action.reverted` entry, so it is itself audited and cannot be applied twice. Before-images are only stored for writes that need them, keeping the ledger lean for reads and creates.
- **Forward (dangling) links.** `add_task_link` and `ats link add` gain `--allow-missing`, which records a typed link to a task that does not exist yet. Because ATS resolves a link's target from corpus presence at read time, the link auto-resolves the moment the target is created (the graph node flips from `missing: true` to the real title). `resolve_task_links` / `ats link resolve` persists that heal by refreshing the placeholder title to the real one. Default `add_task_link` stays strict (unknown target still errors).
- **Path-traversal hardening (Obsidian adapter).** Task ids and project ids flowed into filesystem paths unconstrained, so a crafted `../`, leading `/`, or decoded `..%2f` could read or overwrite files outside the vault. Every fs access derived from user input is now constrained to the vault root via a single guard; a title alone was already safe (separators are stripped).
- **Broader MCP client coverage.** Verified stdio configuration for Cursor, Windsurf, and OpenCode alongside Claude Code and Claude Desktop, with a compatibility table and copy-paste config blocks.
- Added a live end-to-end retrieval smoke test that locks in the add→find round-trip and graceful degradation to keyword/RRF retrieval when no embedder is present (or the embedder throws).

## 0.8.1 - Minimal frontmatter

Released 2026-06-17.

- The `ats:` frontmatter now writes only fields that differ from their defaults; empty lists, `status: active`, `kind: unspecified`, `contentTrust: untrusted`, and `approvalRequired: false` are omitted. A task with no ATS metadata and only links carries no frontmatter at all — just its body and `## Related` section. Round-trip is unchanged (missing fields fill from defaults on read).

## 0.8.0 - Correct deep links and YAML frontmatter metadata

Released 2026-06-17.

- Fixed Related deep links that used a short task id and the Inbox's API id, so they did not resolve in the web app. Links are now built from the target task's canonical full ids, and the Inbox routes under its literal `inbox` slug. `removeTaskLink` resolves a short-id argument to full ids so it still matches stored links.
- Replaced the `<!-- ats:context -->` JSON machine block with OKF-style YAML frontmatter at the top of the task body, namespaced under an `ats:` key so it coexists with any other frontmatter (an OKF bundle's `title`/`tags` are preserved verbatim). A zero-dependency emitter/parser covers the shapes ATS writes. Metadata written in the previous JSON block is still read for backward compatibility and migrates to frontmatter on the next write.

## 0.7.1 - Bracket-safe Related links

Released 2026-06-17.

- Fixed a link whose target title contains brackets (e.g. `Spec [draft]`) rendering as a malformed `## Related` markdown link and silently dropping from the typed-link model. Bracket chars in the display label are softened to parens, and the parser recovers labels that already contain a stray bracket.

## 0.7.0 - Local-first trunks and human-readable task links

Released 2026-06-17.

- Capture-time trunk enrichment now reads the Trunk Catalog from the synced on-disk corpus cache first and only falls back to a live fetch when the cache is missing, stale, or does not yet contain the catalog. The common path makes no network round-trip and the canonical note remains the source of truth.
- Moved typed cross-task links out of the managed JSON block into a human-readable `## Related` deep-link section near the bottom of the task body. A person reading the task sees clickable deep links instead of opaque IDs, and the agent reads the same lines. `projectId`/`taskId` are recovered from the link URL, so the in-memory link model, graph, context, hierarchy, and event reads are unchanged. The machine block now carries only intent, lifecycle, security, and hierarchy.
- Links written in the previous format are read for backward compatibility and migrate to the `## Related` section on the next write.

## 0.6.0 - Intent hierarchy and repo-local execution adapters

Released 2026-06-15.

- Replaced the TickTick-cache adapter's legacy CLI/MCP sync delegation with direct ATS OpenAPI cache synchronization, including Inbox preservation, field-preserving atomic replacement, fail-closed project refreshes, and ATS-native vector fallback.
- Added portable task intent: outcome, rationale, completion conditions, authority, constraints, and approval gates stored in a managed task-body JSON block.
- Added typed task relationship add/remove, incoming/outgoing graph traversal, lifecycle validity, supersession handling, and provenance-preserving context assembly.
- Added an append-only action ledger with automatic CLI/MCP write auditing and explicit outcome records.
- Added default-deny scoped security policies, trust-aware approval checks, and fail-closed access-decision auditing.
- Added a deterministic, observation-only corpus-diff event stream with atomic content-free checkpoints, a durable mode-`0600` pending spool, stable event IDs, explicit consumer acknowledgement, CLI snapshot/poll/watch/pending/ack commands, and matching MCP tools.
- Added `ats bench progress`, a disclosure-safe workflow-episode scorer for advancement, context precision/recall, irrelevant tokens, blockers removed, completion criteria, reopened tasks, and human corrections.
- Added a local Taskmaster adapter with cross-tag and subtask search, globally unique references, native dependency context, field-preserving atomic writes, completion/deletion support, and a synthetic CLI proof.
- Added `ats promote` / `promote_exploration` to turn exploratory material into a committed goal, project, or task with explicit outcome and completion criteria. Promotion keeps the source in place and links it as evidence instead of copying its body.
- Added portable hierarchy roles, one explicit parent relationship, `ats hierarchy evaluate`, and MCP equivalents. Evaluation deterministically reports missing intent, invalid role ordering, unresolved parents, cycles, lifecycle failures, and active `conflicts-with` commitments.
- Added a Beads adapter that uses the official `bd --json` CLI over Beads' Dolt-backed state, maps native dependencies into ATS context, preserves Beads as the authority for writes, and includes a synthetic CLI/conformance proof.
- Adapter-native read-only links can now participate in Core graph, context, and event reads without being persisted into ATS-managed metadata.
- Added CLI commands `intent`, `promote`, `hierarchy`, `lifecycle`, `link`, `graph`, `context`, `ledger`, `security`, and `events`, plus matching MCP tools.
- Expanded the deterministic synthetic proofs across promotion, hierarchy alignment, execution context, security, auditing, durable task-event recovery, acknowledgement, Taskmaster, Beads, and workflow progress.

## 0.5.0 - TickTick parity, local cache, and secure trunk sync

Released 2026-06-13.

- Generic adapter `embeddings()` now powers Core hybrid retrieval and similarity in CLI and MCP fallbacks.
- Added working `bench`, `sync vector`, wiki-project configuration, complete command help, and local-path adapter initialization.
- Reworked `examples/ticktick/sync-trunks.sh` to use ATS instead of raw tokens, validate trunk schema, write atomically, and emit synchronization health state.
- Corrected reference-adapter write shapes, explicit field clearing, ATS-only follow-up commands, and retrieval usage logging.
- Documentation now distinguishes universal Core behavior from TickTick/Obsidian adapter-specific capabilities and avoids fixed latency claims.

## 0.4.0 — Obsidian adapter, a storage-agnostic CLI, and a publish-safety gate

The release that proves "adapter, not migration" over *plain files on disk*: an
Obsidian-vault adapter with zero retrieval code, a CLI that no longer assumes the
TickTick feature set, and a deterministic gate that makes leaking personal data
into a public package a build failure.

### Added

- **`@reneza/ats-adapter-obsidian`** — an Obsidian-vault storage adapter: point
  ATS at a folder of markdown and its supported machinery works over it — `ats find`
  (keyword + native + RRF fusion), the wiki layer (`ats get / url / links /
  open`), the conformance kit, and the MCP server — with *zero* retrieval code in
  the adapter. Folders map to projects (vault root = `.`), `.md` files to notes,
  tags come from frontmatter `tags:` + inline `#tags`, and deep links are
  `obsidian://open?vault=…&file=…`. Configure with `ATS_OBSIDIAN_VAULT` (and
  optional `ATS_OBSIDIAN_VAULT_NAME`). Proves the "adapter, not migration" thesis
  over plain files on disk — no server, no OAuth, no sync.
- **`ats open <id-or-title>`** — resolve a note/task (full id, short id, exact
  or fuzzy title) and open it in your task app via the adapter's `urlFor()` deep
  link. Pass an explicit `PROJECT_ID TASK_ID` pair to open any task; `--print`
  emits just the URL, `--json` emits `{ url, projectId, taskId, title }`. The OS
  opener is overridable with `ATS_OPEN_CMD` (e.g. `wslview` on WSL) and degrades
  to printing the link when no browser is available (headless/CI).
- **`ats find --explain`** — annotate each result with a per-branch breakdown
  (`{ source, rank, contribution }`) showing exactly why it ranked where it did:
  the RRF contribution `1/(k+rank)` from every retriever that surfaced it, which
  sum to the fused score. In core, `fuse()`/`find()` take `explain: true` and
  the result echoes the RRF constant `k`.
- **`--json` global shorthand** — alias for `--format json` on every read
  command, for piping into `jq` or agent pipelines.
- **MCP `find` gains an `explain` param** — MCP clients (Claude Desktop, Cursor,
  …) get the same per-branch rank + RRF-contribution breakdown the CLI shows.
- **Publish-safety gate (`scripts/check-no-pii.mjs`)** — a strict, deterministic
  guard against leaking personal data into a public surface. Scans the git-tracked
  files (`npm test`) and the exact `npm publish` tarball of every package (each
  package's `prepublishOnly`) for secrets, personal absolute paths, real e-mail
  addresses, and any term in an optional gitignored `scripts/.pii-denylist`
  (your real project / client / channel names). A hit fails the build — so a
  leak can't reach GitHub or npm by accident.

### Changed

- `ats find` text output now leads with corpus + per-branch timings and shows
  each result's RRF score and provenance (`via keyword+native`) by default —
  not only the bare task table.
- **CLI is now storage-agnostic.** `ats find / similar / tasks list|get|create|
  update` fall back to core's retrieval + the bare adapter contract when an
  adapter doesn't ship the rich `__ext.tasks` layer (TickTick still uses its
  embedder-backed path). `ats projects get` and `ats notes` now report a clear,
  actionable error instead of crashing on adapters that don't expose those
  capabilities. This is what lets a plain-markdown adapter (Obsidian) drive the
  full CLI.

## 0.3.0 — Storage-agnostic core, MCP server, and the adapter toolkit

The release that makes "adapter, not migration" *true* and *verifiable*.
Retrieval moved out of the TickTick adapter and into core, so any adapter — not
just TickTick — gets hybrid + RRF fan-out. On top of that: an MCP server, a
conformance kit, a scaffold, diagnostics, and shipped TypeScript types.

### Added

- **`@reneza/ats-mcp`** — a Model Context Protocol server exposing the active
  adapter to any MCP client (Claude Desktop, Cursor, …) as seven tools (`find`,
  `get_task`, `list_projects`, `create_task`, `update_task`, `similar`,
  `url_for`), backed by core's hybrid + RRF retrieval. Storage-agnostic: works
  over any adapter; embedder-backed adapters get the full dense/sparse hybrid.
- **Adapter conformance kit** — `ats adapter test [target]` (and the
  programmatic `runConformance()` in core) run an adapter through the full
  contract and report pass/fail/skip per check, including that core retrieval
  integrates over it. `--write` also exercises the create/update path.
- **Adapter scaffold** — `ats adapter new <name>` generates a contract-complete
  starter package (six stubbed methods + `package.json` + README) ready for
  `ats adapter test`.
- **`ats doctor`** — diagnoses adapter resolution, import, contract compliance,
  auth, optional capabilities, corpus-cache state, and core-retrieval
  reachability in one shot. `--format json` for machine output.
- **`ats init [adapter]`** — selects an adapter and runs a health check.
- **`ats help [command]`** and **`ats completion bash|zsh|fish`**.
- **TypeScript types** — `.d.ts` shipped for all core entry points
  (`index`, `retrieval`, `corpus-cache`, `usage-log`, `adapter-interface`,
  `conformance`), with per-subpath `exports` so editors resolve them.

### Changed

- **Retrieval extracted into `@reneza/ats-core/retrieval`.** `find`, RRF
  fusion (`rrf`/`fuse`), corpus loading, and `similar` are now generic and
  storage-agnostic — the TickTick adapter injects its store-specific bits
  (API prefetch, notes branch, embedder) as config rather than owning the
  algorithm. The adapter delegates its fan-out algorithm to Core.
- CLI help reworded to the agent-context thesis; stale `ticktick`-prefixed
  examples corrected to `ats`.

### Notes

- Behavior-compatible for existing `ats find` / `ats hybrid` / `ats similar`
  users — this is an extraction + additive release, not a rewrite.

## 0.2.1 — npm metadata aligned to the thesis

Docs/metadata only — no code changes.

- Per-package READMEs (shown on npm) reworded from the old "Karpathy-style LLM wiki / knowledge base" framing to the **agent context layer** thesis.
- Removed a dead article link and a stale (pre-rename) gist link from package READMEs.
- Refreshed npm keywords: dropped `knowledge-base` / `llm-wiki` / `tasks-as-knowledge-base`; added `agent-memory`, `agent-context`, `context-engineering`, `task-management`, `ticktick`.

## 0.2.0 — Renamed to Agentic Task System (ATS)

Renamed from *Agentic Knowledge Base (AKB)* to **Agentic Task System (ATS)** to match the thesis: your task app *is* the agent's context layer, not a separate knowledge store.

### Breaking

- npm packages renamed: `@reneza/akb-core` → `@reneza/ats-core`, `@reneza/akb-cli` → `@reneza/ats-cli`, `@reneza/akb-adapter-ticktick` → `@reneza/ats-adapter-ticktick`. The old `@reneza/akb-*` packages are deprecated with a pointer to the new names.
- CLI command renamed `akb` → `ats`.
- Config dir `~/.config/akb` → `~/.config/ats`; data dir `~/.local/share/akb` → `~/.local/share/ats`; env vars `AKB_*` → `ATS_*`. **Migration is automatic for config/auth + vector-index meta**: if the new dir is absent and the legacy `akb` dir exists, ATS reads the legacy location, so no re-auth is needed.
- GitHub repo renamed `agentic-knowledge-base` → `agentic-task-system` (old URL auto-redirects).

### Unchanged

- Retrieval, corpus cache, bench harness, and the adapter interface are behavior-compatible. This release is a rename, not a rewrite.

## 0.1.0 — Initial public release

### Core

- **Adapter interface** (`docs/adapter-interface.md`) — six required methods + three optional, plus auth lifecycle. Storage-agnostic.
- **Parallel retrieval** (`ats find`) — fans out hybrid + keyword + notes-find concurrently against a shared cached corpus, fuses via Reciprocal Rank Fusion, returns top-K with `sources: [...]` provenance tags. Configurable budget (`--budget-ms`, default 3000).
- **Hybrid retrieval** (`ats hybrid`) — dense + sparse RRF building block. Generic adapters can provide `embeddings()`; the TickTick rich adapter uses local nomic-embed via Ollama and Qdrant.
- **Wiki layer** — `ats find/get/url/links` operate on a designated wiki project (default: first project named `Permanent Notes`, decoration-stripped match).
- **Agent-data notes** — `ats get <title> --extract json|yaml|raw` parses fenced code blocks in note bodies. The "single source of truth, mobile-editable, agent-readable" pattern.
- **Cross-references** — `ats url` emits paste-ready adapter-native deep-link markdown. `ats links` resolves them inside any task body.
- **Capture-time relevance enrichment** — `ats create --relevance` (or `ATS_RELEVANCE=on`) appends an instruction block to the result, prompting an active Claude session to follow up with `ats update` adding a `why: <trunk> — <reason>` line. Trunks loaded from a `Trunk Catalog` agent-data note.
- **Corpus cache** — disk-backed at `~/.config/ats/corpus-cache.json`, 5-min TTL by default. Warm calls avoid repeating the corpus fetch; latency remains adapter-dependent.
- **Usage logging** — instrumented retrieval commands write JSONL to `~/.config/ats/search-log.jsonl`. Analyzer at `ats bench analyze-usage` reports per-tool stats and re-query pairs.
- **Bench harness** — `bench/` contains a reusable Q/A scoring system. Author questions paired with gold answers, run all retrieval methods, get a markdown report comparing hit@1 / recall@5 / MRR per tag bucket.

### Adapters

- **`@reneza/ats-adapter-ticktick`** — reference adapter. Wraps TickTick OpenAPI v1, supports semantic search via local Qdrant + nomic-embed via Ollama. Implements all required methods plus native search; rich retrieval is exposed through its task extension.

### CLI

- **`@reneza/ats-cli`** — `ats` command. Adapter-agnostic. Exposes `config`, `auth`, `find`, `get`, `url`, `links`, `hybrid`, `similar`, `create`, `update`, `bench` subcommands.

### Roadmap

- **0.3** — Storage-agnostic core, MCP server, adapter toolkit (shipped)
- **0.4** — `@reneza/ats-adapter-obsidian` (shipped); `@reneza/ats-adapter-notion`
- **0.5+** — Things, Apple Notes, Google Tasks adapters; fact-propagation queue
