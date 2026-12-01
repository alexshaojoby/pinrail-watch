import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mentionsPinrail, readEvidence } from "../src/evidence.ts";

const A = "r_01M8QDYE8FFD8QPGR000000001";
const B = "r_01M8QDYE8FFD8QPGR000000002";

const submittedBlocking = (id: string) =>
  `pinrail: review ${id} submitted for no work item; waiting for the answers\n`;
const submittedWithoutWaiting = (id: string) =>
  `pinrail: review ${id} submitted for no work item\n${id} · pending · No wait\nfeedback · pending since 2026-11-30 15:55\n\nWait for the decision: pinrail wait ${id}\n`;
const timedOut = (id: string) =>
  `pinrail: timed out after 1s, review ${id} is still pending. To keep waiting, run: pinrail wait ${id} --timeout 1\n`;
const discardedMarkdown = (id: string) =>
  `${id} · discarded · Third probe?\nquestions · discarded by pi at 2026-11-30 15:51, with \`pinrail discard\`, from agent session 01a22eb9-…: wrong question\n`;

describe("mentionsPinrail", () => {
  it("matches the command in plain, prefixed, absolute, and chained forms", () => {
    assert.equal(mentionsPinrail('pinrail ask "ok?" --yes-no'), true);
    assert.equal(
      mentionsPinrail("PINRAIL_URL=http://x pinrail wait r_1"),
      true
    );
    assert.equal(
      mentionsPinrail("/Users/me/.local/bin/pinrail show r_1"),
      true
    );
    assert.equal(mentionsPinrail("cd /tmp && pinrail list --all"), true);
  });

  it("ignores commands that only share a prefix with the name", () => {
    assert.equal(
      mentionsPinrail("cd local-packages/pinrail-watch && npm test"),
      false
    );
    assert.equal(mentionsPinrail("ls"), false);
  });
});

describe("readEvidence", () => {
  it("tracks a review whose wait timed out and leaves it unseen", () => {
    const output =
      submittedBlocking(A) + timedOut(A) + "\nCommand exited with code 4";
    assert.deepEqual(readEvidence("pinrail ask Q --timeout 1", output, true), {
      submitted: [A],
      seen: [],
    });
  });

  it("marks a blocking call that succeeded as seen", () => {
    const output = submittedBlocking(A) + "no\nNote: not now\n";
    assert.deepEqual(readEvidence("pinrail ask Q --yes-no", output, false), {
      submitted: [A],
      seen: [A],
    });
  });

  it("does not mark a backgrounded blocking ask as seen", () => {
    const output = submittedBlocking(A);
    for (const command of [
      "pinrail ask Q --yes-no &",
      "pinrail ask Q --yes-no > out.txt 2>&1 & echo started",
      "nohup pinrail ask Q --yes-no",
      "setsid pinrail ask Q",
      "pinrail ask Q & disown",
    ]) {
      assert.deepEqual(readEvidence(command, output, false), {
        submitted: [A],
        seen: [],
      });
    }
  });

  it("still marks a blocking ask with redirections or && as seen", () => {
    const output = submittedBlocking(A) + "yes\n";
    for (const command of [
      "pinrail ask Q --yes-no 2>&1",
      "pinrail ask Q --yes-no &> out.txt; cat out.txt",
      "cd /repo && pinrail ask Q --yes-no && echo ok",
    ]) {
      assert.deepEqual(readEvidence(command, output, false), {
        submitted: [A],
        seen: [A],
      });
    }
  });

  it("does not mark a submit without --wait as seen", () => {
    const output = submittedWithoutWaiting(A);
    assert.deepEqual(
      readEvidence("pinrail submit feedback --data p.json", output, false),
      {
        submitted: [A],
        seen: [],
      }
    );
  });

  it("marks a discarded review as seen from the declined line", () => {
    const output =
      submittedBlocking(A) +
      "pinrail: pi declined to answer: wrong question. Stop the work the questions were about.\n";
    assert.deepEqual(readEvidence("pinrail ask Q", output, true), {
      submitted: [A],
      seen: [A],
    });
  });

  it("marks a withdrawn review as seen from the withdrawn line", () => {
    const output =
      submittedBlocking(A) +
      `pinrail: review ${A} was withdrawn, not decided\n`;
    assert.deepEqual(readEvidence("pinrail ask Q", output, true), {
      submitted: [A],
      seen: [A],
    });
  });

  it("proves nothing about a call that errored without a marker", () => {
    const output = submittedBlocking(A) + "Command timed out after 5 seconds";
    assert.deepEqual(readEvidence("pinrail ask Q", output, true), {
      submitted: [A],
      seen: [],
    });
  });

  it("marks every id printed as a terminal heading as seen", () => {
    const decided = `${B} · decided · Probe one?\nquestions · decided by pi\noutcome: 1 answered\n`;
    const output = discardedMarkdown(A) + decided;
    assert.deepEqual(
      readEvidence("pinrail show A; pinrail show B", output, false),
      {
        submitted: [],
        seen: [A, B],
      }
    );
  });

  it("does not mark a pending heading as seen", () => {
    const output = `${A} · pending · Probe one?\nquestions · pending since 2026-11-30 15:55\n`;
    assert.deepEqual(readEvidence(`pinrail show ${A}`, output, false), {
      submitted: [],
      seen: [],
    });
  });

  it("keeps an id pending when its wait timed out in the same call as another that was answered", () => {
    const output =
      submittedBlocking(A) + "yes\n" + submittedBlocking(B) + timedOut(B);
    assert.deepEqual(
      readEvidence("pinrail ask A && pinrail ask B", output, true),
      {
        submitted: [A, B],
        seen: [],
      }
    );
  });

  it("marks the id of a successful withdraw or discard command as seen", () => {
    assert.deepEqual(
      readEvidence(
        `pinrail withdraw ${A} --reason "no longer needed"`,
        "",
        false
      ).seen,
      [A]
    );
    assert.deepEqual(
      readEvidence(
        `PINRAIL_URL=http://x pinrail discard --reason x ${B}`,
        "",
        false
      ).seen,
      [B]
    );
  });

  it("ignores the id of a withdraw command that failed", () => {
    assert.deepEqual(
      readEvidence(`pinrail withdraw ${A}`, "pinrail: refused", true).seen,
      []
    );
  });

  it("reads nothing from unrelated output", () => {
    assert.deepEqual(readEvidence("pinrail status --note hi", "ok\n", false), {
      submitted: [],
      seen: [],
    });
  });
});
