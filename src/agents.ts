import { isRecord } from "./payload.ts";

export const AGENTS_ENTRY = "pstack-agents";

export interface AgentRecord {
  id: string;
  description: string;
  sessionId: string;
  sessionDir: string;
  running: boolean;
}

export function parseAgentRecord(entry: unknown): AgentRecord | undefined {
  if (
    !isRecord(entry) ||
    entry.type !== "custom" ||
    entry.customType !== AGENTS_ENTRY ||
    !isRecord(entry.data) ||
    !isRecord(entry.data.agent) ||
    typeof entry.data.status !== "string"
  ) {
    return undefined;
  }
  const { id, description, sessionId, sessionDir } = entry.data.agent;
  if (
    typeof id !== "string" ||
    typeof description !== "string" ||
    typeof sessionId !== "string" ||
    typeof sessionDir !== "string"
  ) {
    return undefined;
  }
  return {
    id,
    description,
    sessionId,
    sessionDir,
    running: entry.data.status === "running",
  };
}

export function latestRecords(entries: Iterable<unknown>): AgentRecord[] {
  const byId = new Map<string, AgentRecord>();
  for (const entry of entries) {
    const record = parseAgentRecord(entry);
    if (record) byId.set(record.id, record);
  }
  return [...byId.values()];
}
