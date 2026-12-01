import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Lineage } from "../src/lineage.ts";
import { TranscriptReader } from "../src/transcript.ts";
import {
  type TestAgent,
  agentEntry,
  appendTranscript,
  bashCall,
  bashResult,
  writeTranscript,
} from "./support/transcripts.ts";
import { tempDir } from "./support/tempDir.ts";

const A = "r_01M8QDYE8FFD8QPGR000000001";
const root = tempDir("pinrail-watch-lineage-");

function agent(name: string): TestAgent {
  return {
    id: `a-${name}`,
    description: `task ${name}`,
    sessionId: `session-${name}`,
    sessionDir: join(root, name, "agents"),
  };
}

function lineage(entries: unknown[]): Lineage {
  return new Lineage(() => entries, new TranscriptReader());
}

describe("Lineage", () => {
  it("knows the agents the session started, by their session id", async () => {
    const child = agent("child");
    const known = lineage([agentEntry(child, "running")]);
    await known.load();
    assert.deepEqual(known.find(child.sessionId), {
      id: child.id,
      description: child.description,
      sessionId: child.sessionId,
      sessionDir: child.sessionDir,
      live: true,
      via: undefined,
    });
    assert.equal(known.find("someone-else"), undefined);
  });

  it("follows the agents a child started through its transcript, to any depth", async () => {
    const child = agent("child-deep");
    const grandchild = agent("grandchild-deep");
    const great = agent("great-deep");
    writeTranscript(child, [agentEntry(grandchild, "completed")]);
    writeTranscript(grandchild, [agentEntry(great, "completed")]);
    const known = lineage([agentEntry(child, "completed")]);
    await known.load();
    assert.equal(known.find(grandchild.sessionId)?.id, grandchild.id);
    assert.deepEqual(known.find(grandchild.sessionId)?.via, {
      id: child.id,
      description: child.description,
    });
    assert.deepEqual(known.find(great.sessionId)?.via, {
      id: child.id,
      description: child.description,
    });
  });

  it("calls an agent live only while it and every agent above it is running", async () => {
    const child = agent("child-live");
    const grandchild = agent("grandchild-live");
    writeTranscript(child, [agentEntry(grandchild, "running")]);

    const bothRunning = lineage([agentEntry(child, "running")]);
    await bothRunning.load();
    assert.equal(bothRunning.find(grandchild.sessionId)?.live, true);

    const parentEnded = lineage([agentEntry(child, "completed")]);
    await parentEnded.load();
    assert.equal(parentEnded.find(grandchild.sessionId)?.live, false);
  });

  it("uses the latest record of an agent", async () => {
    const child = agent("child-latest");
    const known = lineage([
      agentEntry(child, "running"),
      agentEntry(child, "stopped"),
    ]);
    await known.load();
    assert.equal(known.find(child.sessionId)?.live, false);
  });

  it("stops at agents that start each other in a loop", async () => {
    const first = agent("loop-first");
    const second = agent("loop-second");
    writeTranscript(first, [agentEntry(second, "completed")]);
    writeTranscript(second, [agentEntry(first, "completed")]);
    const known = lineage([agentEntry(first, "completed")]);
    await known.load();
    assert.equal(known.find(second.sessionId)?.id, second.id);
  });

  it("keeps one snapshot until it expires", async () => {
    const child = agent("child-snapshot");
    const entries: unknown[] = [agentEntry(child, "running")];
    const known = new Lineage(() => entries, new TranscriptReader());
    await known.load();
    entries.push(agentEntry(child, "completed"));
    await known.load();
    assert.equal(known.find(child.sessionId)?.live, true);
    known.expire();
    await known.load();
    assert.equal(known.find(child.sessionId)?.live, false);
  });

  it("reports whether an agent's transcript shows it saw a review's outcome", async () => {
    const child = agent("child-saw");
    const path = writeTranscript(child, [
      bashCall("c1", 'pinrail ask "Q?" --yes-no --timeout 1'),
      bashResult("c1", `pinrail: review ${A} is still pending.`, true),
    ]);
    const known = lineage([agentEntry(child, "completed")]);
    await known.load();
    const descendant = known.find(child.sessionId)!;
    assert.equal(await known.sawOutcome(descendant, A), false);
    appendTranscript(path, [
      bashCall("c2", `pinrail wait ${A}`),
      bashResult("c2", `${A} · decided · Q?`, false),
    ]);
    assert.equal(await known.sawOutcome(descendant, A), true);
  });
});
