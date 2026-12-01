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

const via = (agent: TestAgent) => ({
  id: agent.id,
  description: agent.description,
});

describe("Lineage", () => {
  it("owns the sessions of the agents the session started and no others", async () => {
    const child = agent("child");
    const known = lineage([agentEntry(child, "running")]);
    await known.load();
    assert.equal(known.owns(child.sessionId), true);
    assert.equal(known.owns("someone-else"), false);
  });

  it("calls a review of any other session foreign", async () => {
    const known = lineage([agentEntry(agent("child-foreign"), "completed")]);
    assert.deepEqual(await known.judge("someone-else", A), {
      kind: "foreign",
    });
  });

  it("hands over the review of an ended agent that did not see the outcome", async () => {
    const child = agent("child-unseen");
    writeTranscript(child, [
      bashCall("c1", 'pinrail ask "Q?" --yes-no --timeout 1'),
      bashResult("c1", `pinrail: review ${A} is still pending.`, true),
    ]);
    const known = lineage([agentEntry(child, "completed")]);
    assert.deepEqual(await known.judge(child.sessionId, A), {
      kind: "unseen",
      agent: { id: child.id, description: child.description, via: undefined },
    });
  });

  it("finds agents a child started through its transcript, to any depth, and names the agent of this session that started them", async () => {
    const child = agent("child-deep");
    const grandchild = agent("grandchild-deep");
    const great = agent("great-deep");
    writeTranscript(child, [agentEntry(grandchild, "completed")]);
    writeTranscript(grandchild, [agentEntry(great, "completed")]);
    const known = lineage([agentEntry(child, "completed")]);
    assert.deepEqual(await known.judge(grandchild.sessionId, A), {
      kind: "unseen",
      agent: {
        id: grandchild.id,
        description: grandchild.description,
        via: via(child),
      },
    });
    assert.deepEqual(await known.judge(great.sessionId, A), {
      kind: "unseen",
      agent: {
        id: great.id,
        description: great.description,
        via: via(child),
      },
    });
  });

  it("holds an agent's review while it and every agent above it is running", async () => {
    const child = agent("child-live");
    const grandchild = agent("grandchild-live");
    writeTranscript(child, [agentEntry(grandchild, "running")]);

    const bothRunning = lineage([agentEntry(child, "running")]);
    assert.deepEqual(await bothRunning.judge(grandchild.sessionId, A), {
      kind: "live",
    });

    const parentEnded = lineage([agentEntry(child, "completed")]);
    assert.equal(
      (await parentEnded.judge(grandchild.sessionId, A)).kind,
      "unseen"
    );
  });

  it("uses the latest record of an agent", async () => {
    const child = agent("child-latest");
    const known = lineage([
      agentEntry(child, "running"),
      agentEntry(child, "stopped"),
    ]);
    assert.equal((await known.judge(child.sessionId, A)).kind, "unseen");
  });

  it("stops at agents that start each other in a loop", async () => {
    const first = agent("loop-first");
    const second = agent("loop-second");
    writeTranscript(first, [agentEntry(second, "completed")]);
    writeTranscript(second, [agentEntry(first, "completed")]);
    const known = lineage([agentEntry(first, "completed")]);
    await known.load();
    assert.equal(known.owns(second.sessionId), true);
  });

  it("keeps one snapshot of the agents until it expires", async () => {
    const child = agent("child-snapshot");
    const entries: unknown[] = [agentEntry(child, "running")];
    const known = new Lineage(() => entries, new TranscriptReader());
    assert.equal((await known.judge(child.sessionId, A)).kind, "live");
    entries.push(agentEntry(child, "completed"));
    assert.equal((await known.judge(child.sessionId, A)).kind, "live");
    known.expire();
    assert.equal((await known.judge(child.sessionId, A)).kind, "unseen");
  });

  it("calls the outcome seen once the agent's transcript shows it, running or not", async () => {
    const child = agent("child-saw");
    const path = writeTranscript(child, [
      bashCall("c1", 'pinrail ask "Q?" --yes-no --timeout 1'),
      bashResult("c1", `pinrail: review ${A} is still pending.`, true),
    ]);
    const known = lineage([agentEntry(child, "running")]);
    assert.equal((await known.judge(child.sessionId, A)).kind, "live");
    appendTranscript(path, [
      bashCall("c2", `pinrail wait ${A}`),
      bashResult("c2", `${A} · decided · Q?`, false),
    ]);
    assert.deepEqual(await known.judge(child.sessionId, A), { kind: "seen" });
  });
});
