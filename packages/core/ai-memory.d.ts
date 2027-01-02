export declare const OKF_VERSION: '0.2';
export declare const AI_MEMORY_SKIPPED_TYPES: readonly string[];

export interface AiMemoryEntry {
  path: string;
  type: string;
  title: string;
  description?: string;
  body: string;
  tags: string[];
  generatedBy?: string;
  generatedAt?: string;
  sessionId?: string;
  agent?: string;
  staleAfter?: string;
}

export declare function parseOkfFrontmatter(raw: string): { data: Record<string, unknown>; body: string; hasFrontmatter: boolean };
export declare function readAiMemoryBundle(dir: string, opts?: { types?: string[] }): AiMemoryEntry[];
export declare function aiMemoryMarker(entry: AiMemoryEntry): string;
export declare function newAiMemoryEntries(entries: AiMemoryEntry[], existingNotes?: string, opts?: { source?: string }): AiMemoryEntry[];
export declare function entriesToNote(entries: AiMemoryEntry[], opts?: { source?: string }): string;
export declare function writeAiMemoryBundle(
  task: { id?: string; projectId?: string; title?: string; content?: string; tags?: string[]; modifiedTime?: string },
  outDir: string,
  opts?: { url?: string; now?: string; version?: string },
): { dir: string; files: string[] };
