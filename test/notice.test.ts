import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { noticeText } from "../src/notice.ts";
import type { Outcome } from "../src/tracker.ts";

const decided: Outcome = {
  id: "r_01M8QDYE8FFD8QPGR000000001",
  status: "decided",
  text: "r_01M8QDYE8FFD8QPGR000000001 · decided · Probe one?\n\noutcome: 1 answered\n\n> not now\n\n## Answers\n\n1. Probe one?\nno",
};
const discarded: Outcome = {
  id: "r_01M8QDYE8FFD8QPGR000000002",
  status: "discarded",
  text: "r_01M8QDYE8FFD8QPGR000000002 · discarded · Third probe?\nquestions · discarded by pi: wrong question",
};

describe("noticeText", () => {
  it("opens by saying Pinrail answered while the agent was not waiting", () => {
    const first = noticeText([decided]).split("\n")[0];
    assert.match(first, /^Pinrail answered while you were not waiting/);
  });

  it("gives a decided review's Markdown and tells the agent to act on it", () => {
    const text = noticeText([decided]);
    assert.ok(text.includes(decided.text));
    assert.match(text, /Do what the person decided/);
    assert.match(text, /undecided as not approved/);
  });

  it("tells the agent to stop and not ask again after a discard", () => {
    const text = noticeText([discarded]);
    assert.ok(text.includes(discarded.text));
    assert.match(text, /Stop the work it was about/);
    assert.match(text, /do not ask again/);
  });

  it("says nobody decided after a withdrawal or an expiry", () => {
    for (const status of ["withdrawn", "expired"] as const) {
      const text = noticeText([
        { id: "r_1", status, text: `r_1 · ${status} · Q` },
      ]);
      assert.match(text, /Nobody decided/);
    }
  });

  it("carries every outcome in one message", () => {
    const text = noticeText([decided, discarded]);
    assert.ok(text.includes(decided.text));
    assert.ok(text.includes(discarded.text));
    assert.equal(text.match(/^Pinrail answered/gm)?.length, 1);
  });
});
