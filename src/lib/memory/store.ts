import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { cosine, type Embedder } from "./embedder";

export const MEMORY_KINDS = ["fact", "preference", "goal", "event"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export interface MemoryRecord {
  id: string;
  userId: string;
  text: string;
  kind: MemoryKind;
  embedding: number[];
  embedder: string;
  createdAt: string;
  updatedAt: string;
}

/** What the UI and the model see: everything except the vector. */
export type Memory = Omit<MemoryRecord, "embedding" | "embedder" | "userId">;
export type ScoredMemory = Memory & { score: number };

/** Where records live. Swap for Postgres + pgvector, Upstash, etc. */
export interface Persistence {
  load(): Promise<MemoryRecord[]>;
  save(records: MemoryRecord[]): Promise<void>;
}

export class InMemoryPersistence implements Persistence {
  private records: MemoryRecord[] = [];
  async load() {
    return this.records;
  }
  async save(records: MemoryRecord[]) {
    this.records = records;
  }
}

/** A JSON file. Written to a temp file then renamed, so a crash can't half-write it. */
export class JsonFilePersistence implements Persistence {
  constructor(private readonly path: string) {}

  async load(): Promise<MemoryRecord[]> {
    try {
      return JSON.parse(await readFile(this.path, "utf8")) as MemoryRecord[];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
  }

  async save(records: MemoryRecord[]): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(records, null, 2));
    await rename(tmp, this.path);
  }
}

export interface StoreOptions {
  /** Above this similarity a new memory replaces the old one instead of duplicating it. */
  duplicateThreshold?: number;
  maxPerUser?: number;
  now?: () => Date;
}

export type AddResult =
  | { status: "saved" | "updated"; memory: Memory }
  | { status: "rejected"; reason: string };

export function toMemory(r: MemoryRecord): Memory {
  return { id: r.id, text: r.text, kind: r.kind, createdAt: r.createdAt, updatedAt: r.updatedAt };
}

/**
 * The vector store. Each memory is saved with its embedding; search embeds
 * the query and ranks memories by cosine similarity. Everything is scoped
 * by userId, like a global scope on an Eloquent model.
 */
export class MemoryStore {
  private records: MemoryRecord[] | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly duplicateThreshold: number;
  private readonly maxPerUser: number;
  private readonly now: () => Date;

  constructor(
    private readonly embedder: Embedder,
    private readonly persistence: Persistence = new InMemoryPersistence(),
    options: StoreOptions = {},
  ) {
    this.duplicateThreshold = options.duplicateThreshold ?? 0.9;
    this.maxPerUser = options.maxPerUser ?? 200;
    this.now = options.now ?? (() => new Date());
  }

  /** Runs one operation at a time so concurrent requests can't clobber the file. */
  private exclusive<T>(fn: (records: MemoryRecord[]) => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      this.records ??= await this.persistence.load();
      return fn(this.records);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  list(userId: string): Promise<Memory[]> {
    return this.exclusive(async (records) =>
      records
        .filter((r) => r.userId === userId)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map(toMemory),
    );
  }

  add(userId: string, text: string, kind: MemoryKind): Promise<AddResult> {
    return this.exclusive(async (records) => {
      const [embedding] = await this.embedder.embed([text]);
      if (!embedding) throw new Error("embedder returned no vector");
      const mine = records.filter((r) => r.userId === userId);
      const timestamp = this.now().toISOString();

      const duplicate = mine
        .filter((r) => r.embedder === this.embedder.id)
        .map((r) => ({ r, score: cosine(embedding, r.embedding) }))
        .sort((a, b) => b.score - a.score)[0];
      if (duplicate && duplicate.score >= this.duplicateThreshold) {
        Object.assign(duplicate.r, { text, kind, embedding, updatedAt: timestamp });
        await this.persistence.save(records);
        return { status: "updated", memory: toMemory(duplicate.r) };
      }

      if (mine.length >= this.maxPerUser) {
        return { status: "rejected", reason: `memory is full (${this.maxPerUser} items)` };
      }
      const record: MemoryRecord = {
        id: randomUUID().slice(0, 8),
        userId,
        text,
        kind,
        embedding,
        embedder: this.embedder.id,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      records.push(record);
      await this.persistence.save(records);
      return { status: "saved", memory: toMemory(record) };
    });
  }

  search(
    userId: string,
    query: string,
    { limit = 5, minScore = 0.2 }: { limit?: number; minScore?: number } = {},
  ): Promise<ScoredMemory[]> {
    return this.exclusive(async (records) => {
      const mine = records.filter((r) => r.userId === userId);
      if (mine.length === 0 || !query.trim()) return [];
      await this.reembedStale(mine, records);
      const [q] = await this.embedder.embed([query]);
      if (!q) return [];
      return mine
        .map((r) => ({ ...toMemory(r), score: round(cosine(q, r.embedding)) }))
        .filter((m) => m.score >= minScore)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
    });
  }

  remove(userId: string, id: string): Promise<boolean> {
    return this.exclusive(async (records) => {
      const index = records.findIndex((r) => r.userId === userId && r.id === id);
      if (index === -1) return false;
      records.splice(index, 1);
      await this.persistence.save(records);
      return true;
    });
  }

  clear(userId: string): Promise<number> {
    return this.exclusive(async (records) => {
      const before = records.length;
      const kept = records.filter((r) => r.userId !== userId);
      records.splice(0, records.length, ...kept);
      await this.persistence.save(records);
      return before - kept.length;
    });
  }

  /** If you switch embedding model, old vectors are rebuilt on next search. */
  private async reembedStale(mine: MemoryRecord[], all: MemoryRecord[]): Promise<void> {
    const stale = mine.filter((r) => r.embedder !== this.embedder.id);
    if (stale.length === 0) return;
    const vectors = await this.embedder.embed(stale.map((r) => r.text));
    stale.forEach((r, i) => {
      r.embedding = vectors[i] ?? [];
      r.embedder = this.embedder.id;
    });
    await this.persistence.save(all);
  }
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}
