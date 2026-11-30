import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Outcome, Tracker } from "../src/tracker.ts";

const A = "r_01M8QDYE8FFD8QPGR000000001";
const B = "r_01M8QDYE8FFD8QPGR000000002";

const decided = (id: string): Outcome => ({
  id,
  status: "decided",
  text: `${id} answer`,
});

describe("Tracker", () => {
  it("tracks an unknown review as pending and reports the record to persist", () => {
    const tracker = new Tracker();
    assert.deepEqual(tracker.track(A), { id: A, phase: "pending" });
    assert.deepEqual(tracker.pendingIds(), [A]);
  });

  it("changes nothing when a known review is tracked again", () => {
    const tracker = new Tracker();
    tracker.track(A);
    assert.equal(tracker.track(A), undefined);
    tracker.see(A);
    assert.equal(tracker.track(A), undefined);
    assert.deepEqual(tracker.pendingIds(), []);
  });

  it("holds a resolved outcome as unseen until it is delivered once", () => {
    const tracker = new Tracker();
    tracker.track(A);
    tracker.resolve(decided(A));
    assert.deepEqual(tracker.unseen(), [decided(A)]);
    assert.deepEqual(tracker.pendingIds(), []);
    assert.deepEqual(tracker.deliver([A]), [{ id: A, phase: "done" }]);
    assert.deepEqual(tracker.unseen(), []);
    assert.deepEqual(tracker.deliver([A]), []);
  });

  it("drops an unseen outcome when the agent sees the review first", () => {
    const tracker = new Tracker();
    tracker.track(A);
    tracker.resolve(decided(A));
    assert.deepEqual(tracker.see(A), { id: A, phase: "done" });
    assert.deepEqual(tracker.unseen(), []);
  });

  it("records an unknown review as done so a later poll never tracks it", () => {
    const tracker = new Tracker();
    assert.deepEqual(tracker.see(A), { id: A, phase: "done" });
    assert.equal(tracker.track(A), undefined);
    assert.equal(tracker.see(A), undefined);
    assert.deepEqual(tracker.pendingIds(), []);
  });

  it("ignores a resolution for a review that is unknown or already done", () => {
    const tracker = new Tracker();
    tracker.resolve(decided(A));
    tracker.see(B);
    tracker.resolve(decided(B));
    assert.deepEqual(tracker.unseen(), []);
  });

  it("delivers only the ids it was given", () => {
    const tracker = new Tracker();
    for (const id of [A, B]) {
      tracker.track(id);
      tracker.resolve(decided(id));
    }
    assert.deepEqual(tracker.deliver([A]), [{ id: A, phase: "done" }]);
    assert.deepEqual(tracker.unseen(), [decided(B)]);
  });

  it("restores the last record per id", () => {
    const tracker = new Tracker();
    tracker.restore([
      { id: A, phase: "pending" },
      { id: B, phase: "pending" },
      { id: A, phase: "done" },
    ]);
    assert.deepEqual(tracker.pendingIds(), [B]);
    assert.equal(tracker.track(A), undefined);
    assert.deepEqual(tracker.unseen(), []);
  });

  it("forgets earlier state when restored again", () => {
    const tracker = new Tracker();
    tracker.track(A);
    tracker.restore([]);
    assert.deepEqual(tracker.pendingIds(), []);
    assert.deepEqual(tracker.track(A), { id: A, phase: "pending" });
  });
});
