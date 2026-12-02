export { validateAdapter, adapterCapabilities } from './adapter-interface.js';
export type {
  Task,
  TaskInput,
  TaskPatch,
  Project,
  AuthStatus,
  Adapter,
  AdapterCapabilities,
} from './adapter-interface.js';

export { rrf, fuse, find, loadCorpus, similar, RRF_K } from './retrieval.js';
export type {
  RankedDoc,
  FusedDoc,
  Branch,
  CorpusResult,
  Embedder,
  Retriever,
  FindOptions,
  FindResult,
  BranchSummary,
} from './retrieval.js';

export {
  read as readCorpus,
  write as writeCorpus,
  meta as corpusMeta,
  clear as clearCorpus,
} from './corpus-cache.js';

export { record as logUsage } from './usage-log.js';

export { withRetry, retryingFetch, retryPolicy, isTransientResponse, isTransientError } from './retry.js';

/** Short fingerprint of a task body for compare-and-swap writes (`ats update --if-match`). */
export function contentHash(content?: string): string;

export { guardWrite, reviewTargetRevision } from './write-guard.js';
export function claimReviewItem(id: string, opts?: { queuePath?: string }): Record<string, any>;
export type { GuardedWrite, StagedWrite } from './write-guard.js';
export type { RetryPolicy, RetryOptions } from './retry.js';

export { SESSION_INDEX_VERSION, normalizeSessionIndexEntry, normalizeSessionIndex, sessionIndexTaskBody } from './session-index.js';
export type { SessionTaskRef, SessionTokenStats, SessionIndexInput, SessionIndexEntry } from './session-index.js';

export { runConformance, formatConformance } from './conformance.js';
export type {
  ConformanceStatus,
  ConformanceCheck,
  ConformanceReport,
  ConformanceOptions,
} from './conformance.js';

export {
  TASK_CONTEXT_VERSION,
  LINK_TYPES,
  LIFECYCLE_STATUSES,
  CONTENT_TRUST_LEVELS,
  HIERARCHY_KINDS,
  normalizeTaskMetadata,
  parseTaskMetadata,
  taskMetadataForRead,
  writeTaskMetadata,
  evaluateLifecycle,
  setTaskIntent,
  setTaskLifecycle,
  setTaskSecurity,
  setTaskHierarchy,
  promoteExploration,
  evaluateTaskAccess,
  checkTaskAccess,
  addTaskLink,
  removeTaskLink,
  listTaskLinks,
  buildTaskGraph,
  evaluateTaskHierarchy,
  contextForTask,
} from './task-context.js';
export {
  parseLease,
  claimStatus,
  findDependencyCycle,
  assertNoDependencyCycle,
  readyWork,
  claimTask,
  renewClaim,
  releaseClaim,
  claimNextReady,
} from './ready-work.js';
export type { ReadyWork, ReadyItem, HoldReason, HoldCode, ClaimStatus, ClaimResult } from './ready-work.js';
export type { LinkType, LifecycleStatus, ContentTrust, HierarchyKind, TaskIntent, TaskLifecycle, TaskHierarchy, TaskSecurity, TaskAccessRequest, TaskAccessDecision, TaskLink, TaskMetadata, TaskClaim } from './task-context.js';

export { actionLogPath, recordAction, listActions, snapshotTask, taskHistory, findAction, mostRecentUndoable, revertAction } from './action-ledger.js';
export type { ActionLedgerEntry, ActionLedgerRecord } from './action-ledger.js';

export function stableDigest(value: unknown): string;
export function buildReliabilitySnapshot(input: { context: Record<string, any>; graph: Record<string, any>; capturedAt?: string }): Record<string, any>;
export function inspectState(): { schemaVersion: number; compatible: boolean; files: Array<Record<string, unknown>> };

export {
  TASK_EVENT_STATE_VERSION,
  TASK_EVENT_SPOOL_VERSION,
  taskEventStatePath,
  taskEventSpoolPath,
  readTaskEventCheckpoint,
  writeTaskEventCheckpoint,
  diffTaskEventCheckpoints,
  snapshotTaskEvents,
  collectTaskEvents,
  readTaskEventSpool,
  stageTaskEvents,
  listPendingTaskEvents,
  acknowledgeTaskEvents,
  collectAndSpoolTaskEvents,
} from './task-events.js';
export type { TaskEventRef, TaskEvent, TaskEventCheckpoint, PendingTaskEvent } from './task-events.js';

export {
  PROGRESS_BENCHMARK_VERSION,
  scoreProgressEpisode,
  scoreProgressEpisodes,
  formatProgressBenchmark,
} from './progress-benchmark.js';
export type { ProgressTaskRef, ProgressEpisode, ProgressEpisodeScore, ProgressBenchmarkReport } from './progress-benchmark.js';

export {
  OKF_VERSION,
  AI_MEMORY_SKIPPED_TYPES,
  parseOkfFrontmatter,
  readAiMemoryBundle,
  aiMemoryMarker,
  newAiMemoryEntries,
  entriesToNote,
  writeAiMemoryBundle,
} from './ai-memory.js';
export type { AiMemoryEntry } from './ai-memory.js';
