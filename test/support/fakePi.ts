import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { cliClient, type PinrailClient } from "../../src/pinrail.ts";

export interface FakeEntry {
  type: "custom";
  customType: string;
  data: unknown;
}

export interface SentMessage {
  message: {
    customType: string;
    content: string;
    display: boolean;
    details?: unknown;
  };
  options: { triggerTurn?: boolean; deliverAs?: string } | undefined;
}

type Handler = (event: unknown, ctx: unknown) => unknown;

export class FakeSession {
  readonly entries: FakeEntry[] = [];
  constructor(readonly id: string) {}
}

export class FakePi {
  readonly messages: SentMessage[] = [];
  readonly notifications: string[] = [];
  idle = true;
  sendError: Error | undefined;
  mode: "tui" | "rpc" = "tui";
  private readonly handlers = new Map<string, Handler[]>();

  constructor(readonly session: FakeSession) {}

  get api(): ExtensionAPI {
    const api = {
      on: (type: string, handler: Handler) => {
        this.handlers.set(type, [...(this.handlers.get(type) ?? []), handler]);
      },
      sendMessage: (
        message: SentMessage["message"],
        options?: SentMessage["options"]
      ) => {
        if (this.sendError) throw this.sendError;
        this.messages.push({ message, options });
      },
      appendEntry: (customType: string, data: unknown) => {
        this.session.entries.push({ type: "custom", customType, data });
      },
    };
    return api as unknown as ExtensionAPI;
  }

  private get ctx(): unknown {
    return {
      mode: this.mode,
      isIdle: () => this.idle,
      sessionManager: {
        getSessionId: () => this.session.id,
        getEntries: () => this.session.entries,
      },
      ui: { notify: (message: string) => this.notifications.push(message) },
    };
  }

  async emit(type: string, event: Record<string, unknown> = {}): Promise<void> {
    for (const handler of this.handlers.get(type) ?? []) {
      await handler({ type, ...event }, this.ctx);
    }
  }

  startSession(): Promise<void> {
    return this.emit("session_start", { reason: "startup" });
  }

  shutdownSession(): Promise<void> {
    return this.emit("session_shutdown", { reason: "quit" });
  }

  toolStarts(toolCallId: string, command: string): Promise<void> {
    return this.emit("tool_execution_start", {
      toolCallId,
      toolName: "bash",
      args: { command },
    });
  }

  toolEnds(toolCallId: string, text: string, isError: boolean): Promise<void> {
    return this.emit("tool_execution_end", {
      toolCallId,
      toolName: "bash",
      result: { content: [{ type: "text", text }] },
      isError,
    });
  }
}

export interface CountingClient extends PinrailClient {
  readonly pendingCalls: () => number;
}

export function countingClient(inner: PinrailClient): CountingClient {
  let pendingCalls = 0;
  return {
    pending: () => {
      pendingCalls += 1;
      return inner.pending();
    },
    show: (id) => inner.show(id),
    pendingCalls: () => pendingCalls,
  };
}

export { cliClient };

export async function waitFor(
  what: string,
  condition: () => boolean | Promise<boolean>,
  timeoutMs = 15_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

export async function afterPolls(
  client: CountingClient,
  polls: number
): Promise<void> {
  const target = client.pendingCalls() + polls + 1;
  await waitFor(`${polls} more polls`, () => client.pendingCalls() >= target);
}
