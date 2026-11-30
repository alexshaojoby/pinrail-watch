import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Terminal } from "./tracker.ts";

const run = promisify(execFile);

const TERMINAL_STATUSES: readonly Terminal[] = [
  "decided",
  "discarded",
  "withdrawn",
  "expired",
];

export interface PendingReview {
  id: string;
  session: string | null;
}

export interface Resolution {
  id: string;
  session: string | null;
  status: "pending" | Terminal;
  text: string;
}

export interface PinrailClient {
  pending(): Promise<PendingReview[] | undefined>;
  show(id: string): Promise<Resolution | undefined>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function dataDir(env: NodeJS.ProcessEnv, home: string): string {
  if (env.PINRAIL_DATA_DIR) return env.PINRAIL_DATA_DIR;
  if (env.XDG_DATA_HOME) return join(env.XDG_DATA_HOME, "pinrail");
  return join(home, ".local", "share", "pinrail");
}

export function serverUrl(
  env: NodeJS.ProcessEnv,
  home: string
): string | undefined {
  if (env.PINRAIL_URL) return env.PINRAIL_URL;
  try {
    const record: unknown = JSON.parse(
      readFileSync(join(dataDir(env, home), "server.json"), "utf8")
    );
    if (!isRecord(record)) return undefined;
    const { url, pid } = record;
    if (typeof url !== "string" || typeof pid !== "number") return undefined;
    return isAlive(pid) ? url : undefined;
  } catch {
    return undefined;
  }
}

function parseStatus(value: unknown): "pending" | Terminal | undefined {
  if (value === "pending") return value;
  return TERMINAL_STATUSES.find((status) => status === value);
}

function parsePending(stdout: string | undefined): PendingReview[] | undefined {
  if (stdout === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(stdout);
    if (!Array.isArray(value)) return undefined;
    const reviews: PendingReview[] = [];
    for (const item of value) {
      if (!isRecord(item) || typeof item.id !== "string") return undefined;
      reviews.push({
        id: item.id,
        session: typeof item.session === "string" ? item.session : null,
      });
    }
    return reviews;
  } catch {
    return undefined;
  }
}

function parseReview(
  stdout: string | undefined,
  id: string
): Omit<Resolution, "text"> | undefined {
  if (stdout === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(stdout);
    if (!isRecord(value) || value.id !== id) return undefined;
    const status = parseStatus(value.status);
    if (!status) return undefined;
    const session = typeof value.session === "string" ? value.session : null;
    return { id, session, status };
  } catch {
    return undefined;
  }
}

export function cliClient(
  options: {
    bin?: string;
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
  } = {}
): PinrailClient {
  const { bin = "pinrail", env = process.env, timeoutMs = 10_000 } = options;

  async function invoke(args: string[]): Promise<string | undefined> {
    const url = serverUrl(env, homedir());
    if (!url) return undefined;
    try {
      const { stdout } = await run(bin, [...args, "--url", url], {
        env,
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
      });
      return stdout;
    } catch {
      return undefined;
    }
  }

  return {
    async pending() {
      const stdout = await invoke([
        "list",
        "--all",
        "--status",
        "pending",
        "--json",
      ]);
      return parsePending(stdout);
    },

    async show(id) {
      const review = parseReview(await invoke(["show", id, "--json"]), id);
      if (!review) return undefined;
      if (review.status === "pending") return { ...review, text: "" };
      const text = await invoke(["show", id]);
      if (text === undefined) return undefined;
      return { ...review, text: text.trim() };
    },
  };
}
