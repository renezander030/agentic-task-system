# Retrieval Pack: ATS and xerj Agent Memory

A reusable regression pack for task-memory retrieval. It runs the same frozen
corpus and questions as the [agent recall benchmark](agent-recall.md) through the
real ATS `find()` path and through [xerj](https://github.com/xerj-org/xerj)'s
agent-memory API, driven over its MCP stdio server (`xerj_memory_store`,
`xerj_memory_recall`), and scores Recall@1/5/10, MRR@10 and per-query latency.

It measures whether a labeled memory appears in the top results. It does not
measure answer correctness, write capture, lifecycle filters or product quality.

## Methods

| Method | What runs |
| --- | --- |
| `ats-keyword` | ATS `find()` without an embedder (sparse branch only) |
| `ats-hybrid-rrf` | ATS `find()` with local MiniLM embeddings: dense + sparse, fused by RRF |
| `xerj-lexical-bm25` | xerj default node (`--embed-mode lexical`), BM25 recall |
| `xerj-lexical-semantic` | same node, `semantic: true` (feature-hash vectors, not neural) |
| `xerj-lexical-hybrid-rrf` | same node, `hybrid: true, fusion: rrf` |
| `xerj-neural-semantic` | xerj node with `--embed-mode neural` (all-MiniLM-L6-v2), `semantic: true` |
| `xerj-neural-hybrid-rrf` | same node, `hybrid: true, fusion: rrf` |

Both sides index the same thirty title/body records in a fixed ID-hash order and
answer the same fifty frozen questions. xerj runs on isolated loopback nodes with
throwaway data directories, feedback disabled and autostart off; the nodes and
their data are removed when the run ends.

## Reproduce

```sh
npm ci
npm install --no-save --package-lock=false @huggingface/transformers@4.3.0
# a xerj release binary (the static musl build runs on older glibc)
node packages/core/bench/xerj-recall.js --xerj /absolute/path/to/xerj
```

Options: `--output` (default `packages/core/bench/xerj-recall-results.json`) and
`--runtime-dir` (default `.xerj-bench-runtime/`). The neural node downloads its
MiniLM weights once on first start. Set `XERJ_MAX_PROCESS_MEMORY_MB` to change
the node memory cap (default here: 1024).

## Latency

Each method gets one untimed warm-up call, then three timed passes over all
fifty questions. The runner fails if a ranking differs between passes. ATS
latency is the in-process `find()` call including query embedding; xerj latency
is the MCP `tools/call` round trip including server-side embedding. Index build
and model load are excluded. The two are not the same unit of work: an MCP
client of ATS adds its own transport round trip.

## Gate

The runner fails on a degraded ATS branch, MCP errors, unknown result IDs or a
memory count mismatch after seeding. It exits 2 when ATS hybrid Recall@5 falls
below the best xerj method. Keep the gold labels fixed across runs so the
results remain comparable.

The raw output records every question, expected ID, returned IDs, buckets,
binary/dataset/runner hashes, versions and per-query timings.

## Limits

The fixture is small and author-written: ten distinct targets, five correlated
questions each, twenty related distractors. It has no no-answer queries, so
false positives are not measured. Both neural paths use all-MiniLM-L6-v2, but
ATS runs a quantized (q8) Transformers.js build while xerj runs its own
in-process build, so vectors are close but not identical.
