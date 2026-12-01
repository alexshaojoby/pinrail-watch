export type Terminal = "decided" | "discarded" | "withdrawn" | "expired";

export interface AgentRef {
  id: string;
  description: string;
}

export interface Asker extends AgentRef {
  via?: AgentRef;
}

export interface Outcome {
  id: string;
  status: Terminal;
  text: string;
  agent?: Asker;
}

export type WatchRecord = { id: string; phase: "pending" | "done" };

type Entry =
  | { phase: "pending" }
  | { phase: "unseen"; outcome: Outcome }
  | { phase: "done" };

export class Tracker {
  private readonly entries = new Map<string, Entry>();

  restore(records: readonly WatchRecord[]): void {
    this.entries.clear();
    for (const { id, phase } of records) this.entries.set(id, { phase });
  }

  track(id: string): WatchRecord | undefined {
    if (this.entries.has(id)) return undefined;
    this.entries.set(id, { phase: "pending" });
    return { id, phase: "pending" };
  }

  see(id: string): WatchRecord | undefined {
    if (this.entries.get(id)?.phase === "done") return undefined;
    this.entries.set(id, { phase: "done" });
    return { id, phase: "done" };
  }

  pendingIds(): string[] {
    return this.idsIn("pending");
  }

  resolve(outcome: Outcome): void {
    if (this.entries.get(outcome.id)?.phase !== "pending") return;
    this.entries.set(outcome.id, { phase: "unseen", outcome });
  }

  unseen(): Outcome[] {
    return [...this.entries.values()].flatMap((entry) =>
      entry.phase === "unseen" ? [entry.outcome] : []
    );
  }

  deliver(ids: readonly string[]): WatchRecord[] {
    return ids.flatMap((id) => {
      if (this.entries.get(id)?.phase !== "unseen") return [];
      this.entries.set(id, { phase: "done" });
      return [{ id, phase: "done" as const }];
    });
  }

  private idsIn(phase: Entry["phase"]): string[] {
    return [...this.entries].flatMap(([id, entry]) =>
      entry.phase === phase ? [id] : []
    );
  }
}
