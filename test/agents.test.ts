import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { latestRecords, parseAgentRecord } from "../src/agents.ts";

function entry(
  id: string,
  status: string,
  overrides: Record<string, unknown> = {}
) {
  return {
    type: "custom",
    customType: "pstack-agents",
    data: {
      agent: {
        id,
        description: `task ${id}`,
        sessionId: `session-${id}`,
        sessionDir: `/state/${id}`,
        subagentType: "pstack:poteto-agent",
        ...overrides,
      },
      status,
    },
  };
}

describe("parseAgentRecord", () => {
  it("reads the agent identity and whether it is still running", () => {
    assert.deepEqual(parseAgentRecord(entry("a1", "running")), {
      id: "a1",
      description: "task a1",
      sessionId: "session-a1",
      sessionDir: "/state/a1",
      running: true,
    });
    for (const status of ["completed", "failed", "stopped"]) {
      assert.equal(parseAgentRecord(entry("a1", status))?.running, false);
    }
  });

  it("treats a status it does not know as ended", () => {
    assert.equal(parseAgentRecord(entry("a1", "interrupted"))?.running, false);
  });

  it("ignores entries that are not complete pstack agent records", () => {
    const valid = entry("a1", "running");
    const candidates: unknown[] = [
      undefined,
      "text",
      { ...valid, customType: "pinrail-watch" },
      { ...valid, type: "message" },
      { ...valid, data: undefined },
      { ...valid, data: { ...valid.data, status: undefined } },
      { ...valid, data: { ...valid.data, agent: "a1" } },
      entry("a1", "running", { sessionId: 7 }),
      entry("a1", "running", { sessionDir: undefined }),
      entry("a1", "running", { description: undefined }),
      entry("a1", "running", { id: undefined }),
    ];
    for (const candidate of candidates) {
      assert.equal(parseAgentRecord(candidate), undefined);
    }
  });
});

describe("latestRecords", () => {
  it("keeps the last record written for each agent", () => {
    const records = latestRecords([
      entry("a1", "running"),
      entry("a2", "running"),
      { type: "custom", customType: "other", data: {} },
      entry("a1", "completed"),
    ]);
    assert.deepEqual(
      records.map(({ id, running }) => [id, running]),
      [
        ["a1", false],
        ["a2", true],
      ]
    );
  });
});
