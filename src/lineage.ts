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

  find(sessionId: string): Descendant | undefined {
    return this.descendants.get(sessionId);
  }

  async sawOutcome(descendant: Descendant, reviewId: string): Promise<boolean> {
    const { seen } = await this.reader.read(descendant);
    return seen.has(reviewId);
  }
}
