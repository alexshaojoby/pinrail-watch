import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { type AgentRecord, parseAgentRecord } from "./agents.ts";
import { mentionsPinrail, readEvidence } from "./evidence.ts";
import { commandOf, isRecord, parseJson, resultText } from "./payload.ts";

export interface Transcript {
  seen: ReadonlySet<string>;
  agents: readonly AgentRecord[];
}

export interface TranscriptOwner {
  sessionId: string;
  sessionDir: string;
}

const EMPTY: Transcript = { seen: new Set(), agents: [] };
const NEWLINE = 0x0a;

export class Digest {
  private readonly calls = new Map<string, string>();
  private readonly records = new Map<string, AgentRecord>();
  private readonly seenIds = new Set<string>();

  feed(text: string): void {
    for (const line of text.split("\n")) {
      if (this.worthParsing(line)) this.entry(parseJson(line));
    }
  }

  get transcript(): Transcript {
    return { seen: this.seenIds, agents: [...this.records.values()] };
  }

  private worthParsing(line: string): boolean {
    if (line.includes("pstack-agents") || line.includes("pinrail")) return true;
    for (const id of this.calls.keys()) {
      if (line.includes(id)) return true;
    }
    return false;
  }

  private entry(entry: unknown): void {
    const record = parseAgentRecord(entry);
    if (record) {
      this.records.set(record.id, record);
      return;
    }
    if (!isRecord(entry) || !isRecord(entry.message)) return;
    const { message } = entry;
    if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const block of message.content) this.call(block);
    } else if (message.role === "toolResult") {
      this.result(message);
    }
  }

  private call(block: unknown): void {
    if (!isRecord(block) || block.type !== "toolCall") return;
    if (block.name !== "bash" || typeof block.id !== "string") return;
    const args =
      typeof block.arguments === "string"
        ? parseJson(block.arguments)
        : block.arguments;
    const command = commandOf(args);
    if (command !== undefined && mentionsPinrail(command)) {
      this.calls.set(block.id, command);
    }
  }

  private result(message: Record<string, unknown>): void {
    if (typeof message.toolCallId !== "string") return;
    const command = this.calls.get(message.toolCallId);
    if (command === undefined) return;
    this.calls.delete(message.toolCallId);
    const evidence = readEvidence(
      command,
      resultText(message),
      message.isError === true
    );
    for (const id of evidence.seen) this.seenIds.add(id);
  }
}

interface Tail {
  path: string;
  offset: number;
  digest: Digest;
}

export class TranscriptReader {
  private readonly tails = new Map<string, Tail>();

  async read(owner: TranscriptOwner): Promise<Transcript> {
    try {
      const tail = await this.tailOf(owner);
      if (!tail) return EMPTY;
      const { size } = await stat(tail.path);
      if (size < tail.offset) {
        tail.offset = 0;
        tail.digest = new Digest();
      }
      if (size > tail.offset) await this.advance(tail, size);
      return tail.digest.transcript;
    } catch {
      return EMPTY;
    }
  }

  private async tailOf({
    sessionId,
    sessionDir,
  }: TranscriptOwner): Promise<Tail | undefined> {
    const key = join(sessionDir, sessionId);
    const known = this.tails.get(key);
    if (known) return known;
    const name = (await readdir(sessionDir)).find((file) =>
      file.endsWith(`_${sessionId}.jsonl`)
    );
    if (!name) return undefined;
    const tail = {
      path: join(sessionDir, name),
      offset: 0,
      digest: new Digest(),
    };
    this.tails.set(key, tail);
    return tail;
  }

  private async advance(tail: Tail, size: number): Promise<void> {
    const handle = await open(tail.path, "r");
    try {
      const buffer = Buffer.alloc(size - tail.offset);
      const { bytesRead } = await handle.read(
        buffer,
        0,
        buffer.length,
        tail.offset
      );
      const complete = buffer.subarray(0, bytesRead);
      const end = complete.lastIndexOf(NEWLINE) + 1;
      tail.digest.feed(complete.subarray(0, end).toString("utf8"));
      tail.offset += end;
    } finally {
      await handle.close();
    }
  }
}
