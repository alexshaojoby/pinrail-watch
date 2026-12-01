import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { mentionsPinrail, readEvidence } from "./evidence.ts";
import { NOTICE_TYPE, noticeText } from "./notice.ts";
import { Lineage } from "./lineage.ts";
import { commandOf, resultText } from "./payload.ts";
import type { PinrailClient, Resolution } from "./pinrail.ts";
import { Tracker, type WatchRecord } from "./tracker.ts";
import { TranscriptReader } from "./transcript.ts";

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
  lineage: Lineage;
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

function isForeign(current: Session, session: string | null): boolean {
  return session !== null && session !== current.id;
}

function belongsTo(current: Session, session: string | null): boolean {
  return (
    session === current.id ||
    (session !== null && current.lineage.find(session) !== undefined)
  );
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

  async function settle(
    current: Session,
    { id, session, status, text }: Resolution
  ): Promise<void> {
    if (session === null || session === current.id) {
      if (status !== "pending") current.tracker.resolve({ id, status, text });
      return;
    }
    await current.lineage.load();
    const agent = current.lineage.find(session);
    if (!agent) {
      persist(current, [current.tracker.see(id)]);
      return;
    }
    if (status === "pending") return;
    if (await current.lineage.sawOutcome(agent, id)) {
      persist(current, [current.tracker.see(id)]);
      return;
    }
    if (agent.live) return;
    const { description, via } = agent;
    current.tracker.resolve({
      id,
      status,
      text,
      agent: { id: agent.id, description, via },
    });
  }

  async function resolveMissing(current: Session, listed: Set<string>) {
    for (const id of current.tracker.pendingIds()) {
      if (listed.has(id)) continue;
      const resolution = await client.show(id);
      if (current.closed) return;
      if (resolution) await settle(current, resolution);
      if (current.closed) return;
    }
  }

  async function poll(current: Session): Promise<void> {
    if (current.polling || current.closed) return;
    current.polling = true;
    try {
      const pending = await client.pending();
      if (pending && !current.closed) {
        current.lineage.expire();
        if (pending.some(({ session }) => isForeign(current, session))) {
          await current.lineage.load();
        }
        persist(
          current,
          pending
            .filter(({ session }) => belongsTo(current, session))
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
      lineage: new Lineage(
        () => ctx.sessionManager.getEntries(),
        new TranscriptReader()
      ),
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
