import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { mentionsPinrail, readEvidence } from "./evidence.ts";
import { NOTICE_TYPE, noticeText } from "./notice.ts";
import type { PinrailClient } from "./pinrail.ts";
import { Tracker, type WatchRecord } from "./tracker.ts";

const ENTRY_TYPE = "pinrail-watch";
const DEFAULT_POLL_MS = 3000;

export interface WatchOptions {
  client: PinrailClient;
  pollMs?: number;
}

interface Session {
  ctx: ExtensionContext;
  id: string;
  tracker: Tracker;
  inFlight: Map<string, string>;
  timer: NodeJS.Timeout | undefined;
  polling: boolean;
  closed: boolean;
}

function isWatchRecord(value: unknown): value is WatchRecord {
  if (typeof value !== "object" || value === null) return false;
  const { id, phase } = value as Record<string, unknown>;
  return typeof id === "string" && (phase === "pending" || phase === "done");
}

function storedRecords(ctx: ExtensionContext): WatchRecord[] {
  return ctx.sessionManager
    .getEntries()
    .flatMap((entry) =>
      entry.type === "custom" &&
      entry.customType === ENTRY_TYPE &&
      isWatchRecord(entry.data)
        ? [entry.data]
        : []
    );
}

function resultText(result: unknown): string {
  if (typeof result !== "object" || result === null) return "";
  const { content } = result as { content?: unknown };
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part: unknown) => {
      if (typeof part !== "object" || part === null) return [];
      const { type, text } = part as { type?: unknown; text?: unknown };
      return type === "text" && typeof text === "string" ? [text] : [];
    })
    .join("\n");
}

function commandOf(args: unknown): string | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const { command } = args as { command?: unknown };
  return typeof command === "string" ? command : undefined;
}

export function createWatch(pi: ExtensionAPI, options: WatchOptions): void {
  const { client, pollMs = DEFAULT_POLL_MS } = options;
  const reported = new Set<string>();
  let session: Session | undefined;

  function report(current: Session, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    if (current.closed || reported.has(message)) return;
    reported.add(message);
    current.ctx.ui.notify(`pinrail-watch: ${message}`, "warning");
  }

  function persist(
    current: Session,
    records: ReadonlyArray<WatchRecord | undefined>
  ): void {
    if (current.closed) return;
    for (const record of records) {
      if (record) pi.appendEntry(ENTRY_TYPE, record);
    }
  }

  function deliver(current: Session): void {
    if (current.closed) return;
    const idle = current.ctx.isIdle();
    if (!idle && current.inFlight.size > 0) return;
    const outcomes = current.tracker.unseen();
    if (outcomes.length === 0) return;
    const ids = outcomes.map((outcome) => outcome.id);
    pi.sendMessage(
      {
        customType: NOTICE_TYPE,
        content: noticeText(outcomes),
        display: true,
        details: { ids },
      },
      idle ? { triggerTurn: true } : { deliverAs: "steer" }
    );
    persist(current, current.tracker.deliver(ids));
  }

  async function resolveMissing(current: Session, listed: Set<string>) {
    for (const id of current.tracker.pendingIds()) {
      if (listed.has(id)) continue;
      const resolution = await client.show(id);
      if (current.closed) return;
      if (!resolution) continue;
      if (resolution.session !== null && resolution.session !== current.id) {
        persist(current, [current.tracker.see(id)]);
      } else if (resolution.status !== "pending") {
        current.tracker.resolve({
          id,
          status: resolution.status,
          text: resolution.text,
        });
      }
    }
  }

  async function poll(current: Session): Promise<void> {
    if (current.polling || current.closed) return;
    current.polling = true;
    try {
      const pending = await client.pending();
      if (pending && !current.closed) {
        persist(
          current,
          pending
            .filter((review) => review.session === current.id)
            .map((review) => current.tracker.track(review.id))
        );
        await resolveMissing(current, new Set(pending.map((r) => r.id)));
      }
      deliver(current);
    } catch (error) {
      report(current, error);
    } finally {
      current.polling = false;
    }
  }

  function guarded(handler: (current: Session) => void) {
    return () => {
      const current = session;
      if (!current) return;
      try {
        handler(current);
      } catch (error) {
        report(current, error);
      }
    };
  }

  function stop(): void {
    if (!session) return;
    session.closed = true;
    clearInterval(session.timer);
    session = undefined;
  }

  pi.on("session_start", (_event, ctx) => {
    stop();
    if (ctx.mode !== "tui") return;
    const tracker = new Tracker();
    tracker.restore(storedRecords(ctx));
    const current: Session = {
      ctx,
      id: ctx.sessionManager.getSessionId(),
      tracker,
      inFlight: new Map(),
      timer: undefined,
      polling: false,
      closed: false,
    };
    session = current;
    void poll(current);
    current.timer = setInterval(() => void poll(current), pollMs);
    current.timer.unref();
  });

  pi.on("session_shutdown", stop);

  pi.on("tool_execution_start", (event) =>
    guarded((current) => {
      const command =
        event.toolName === "bash" ? commandOf(event.args) : undefined;
      if (command !== undefined && mentionsPinrail(command)) {
        current.inFlight.set(event.toolCallId, command);
      }
    })()
  );

  pi.on("tool_execution_end", (event) =>
    guarded((current) => {
      const command = current.inFlight.get(event.toolCallId);
      if (command === undefined) return;
      const evidence = readEvidence(
        command,
        resultText(event.result),
        event.isError
      );
      persist(current, [
        ...evidence.submitted.map((id) => current.tracker.track(id)),
        ...evidence.seen.map((id) => current.tracker.see(id)),
      ]);
      current.inFlight.delete(event.toolCallId);
      deliver(current);
    })()
  );
}
