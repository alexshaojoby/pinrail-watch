import assert from "node:assert/strict";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Digest, TranscriptReader } from "../src/transcript.ts";
import {
  type TestAgent,
  agentEntry,
  appendTranscript,
  bashCall,
  bashResult,
  transcriptPath,
  writeTranscript,
} from "./support/transcripts.ts";
import { tempDir } from "./support/tempDir.ts";

const A = "r_01M8QDYE8FFD8QPGR000000001";
const B = "r_01M8QDYE8FFD8QPGR000000002";

const submitted = (id: string) =>
  `pinrail: review ${id} submitted for no work item; waiting for the answers\n`;
const timedOut = (id: string) =>
  `${submitted(id)}pinrail: timed out after 1s, review ${id} is still pending. To keep waiting, run: pinrail wait ${id} --timeout 1\n\nCommand exited with code 4`;

function digest(entries: readonly unknown[]): Digest {
  const result = new Digest();
  result.feed(entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
  return result;
}

function agent(name: string): TestAgent {
  return {
    id: `a-${name}`,
    description: `task ${name}`,
    sessionId: `session-${name}`,
    sessionDir: join(tempDir("pinrail-watch-agents-"), "agents"),
  };
}

describe("Digest", () => {
  it("does not count a timed-out ask as seen", () => {
    const result = digest([
      bashCall("c1", 'pinrail ask "Q?" --yes-no --timeout 1'),
      bashResult("c1", timedOut(A), true),
    ]);
    assert.deepEqual([...result.transcript.seen], []);
  });

  it("counts a blocking ask that returned the answer as seen", () => {
    const result = digest([
      bashCall("c1", 'pinrail ask "Q?" --yes-no'),
      bashResult("c1", `${submitted(A)}yes\nNote: fine\n`, false),
    ]);
    assert.deepEqual([...result.transcript.seen], [A]);
  });

  it("reads tool arguments sent as a JSON string", () => {
    const result = digest([
      bashCall("c1", 'pinrail ask "Q?" --yes-no', true),
      bashResult("c1", `${submitted(A)}no\n`, false),
    ]);
    assert.deepEqual([...result.transcript.seen], [A]);
  });

  it("reads a decision printed by wait or show, and a successful withdraw", () => {
    const result = digest([
      bashCall("c1", `pinrail wait ${A}`),
      bashResult("c1", `${A} · decided · Q?\n\noutcome: 1 answered\n`, false),
      bashCall("c2", `pinrail withdraw ${B} --reason "no longer needed"`),
      bashResult("c2", "", false),
    ]);
    assert.deepEqual([...result.transcript.seen].sort(), [A, B]);
  });

  it("matches each result to its own call", () => {
    const result = digest([
      bashCall("c1", 'pinrail ask "One?" --yes-no'),
      bashCall("c2", 'pinrail ask "Two?" --yes-no --timeout 1'),
      bashResult("c2", timedOut(B), true),
      bashResult("c1", `${submitted(A)}yes\n`, false),
    ]);
    assert.deepEqual([...result.transcript.seen], [A]);
  });

  it("ignores bash calls that do not run pinrail and results nobody asked for", () => {
    const result = digest([
      bashCall("c1", `echo ${A} · decided · Q`),
      bashResult("c1", `${A} · decided · Q`, false),
      bashResult("orphan", `${B} · decided · Q`, false),
      { type: "message", message: { role: "user", content: "hello" } },
    ]);
    assert.deepEqual([...result.transcript.seen], []);
  });

  it("keeps the last pstack agent record per agent", () => {
    const grandchild = agent("g");
    const result = digest([
      agentEntry(grandchild, "running"),
      agentEntry(grandchild, "completed"),
    ]);
    assert.deepEqual(
      result.transcript.agents.map(({ id, running }) => [id, running]),
      [[grandchild.id, false]]
    );
  });

  it("skips lines that are not JSON", () => {
    const result = new Digest();
    result.feed(
      `pinrail broken {\n${JSON.stringify(bashCall("c1", "pinrail ls"))}\n\n`
    );
    assert.deepEqual([...result.transcript.seen], []);
  });
});

describe("TranscriptReader", () => {
  const ask = [
    bashCall("c1", 'pinrail ask "Q?" --yes-no'),
    bashResult("c1", `${submitted(A)}yes\n`, false),
  ];

  it("finds the transcript by the session id its name ends with", async () => {
    const child = agent("child");
    writeTranscript({ ...child, sessionId: "other" }, [
      bashCall("c0", "pinrail ls"),
    ]);
    writeTranscript(child, [...ask, agentEntry(agent("g"), "running")]);
    const transcript = await new TranscriptReader().read(child);
    assert.deepEqual([...transcript.seen], [A]);
    assert.deepEqual(
      transcript.agents.map(({ id }) => id),
      ["a-g"]
    );
  });

  it("returns nothing for a transcript that is missing or unreadable", async () => {
    const reader = new TranscriptReader();
    const missing = agent("missing");
    const empty = { seen: new Set(), agents: [] };
    assert.deepEqual(await reader.read(missing), empty);
    writeTranscript({ ...missing, sessionId: "other" }, []);
    assert.deepEqual(await reader.read(missing), empty);
  });

  it("picks the file up once it is written", async () => {
    const child = agent("late");
    const reader = new TranscriptReader();
    assert.deepEqual([...(await reader.read(child)).seen], []);
    writeTranscript(child, ask);
    assert.deepEqual([...(await reader.read(child)).seen], [A]);
  });

  it("reads only what was appended since the last read", async () => {
    const child = agent("tail");
    const path = writeTranscript(child, [bashCall("c1", "pinrail wait x")]);
    const reader = new TranscriptReader();
    await reader.read(child);

    const first = `${JSON.stringify(bashResult("c1", `${A} · decided · Q?`, false))}\n`;
    const untouched = `${JSON.stringify(bashCall("c1", "pinrail wait x"))}\n`;
    writeFileSync(path, "x".repeat(untouched.length));
    assert.deepEqual([...(await reader.read(child)).seen], []);

    appendFileSync(path, first);
    assert.deepEqual([...(await reader.read(child)).seen], [A]);
  });

  it("waits for the rest of a line that is still being written", async () => {
    const child = agent("partial");
    const path = writeTranscript(child, [bashCall("c1", "pinrail wait x")]);
    const reader = new TranscriptReader();
    const result = JSON.stringify(
      bashResult("c1", `${A} · decided · Q? é`, false)
    );
    const half = Math.floor(result.length / 2);
    appendFileSync(path, result.slice(0, half));
    assert.deepEqual([...(await reader.read(child)).seen], []);
    appendFileSync(path, `${result.slice(half)}\n`);
    assert.deepEqual([...(await reader.read(child)).seen], [A]);
  });

  it("starts over when the file shrinks", async () => {
    const child = agent("shrunk");
    const path = writeTranscript(child, ask);
    const reader = new TranscriptReader();
    assert.deepEqual([...(await reader.read(child)).seen], [A]);
    writeFileSync(path, "");
    assert.deepEqual([...(await reader.read(child)).seen], []);
    appendTranscript(path, [
      bashCall("c9", `pinrail wait ${B}`),
      bashResult("c9", `${B} · discarded · Q`, false),
    ]);
    assert.deepEqual([...(await reader.read(child)).seen], [B]);
    assert.equal(transcriptPath(child), path);
  });
});
