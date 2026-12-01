import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
  PendingReview,
  PinrailClient,
  Resolution,
} from "../src/pinrail.ts";
import { createWatch } from "../src/watch.ts";
import { FakePi, FakeSession, waitFor } from "./support/fakePi.ts";

const A = "r_01M8QDYE8FFD8QPGR000000001";
const B = "r_01M8QDYE8FFD8QPGR000000002";
const SESSION = "session-under-test";

class FakeClient implements PinrailClient {
  readonly reviews = new Map<string, Resolution>();
  pendingCalls = 0;
  inPending = 0;
  maxInPending = 0;
  pendingDelayMs = 0;
  pendingError: Error | undefined;

  add(
    id: string,
    status: Resolution["status"],
    session: string | null = SESSION
  ): void {
    this.reviews.set(id, {
      id,
      session,
      status,
      text: `${id} · ${status} · Q`,
    });
  }

  async pending(): Promise<PendingReview[] | undefined> {
    this.pendingCalls += 1;
    this.inPending += 1;
    this.maxInPending = Math.max(this.maxInPending, this.inPending);
    try {
      if (this.pendingDelayMs) {
        await new Promise((resolve) =>
          setTimeout(resolve, this.pendingDelayMs)
        );
      }
      if (this.pendingError) throw this.pendingError;
      return [...this.reviews.values()]
        .filter((review) => review.status === "pending")
        .map(({ id, session }) => ({ id, session }));
    } finally {
      this.inPending -= 1;
    }
  }

  show(id: string): Promise<Resolution | undefined> {
    return Promise.resolve(this.reviews.get(id));
  }
}

function start(client: FakeClient, session = new FakeSession(SESSION)) {
  const fake = new FakePi(session);
  createWatch(fake.api, { client, pollMs: 20 });
  return fake;
}

async function polls(client: FakeClient, count: number): Promise<void> {
  const target = client.pendingCalls + count;
  await waitFor("polls", () => client.pendingCalls >= target);
}

