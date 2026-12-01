import { type AgentRecord, latestRecords } from "./agents.ts";
import type { Asker } from "./tracker.ts";
import type { TranscriptReader } from "./transcript.ts";

export interface Descendant extends Asker {
  sessionId: string;
  sessionDir: string;
  live: boolean;
}

interface Generation {
  records: readonly AgentRecord[];
  parent?: Descendant;
}

export type Verdict =
  { kind: "foreign" | "seen" | "live" } | { kind: "unseen"; agent: Asker };

function describe(record: AgentRecord, parent?: Descendant): Descendant {
  const { id, description, sessionId, sessionDir, running } = record;
  return {
    id,
    description,
    sessionId,
    sessionDir,
    live: running && (parent?.live ?? true),
    via:
      parent &&
      (parent.via ?? { id: parent.id, description: parent.description }),
  };
}

export class Lineage {
  private descendants = new Map<string, Descendant>();
  private loaded = false;

  constructor(
    private readonly entries: () => Iterable<unknown>,
    private readonly reader: TranscriptReader
  ) {}

  expire(): void {
    this.loaded = false;
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    const found = new Map<string, Descendant>();
    const generations: Generation[] = [
      { records: latestRecords(this.entries()) },
    ];
    for (const { records, parent } of generations) {
      for (const record of records) {
        if (found.has(record.sessionId)) continue;
        const descendant = describe(record, parent);
        found.set(record.sessionId, descendant);
        const transcript = await this.reader.read(record);
        generations.push({ records: transcript.agents, parent: descendant });
      }
    }
    this.descendants = found;
    this.loaded = true;
  }

  owns(sessionId: string): boolean {
    return this.descendants.has(sessionId);
  }

  async judge(sessionId: string, reviewId: string): Promise<Verdict> {
    await this.load();
    const descendant = this.descendants.get(sessionId);
    if (!descendant) return { kind: "foreign" };
    const { seen } = await this.reader.read(descendant);
    if (seen.has(reviewId)) return { kind: "seen" };
    if (descendant.live) return { kind: "live" };
    const { id, description, via } = descendant;
    return { kind: "unseen", agent: { id, description, via } };
  }
}
