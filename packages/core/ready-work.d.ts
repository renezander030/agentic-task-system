import type { Adapter, Task } from './adapter-interface.js';
import type { TaskClaim } from './task-context.js';

export interface TaskRef { projectId: string; taskId: string }

export interface ClaimStatus {
  claimed: boolean;
  live: boolean;
  expired?: boolean;
  agent?: string;
  generation?: number;
  claimedAt?: string;
  expiresAt?: string;
}

export type HoldCode = 'inactive' | 'blocked-by' | 'missing-dependency' | 'superseded-dependency' | 'parent-held' | 'claimed';

export interface HoldReason {
  code: HoldCode;
  blocker?: TaskRef & { title?: string; via?: 'depends-on' | 'blocks'; status?: string };
  replacements?: Array<TaskRef & { title?: string }>;
  parentReasons?: HoldCode[];
  agent?: string;
  expiresAt?: string;
  lifecycle?: string[];
}

export interface ReadyItem extends TaskRef {
  title?: string;
  priority?: unknown;
  dueDate?: string;
  claim?: ClaimStatus;
}

export interface ReadyWork {
  source: 'ats-links';
  ready: ReadyItem[];
  held: Array<ReadyItem & { reasons: HoldReason[] }>;
  complete: boolean;
  sourcesFailed: Array<{ source: string; name?: string; error: string }>;
  metadataErrors?: Array<{ projectId: string; taskId: string; error: string }>;
  evaluatedAt: string;
}

export interface ClaimResult {
  task?: TaskRef & { title?: string };
  action: 'claimed' | 'taken-over' | 'retained' | 'renewed' | 'released' | 'none';
  claim: TaskClaim | null;
  previous?: TaskClaim;
}

export function parseLease(value: string | undefined): number | undefined;
export function claimStatus(claim: TaskClaim | undefined, options?: { now?: Date | string }): ClaimStatus;
export function findDependencyCycle(state: unknown, source: TaskRef, target: TaskRef, type: string): string[] | null;
export function assertNoDependencyCycle(adapter: Adapter, source: TaskRef, target: TaskRef, type: string, options?: { cache?: boolean }): Promise<void>;
export function readyWork(adapter: Adapter, options?: { projectId?: string; agent?: string; includeClaimed?: boolean; now?: Date | string; cache?: boolean }): Promise<ReadyWork>;
export function claimTask(adapter: Adapter, ref: TaskRef, options: { agent: string; leaseMs?: number; now?: Date | string }): Promise<ClaimResult>;
export function renewClaim(adapter: Adapter, ref: TaskRef, options: { agent: string; leaseMs: number; generation?: number; now?: Date | string }): Promise<ClaimResult>;
export function releaseClaim(adapter: Adapter, ref: TaskRef, options: { agent: string; generation?: number }): Promise<ClaimResult>;
export function claimNextReady(adapter: Adapter, options: { agent: string; leaseMs?: number; projectId?: string; now?: Date | string; attempts?: number }): Promise<ClaimResult & { ready: number; complete: boolean; skipped?: Array<TaskRef & { code: string }> }>;
export type { Task };
