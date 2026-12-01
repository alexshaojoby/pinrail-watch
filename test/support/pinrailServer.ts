import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const PINRAIL_APP = "/Applications/Pinrail.app/Contents/MacOS/Pinrail";
export const appInstalled = existsSync(PINRAIL_APP);

const REAL_INBOX_PORT = 4747;

export interface CommandResult {
  output: string;
  exitCode: number;
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

export function isolatedEnv(
  env: Record<string, string | undefined>
): NodeJS.ProcessEnv {
  const base = { ...process.env };
  for (const key of Object.keys(base)) {
    if (key.startsWith("PINRAIL_") || key === "PI_SESSION_ID") delete base[key];
  }
  return { ...base, ...env };
}

export function runShell(
  command: string,
  env: NodeJS.ProcessEnv
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("sh", ["-c", `(${command}) 2>&1`], {
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.once("error", reject);
    child.once("close", (code) => resolve({ output, exitCode: code ?? 1 }));
  });
}

export class PinrailServer {
  private constructor(
    readonly dataDir: string,
    readonly port: number,
    private readonly child: ChildProcess
  ) {}

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  static async start(): Promise<PinrailServer> {
    const dataDir = mkdtempSync(join(tmpdir(), "pinrail-watch-server-"));
    const port = await freePort();
    if (port === REAL_INBOX_PORT)
      throw new Error("refusing the real inbox port");
    const child = spawn(PINRAIL_APP, ["--headless"], {
      env: isolatedEnv({
        PINRAIL_DATA_DIR: dataDir,
        PINRAIL_PORT: String(port),
      }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const serving = `serving on http://127.0.0.1:${port}`;
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("pinrail server did not start")),
          30_000
        );
        child.once("exit", (code) => {
          clearTimeout(timer);
          reject(new Error(`pinrail server exited with ${code}`));
        });
        for (const stream of [child.stdout, child.stderr]) {
          stream.on("data", (chunk: Buffer) => {
            if (!chunk.toString().includes(serving)) return;
            clearTimeout(timer);
            resolve();
          });
        }
      });
    } catch (error) {
      child.kill("SIGKILL");
      rmSync(dataDir, { recursive: true, force: true });
      throw error;
    }
    return new PinrailServer(dataDir, port, child);
  }

  env(sessionId: string): NodeJS.ProcessEnv {
    return isolatedEnv({
      PINRAIL_URL: this.url,
      PINRAIL_DATA_DIR: this.dataDir,
      PI_SESSION_ID: sessionId,
    });
  }

  async stop(): Promise<void> {
    const exited = new Promise<void>((resolve) =>
      this.child.once("exit", () => resolve())
    );
    this.child.kill("SIGTERM");
    const killer = setTimeout(() => this.child.kill("SIGKILL"), 5000);
    await exited;
    clearTimeout(killer);
    rmSync(this.dataDir, { recursive: true, force: true });
  }
}