describe("createWatch", () => {
  it("does nothing outside the TUI", async () => {
    const client = new FakeClient();
    client.add(A, "pending");
    const fake = start(client);
    fake.mode = "rpc";
    await fake.startSession();
    client.add(A, "decided");
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(client.pendingCalls, 0);
    assert.equal(fake.messages.length, 0);
    assert.deepEqual(fake.session.entries, []);
  });

  it("delivers two outcomes found in one poll as one message", async () => {
    const client = new FakeClient();
    client.add(A, "pending");
    client.add(B, "pending");
    const fake = start(client);
    await fake.startSession();
    await waitFor("both tracked", () => fake.session.entries.length === 2);
    client.add(A, "decided");
    client.add(B, "discarded");
    await waitFor("the notice", () => fake.messages.length > 0);
    await polls(client, 3);
    assert.equal(fake.messages.length, 1);
    assert.match(fake.messages[0].message.content, new RegExp(A));
    assert.match(fake.messages[0].message.content, new RegExp(B));
  });

  it("delivers a review whose show reports no session after the agent submitted it", async () => {
    const client = new FakeClient();
    client.add(A, "pending", null);
    const fake = start(client);
    await fake.startSession();
    await fake.toolStarts("c1", "pinrail ask Q --timeout 1");
    await fake.toolEnds(
      "c1",
      `pinrail: review ${A} submitted for no work item; waiting for the answers\npinrail: timed out after 1s, review ${A} is still pending.`,
      true
    );
    client.add(A, "decided", null);
    await waitFor("the notice", () => fake.messages.length > 0);
    assert.equal(fake.messages.length, 1);
  });

  it("drops a tracked review that turns out to belong to another session", async () => {
    const client = new FakeClient();
    client.add(A, "pending", "someone-else");
    const fake = start(client);
    await fake.startSession();
    await fake.toolStarts("c1", `pinrail wait ${A} --timeout 1`);
    await fake.toolEnds(
      "c1",
      `pinrail: timed out after 1s, review ${A} is still pending.`,
      true
    );
    client.add(A, "decided", "someone-else");
    await polls(client, 4);
    assert.equal(fake.messages.length, 0);
  });

  it("is not blocked by a pinrail call that never ended once the agent is idle", async () => {
    const client = new FakeClient();
    client.add(A, "pending");
    const fake = start(client);
    await fake.startSession();
    await fake.toolStarts("stuck", "pinrail wait something");
    await waitFor("A tracked", () => fake.session.entries.length > 0);
    client.add(A, "decided");
    await waitFor("the notice", () => fake.messages.length > 0);
    assert.deepEqual(fake.messages[0].options, { triggerTurn: true });
  });

  it("holds while a pinrail call is in flight and the agent is busy", async () => {
    const client = new FakeClient();
    client.add(A, "pending");
    const fake = start(client);
    await fake.startSession();
    await waitFor("A tracked", () => fake.session.entries.length > 0);
    fake.idle = false;
    await fake.toolStarts("c1", "pinrail ask other");
    client.add(A, "decided");
    await polls(client, 4);
    assert.equal(fake.messages.length, 0);
    await fake.toolEnds("c1", "no", false);
    assert.equal(fake.messages.length, 1);
    assert.deepEqual(fake.messages[0].options, { deliverAs: "steer" });
  });

  it("never runs two polls at once", async () => {
    const client = new FakeClient();
    client.pendingDelayMs = 80;
    const fake = start(client);
    await fake.startSession();
    await polls(client, 3);
    assert.equal(client.maxInPending, 1);
    await fake.shutdownSession();
  });

  it("ignores a poll still in flight when the session shuts down", async () => {
    const client = new FakeClient();
    client.add(A, "pending");
    client.pendingDelayMs = 100;
    const fake = start(client);
    await fake.startSession();
    await waitFor(
      "first poll to return",
      () => fake.session.entries.length > 0
    );
    client.add(A, "decided");
    await waitFor("a poll in flight", () => client.inPending > 0);
    await fake.shutdownSession();
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(fake.messages.length, 0);
    assert.equal(client.pendingCalls < 8, true);
  });

  it("reports a failing client once per distinct message and keeps polling", async () => {
    const client = new FakeClient();
    client.pendingError = new Error("boom");
    const fake = start(client);
    await fake.startSession();
    await polls(client, 4);
    assert.deepEqual(fake.notifications, ["pinrail-watch: boom"]);
    client.pendingError = new Error("bang");
    await polls(client, 3);
    assert.deepEqual(fake.notifications, [
      "pinrail-watch: boom",
      "pinrail-watch: bang",
    ]);
  });

  it("keeps an outcome unseen and retries when the message cannot be sent", async () => {
    const client = new FakeClient();
    client.add(A, "pending");
    const fake = start(client);
    await fake.startSession();
    await waitFor("A tracked", () => fake.session.entries.length > 0);
    fake.sendError = new Error("session is gone");
    client.add(A, "decided");
    await waitFor(
      "the failure to be reported",
      () => fake.notifications.length > 0
    );
    assert.equal(fake.messages.length, 0);
    fake.sendError = undefined;
    await waitFor("the retry", () => fake.messages.length > 0);
    await polls(client, 3);
    assert.equal(fake.messages.length, 1);
  });

  it("ignores session entries it did not write or cannot parse", async () => {
    const client = new FakeClient();
    const session = new FakeSession(SESSION);
    session.entries.push(
      {
        type: "custom",
        customType: "other",
        data: { id: A, phase: "pending" },
      },
      {
        type: "custom",
        customType: "pinrail-watch",
        data: { id: A, phase: "weird" },
      },
      { type: "custom", customType: "pinrail-watch", data: "text" },
      { type: "custom", customType: "pinrail-watch", data: undefined }
    );
    client.add(A, "decided");
    const fake = start(client, session);
    await fake.startSession();
    await polls(client, 3);
    assert.equal(fake.messages.length, 0);
  });
});
