import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface TestAgent {
  id: string;
  description: string;
  sessionId: string;
  sessionDir: string;
}

export function agentEntry(agent: TestAgent, status: string) {
  return {
    type: "custom" as const,
    customType: "pstack-agents",
    data: { agent: { subagentType: "pstack:poteto-agent", ...agent }, status },
  };
}

export function bashCall(
  toolCallId: string,
  command: string,
  asJsonString = false
) {
  const args = { command, timeout: 900 };
  return {
    type: "message",
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: toolCallId,
          name: "bash",
          arguments: asJsonString ? JSON.stringify(args) : args,
        },
      ],
    },
  };
}

export function bashResult(toolCallId: string, text: string, isError: boolean) {
  return {
    type: "message",
    message: {
      role: "toolResult",
      toolCallId,
      toolName: "bash",
      content: [{ type: "text", text }],
      isError,
    },
  };
}

function lines(entries: readonly unknown[]): string {
  return entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");
}

export function transcriptPath(agent: TestAgent): string {
  return join(
    agent.sessionDir,
    `2026-12-01T00-00-00-000Z_${agent.sessionId}.jsonl`
  );
}

export function writeTranscript(
  agent: TestAgent,
  entries: readonly unknown[]
): string {
  mkdirSync(agent.sessionDir, { recursive: true });
  const path = transcriptPath(agent);
  writeFileSync(path, lines(entries));
  return path;
}

export function appendTranscript(
  path: string,
  entries: readonly unknown[]
): void {
  appendFileSync(path, lines(entries));
}
