import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { cliClient, serverUrl } from "../src/pinrail.ts";

const A = "r_01M8QDYE8FFD8QPGR000000001";
const URL = "http://127.0.0.1:59999";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "pinrail-watch-unit-"));
}

function exitedPid(): number {
  const child = spawnSync(process.execPath, ["-e", ""]);
  assert.ok(child.pid);
  return child.pid;
}

function writeServer(dir: string, record: unknown): void {
  writeFileSync(join(dir, "server.json"), JSON.stringify(record));
}

function fakePinrail(
  dir: string,
  outputs: { json?: string; markdown?: string; exit?: number }
): { bin: string; calls: () => string[][] } {
  const bin = join(dir, "pinrail");
  const log = join(dir, "calls.jsonl");
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
const outputs = ${JSON.stringify(outputs)};
if (outputs.exit) process.exit(outputs.exit);
process.stdout.write(args.includes("--json") ? (outputs.json ?? "") : (outputs.markdown ?? ""));
`
  );
  chmodSync(bin, 0o755);
  return {
    bin,
    calls: () =>
      readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
  };
}

describe("serverUrl", () => {
  it("prefers PINRAIL_URL over any server.json", () => {
    const dir = tempDir();
    writeServer(dir, { url: "http://other", pid: process.pid });
    assert.equal(
      serverUrl({ PINRAIL_URL: URL, PINRAIL_DATA_DIR: dir }, "/nowhere"),
      URL
    );
  });

  it("reads server.json from PINRAIL_DATA_DIR", () => {
    const dir = tempDir();
    writeServer(dir, { url: URL, pid: process.pid });
    assert.equal(serverUrl({ PINRAIL_DATA_DIR: dir }, "/nowhere"), URL);
  });

  it("reads server.json from XDG_DATA_HOME/pinrail", () => {
    const xdg = tempDir();
    const dir = join(xdg, "pinrail");
    mkdirSync(dir);
    writeServer(dir, { url: URL, pid: process.pid });
    assert.equal(serverUrl({ XDG_DATA_HOME: xdg }, "/nowhere"), URL);
  });

  it("falls back to ~/.local/share/pinrail", () => {
    const home = tempDir();
    const dir = join(home, ".local", "share", "pinrail");
    mkdirSync(dir, { recursive: true });
    writeServer(dir, { url: URL, pid: process.pid });
    assert.equal(serverUrl({}, home), URL);
  });

  it("finds no server when the recorded process is gone", () => {
    const dir = tempDir();
    writeServer(dir, { url: URL, pid: exitedPid() });
    assert.equal(serverUrl({ PINRAIL_DATA_DIR: dir }, "/nowhere"), undefined);
  });

  it("finds no server when server.json is missing or malformed", () => {
    const dir = tempDir();
    assert.equal(serverUrl({ PINRAIL_DATA_DIR: dir }, "/nowhere"), undefined);
    writeFileSync(join(dir, "server.json"), "{not json");
    assert.equal(serverUrl({ PINRAIL_DATA_DIR: dir }, "/nowhere"), undefined);
    writeServer(dir, { url: 4747, pid: process.pid });
    assert.equal(serverUrl({ PINRAIL_DATA_DIR: dir }, "/nowhere"), undefined);
    writeServer(dir, ["x"]);
    assert.equal(serverUrl({ PINRAIL_DATA_DIR: dir }, "/nowhere"), undefined);
  });
});

describe("cliClient", () => {
  it("lists pending reviews with id and session, passing --url", async () => {
    const dir = tempDir();
    const fake = fakePinrail(dir, {
      json: JSON.stringify([
        { id: A, session: "s1", kind: "question", extra: 1 },
        { id: "r_2", session: null },
      ]),
    });
    const client = cliClient({
      bin: fake.bin,
      env: { ...process.env, PINRAIL_URL: URL },
    });
    assert.deepEqual(await client.pending(), [
      { id: A, session: "s1" },
      { id: "r_2", session: null },
    ]);
    assert.deepEqual(fake.calls(), [
      ["list", "--all", "--status", "pending", "--json", "--url", URL],
    ]);
  });

  it("reads status and session from JSON and the text from Markdown", async () => {
    const dir = tempDir();
    const markdown = `${A} · decided · Q?\nquestions · decided by pi\n`;
    const fake = fakePinrail(dir, {
      json: JSON.stringify({ id: A, status: "decided", session: "s1" }),
      markdown,
    });
    const client = cliClient({
      bin: fake.bin,
      env: { ...process.env, PINRAIL_URL: URL },
    });
    assert.deepEqual(await client.show(A), {
      id: A,
      session: "s1",
      status: "decided",
      text: markdown.trim(),
    });
    assert.deepEqual(fake.calls(), [
      ["show", A, "--json", "--url", URL],
      ["show", A, "--url", URL],
    ]);
  });

  it("skips the Markdown call while a review is pending", async () => {
    const dir = tempDir();
    const fake = fakePinrail(dir, {
      json: JSON.stringify({ id: A, status: "pending", session: null }),
    });
    const client = cliClient({
      bin: fake.bin,
      env: { ...process.env, PINRAIL_URL: URL },
    });
    assert.deepEqual(await client.show(A), {
      id: A,
      session: null,
      status: "pending",
      text: "",
    });
    assert.equal(fake.calls().length, 1);
  });

  it("returns undefined for output it cannot parse", async () => {
    const dir = tempDir();
    const env = { ...process.env, PINRAIL_URL: URL };
    for (const json of [
      "not json",
      "{}",
      JSON.stringify([{ session: "s" }]),
      JSON.stringify({ id: A, status: "mystery" }),
    ]) {
      const client = cliClient({ bin: fakePinrail(dir, { json }).bin, env });
      assert.equal(await client.pending(), undefined);
      assert.equal(await client.show(A), undefined);
    }
  });

  it("returns undefined when the CLI exits nonzero", async () => {
    const dir = tempDir();
    const client = cliClient({
      bin: fakePinrail(dir, { exit: 1, json: "[]" }).bin,
      env: { ...process.env, PINRAIL_URL: URL },
    });
    assert.equal(await client.pending(), undefined);
    assert.equal(await client.show(A), undefined);
  });

  it("returns undefined when the binary is missing", async () => {
    const client = cliClient({
      bin: join(tempDir(), "no-such-pinrail"),
      env: { ...process.env, PINRAIL_URL: URL },
    });
    assert.equal(await client.pending(), undefined);
    assert.equal(await client.show(A), undefined);
  });

  it("returns undefined when the CLI outlives its timeout", async () => {
    const dir = tempDir();
    const bin = join(dir, "pinrail");
    writeFileSync(bin, "#!/bin/sh\nsleep 5\n");
    chmodSync(bin, 0o755);
    const client = cliClient({
      bin,
      env: { ...process.env, PINRAIL_URL: URL },
      timeoutMs: 100,
    });
    const started = Date.now();
    assert.equal(await client.pending(), undefined);
    assert.ok(Date.now() - started < 3000);
  });

  it("never runs the CLI without a reachable server", async () => {
    const dir = tempDir();
    writeServer(dir, { url: URL, pid: exitedPid() });
    const fake = fakePinrail(dir, { json: "[]" });
    const client = cliClient({
      bin: fake.bin,
      env: { PATH: process.env.PATH, PINRAIL_DATA_DIR: dir },
    });
    assert.equal(await client.pending(), undefined);
    assert.equal(await client.show(A), undefined);
    assert.throws(() => fake.calls(), { code: "ENOENT" });
  });
});
