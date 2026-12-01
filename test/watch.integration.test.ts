import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { REVIEW_ID } from "../src/evidence.ts";
import { cliClient } from "../src/pinrail.ts";
import { createWatch } from "../src/watch.ts";
import {
  type FakeEntry,
  FakePi,
  FakeSession,
  afterPolls,
  countingClient,
  waitFor,
} from "./support/fakePi.ts";
import { tempDir } from "./support/tempDir.ts";
import {
  type TestAgent,
  agentEntry,
  bashCall,
  bashResult,
  writeTranscript,
} from "./support/transcripts.ts";
import {
  PinrailServer,
  appInstalled,
  freePort,
  isolatedEnv,
  runShell,
} from "./support/pinrailServer.ts";

const POLL_MS = 100;
const YES = `'{"answers":[{"id":"q1","yes":true}]}'`;
const FEEDBACK_PAYLOAD = `'{"description":"d","groups":[{"id":"g1","title":"G","questions":[{"id":"q1","type":"boolean","prompt":"Ship it?"}]}]}'`;
const FEEDBACK_DECISION = `'{"answers":[{"question_id":"q1","answer":true,"comment":"fine"}],"unanswered":[],"excluded":[]}'`;

let server: PinrailServer;
let sequence = 0;
const watches: FakePi[] = [];

function uniqueId(prefix: string): string {
  sequence += 1;
  return `${prefix}-${sequence}-${Math.random().toString(36).slice(2, 8)}`;
}

function startWatch(
  session = new FakeSession(uniqueId("session")),
  client = countingClient(cliClient({ env: server.env(uniqueId("watcher")) }))
) {
  const fake = new FakePi(session);
  createWatch(fake.api, { client, pollMs: POLL_MS });
  watches.push(fake);
  return { fake, session, client };
}

function toolText(output: string, exitCode: number): string {
  return exitCode === 0
    ? output
    : `${output}\n\nCommand exited with code ${exitCode}`;
}

async function agentBash(
  fake: FakePi,
  toolCallId: string,
  command: string
): Promise<{ output: string; exitCode: number }> {
  await fake.toolStarts(toolCallId, command);
  const result = await runShell(command, server.env(fake.session.id));
  await fake.toolEnds(
    toolCallId,
    toolText(result.output, result.exitCode),
    result.exitCode !== 0
  );
  return result;
}

function idIn(output: string): string {
  const match = output.match(REVIEW_ID);
  assert.ok(match, `no review id in: ${output}`);
  return match[0];
}

async function person(command: string): Promise<void> {
  const result = await runShell(command, server.env("person"));
  assert.equal(result.exitCode, 0, result.output);
}

function decide(id: string, note: string): Promise<void> {
  return person(`pinrail decide ${id} --data ${YES} --note "${note}"`);
}

function trackedPending(fake: FakePi, id: string): boolean {
  return fake.session.entries.some(
    (entry) =>
      (entry.data as { id?: string; phase?: string }).id === id &&
      (entry.data as { phase?: string }).phase === "pending"
  );
}

async function askTimedOut(
  sessionId: string,
  title: string
): Promise<{ id: string; command: string; output: string }> {
  const command = `pinrail ask "${title}" --yes-no --timeout 1`;
  const result = await runShell(command, server.env(sessionId));
  assert.equal(result.exitCode, 4, result.output);
  return { id: idIn(result.output), command, output: result.output };
}

async function askWithoutTool(
  sessionId: string,
  title: string
): Promise<string> {
  return (await askTimedOut(sessionId, title)).id;
}

function newAgent(description: string): TestAgent {
  return {
    id: uniqueId("a"),
    description,
    sessionId: uniqueId("child"),
    sessionDir: join(tempDir("pinrail-watch-agents-"), "agents"),
  };
}

function parentWith(...agents: Array<[TestAgent, string]>): FakeSession {
  const parent = new FakeSession(uniqueId("session"));
  for (const [agent, status] of agents) {
    parent.entries.push(agentEntry(agent, status));
  }
  return parent;
}

async function writeTimedOutAsk(
  agent: TestAgent,
  ask: { command: string; output: string },
  extra: unknown[] = []
): Promise<void> {
  writeTranscript(agent, [
    bashCall("call-1", ask.command),
    bashResult("call-1", toolText(ask.output, 4), true),
    ...extra,
  ]);
}

function watchRecords(fake: FakePi): FakeEntry[] {
  return fake.session.entries.filter(
    (entry) => entry.customType === "pinrail-watch"
  );
}

before(async () => {
  if (!appInstalled) return;
  server = await PinrailServer.start();
  const installed = await runShell(
    "pinrail plugins install feedback",
    server.env("installer")
  );
  assert.equal(installed.exitCode, 0, installed.output);
});

afterEach(async () => {
  for (const fake of watches.splice(0)) await fake.shutdownSession();
});

after(async () => {
  if (server) await server.stop();
});

describe(
  "pinrail-watch against an isolated Pinrail server",
  {
    skip: !appInstalled && "Pinrail.app is not installed",
  },
  () => {
    it("1. delivers the answer to a timed-out ask once, starting a turn when idle", async () => {
      const { fake, client } = startWatch();
      await fake.startSession();
      const ask = await agentBash(
        fake,
        "call-1",
        'pinrail ask "Timed out one?" --yes-no --timeout 1'
      );
      assert.equal(ask.exitCode, 4);
      const id = idIn(ask.output);
      assert.ok(trackedPending(fake, id));

      await decide(id, "go ahead one");
      await waitFor("the notice", () => fake.messages.length > 0);
      await afterPolls(client, 3);

      assert.equal(fake.messages.length, 1);
      const [{ message, options }] = fake.messages;
      assert.deepEqual(options, { triggerTurn: true });
      assert.equal(message.customType, "pinrail-answer");
      assert.equal(message.display, true);
      assert.ok(message.content.includes(id));
      assert.match(message.content, /go ahead one/);
      assert.match(message.content, /\nyes\n/);
    });

    it("1b. delivers the answer to a submit that never waited", async () => {
      const { fake, client } = startWatch();
      await fake.startSession();
      const submit = await agentBash(
        fake,
        "call-1b",
        `pinrail submit feedback --title "No wait" --data ${FEEDBACK_PAYLOAD}`
      );
      assert.equal(submit.exitCode, 0, submit.output);
      const id = idIn(submit.output);
      assert.ok(trackedPending(fake, id));
      await afterPolls(client, 2);
      assert.equal(fake.messages.length, 0);

      await person(
        `pinrail decide ${id} --data ${FEEDBACK_DECISION} --note "ship it"`
      );
      await waitFor("the notice", () => fake.messages.length > 0);
      await afterPolls(client, 3);

      assert.equal(fake.messages.length, 1);
      assert.deepEqual(fake.messages[0].options, { triggerTurn: true });
      assert.match(fake.messages[0].message.content, /ship it/);
      assert.match(fake.messages[0].message.content, /Ship it\?\*\* — yes/);
    });

    it("2. delivers the answer to a question the agent never waited on", async () => {
      const { fake, session, client } = startWatch();
      await fake.startSession();
      const id = await askWithoutTool(session.id, "Never waited?");
      await waitFor("the poll to find it", () => trackedPending(fake, id));

      await decide(id, "answered anyway");
      await waitFor("the notice", () => fake.messages.length > 0);
      await afterPolls(client, 3);

      assert.equal(fake.messages.length, 1);
      assert.match(fake.messages[0].message.content, /answered anyway/);
      assert.deepEqual(fake.messages[0].options, { triggerTurn: true });
    });

    it("3. stays silent when the agent's own blocking ask returns the answer", async () => {
      const { fake, client } = startWatch();
      await fake.startSession();
      fake.idle = false;
      const command = 'pinrail ask "Blocking one?" --yes-no';
      await fake.toolStarts("call-3", command);
      const running = runShell(command, server.env(fake.session.id));
      await waitFor("the question to be tracked", () =>
        fake.session.entries.some(
          (entry) => (entry.data as { phase?: string }).phase === "pending"
        )
      );
      const id = (fake.session.entries[0].data as { id: string }).id;

      await decide(id, "not now");
      const result = await running;
      assert.equal(result.exitCode, 0, result.output);
      await afterPolls(client, 3);
      assert.equal(fake.messages.length, 0);

      await fake.toolEnds("call-3", toolText(result.output, 0), false);
      await afterPolls(client, 4);
      assert.equal(fake.messages.length, 0);
    });

    it("4. steers the agent when it is busy and nothing is in flight", async () => {
      const { fake, session, client } = startWatch();
      await fake.startSession();
      fake.idle = false;
      const id = await askWithoutTool(session.id, "Busy one?");
      await waitFor("the poll to find it", () => trackedPending(fake, id));

      await decide(id, "while busy");
      await waitFor("the notice", () => fake.messages.length > 0);
      await afterPolls(client, 3);

      assert.equal(fake.messages.length, 1);
      assert.deepEqual(fake.messages[0].options, { deliverAs: "steer" });
      assert.match(fake.messages[0].message.content, /while busy/);
    });

    it("5. holds a notice while another pinrail call is in flight, then delivers it", async () => {
      const { fake, session, client } = startWatch();
      await fake.startSession();
      fake.idle = false;
      const idA = await askWithoutTool(session.id, "Review A?");
      await waitFor("A to be tracked", () => trackedPending(fake, idA));

      const commandB = 'pinrail ask "Review B?" --yes-no';
      await fake.toolStarts("call-b", commandB);
      const runningB = runShell(commandB, server.env(session.id));
      await waitFor("B to be tracked", () =>
        fake.session.entries.some(
          (entry) =>
            (entry.data as { id: string }).id !== idA &&
            (entry.data as { phase: string }).phase === "pending"
        )
      );

      await decide(idA, "answer for A");
      await afterPolls(client, 4);
      assert.equal(fake.messages.length, 0);

      const idB = (
        fake.session.entries.find(
          (entry) => (entry.data as { id: string }).id !== idA
        )!.data as { id: string }
      ).id;
      await decide(idB, "answer for B");
      const resultB = await runningB;
      assert.equal(resultB.exitCode, 0, resultB.output);
      await fake.toolEnds("call-b", toolText(resultB.output, 0), false);
      await afterPolls(client, 3);

      assert.equal(fake.messages.length, 1);
      assert.match(fake.messages[0].message.content, /answer for A/);
      assert.doesNotMatch(fake.messages[0].message.content, /answer for B/);
    });

    it("6a. tells the agent to stop after a discard, once", async () => {
      const { fake, session, client } = startWatch();
      await fake.startSession();
      const id = await askWithoutTool(session.id, "Discarded one?");
      await waitFor("the poll to find it", () => trackedPending(fake, id));

      await person(`pinrail discard ${id} --reason "wrong question"`);
      await waitFor("the notice", () => fake.messages.length > 0);
      await afterPolls(client, 3);

      assert.equal(fake.messages.length, 1);
      const { content } = fake.messages[0].message;
      assert.match(content, /discarded/);
      assert.match(content, /wrong question/);
      assert.match(content, /Stop the work it was about/);
      assert.match(content, /do not ask again/);
    });

    it("6b. stays silent when the agent withdraws the review itself", async () => {
      const { fake, session, client } = startWatch();
      await fake.startSession();
      const id = await askWithoutTool(session.id, "Withdrawn by me?");
      await waitFor("the poll to find it", () => trackedPending(fake, id));

      fake.idle = false;
      const withdraw = await agentBash(
        fake,
        "call-6b",
        `pinrail withdraw ${id} --reason "no longer needed"`
      );
      assert.equal(withdraw.exitCode, 0, withdraw.output);
      fake.idle = true;
      await afterPolls(client, 4);

      assert.equal(fake.messages.length, 0);
    });

    it("7. redelivers after a restart until the notice is delivered, then never again", async () => {
      const first = startWatch();
      await first.fake.startSession();
      const id = await askWithoutTool(first.session.id, "Across restart?");
      await waitFor("the poll to find it", () =>
        trackedPending(first.fake, id)
      );
      await first.fake.shutdownSession();

      await decide(id, "decided while away");

      const second = startWatch(first.session);
      await second.fake.startSession();
      await waitFor("the notice", () => second.fake.messages.length > 0);
      await afterPolls(second.client, 3);
      assert.equal(second.fake.messages.length, 1);
      assert.match(
        second.fake.messages[0].message.content,
        /decided while away/
      );
      await second.fake.shutdownSession();

      const third = startWatch(first.session);
      await third.fake.startSession();
      await afterPolls(third.client, 3);
      assert.equal(third.fake.messages.length, 0);
      assert.equal(first.fake.messages.length, 0);
    });

    it("8. ignores another session's review", async () => {
      const { fake, client } = startWatch();
      await fake.startSession();
      const otherId = await askWithoutTool(
        uniqueId("someone-else"),
        "Not mine?"
      );
      await afterPolls(client, 2);
      assert.equal(trackedPending(fake, otherId), false);

      await decide(otherId, "for someone else");
      await afterPolls(client, 3);

      assert.equal(fake.messages.length, 0);
      assert.deepEqual(fake.session.entries, []);
    });

    it("8b. ignores another session's review the agent waited on without an answer", async () => {
      const { fake, client } = startWatch();
      await fake.startSession();
      const otherId = await askWithoutTool(
        uniqueId("someone-else"),
        "Not mine either?"
      );
      fake.idle = false;
      await agentBash(fake, "call-8b", `pinrail wait ${otherId} --timeout 1`);
      fake.idle = true;
      await afterPolls(client, 2);

      await decide(otherId, "for someone else");
      await afterPolls(client, 3);

      assert.equal(fake.messages.length, 0);
    });

    describe("9. server down", () => {
      function spyBin(): { bin: string; calls: () => string[] } {
        const dir = tempDir("pinrail-watch-spy-");
        const bin = join(dir, "pinrail");
        const log = join(dir, "calls.log");
        writeFileSync(
          bin,
          `#!/bin/sh\necho "$*" >> ${JSON.stringify(log)}\nexec pinrail "$@"\n`
        );
        chmodSync(bin, 0o755);
        return {
          bin,
          calls: () =>
            existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [],
        };
      }

      it("a closed port: no throw, no notice, no notify, always --url, no server started", async () => {
        const dataDir = tempDir("pinrail-watch-closed-");
        const url = `http://127.0.0.1:${await freePort()}`;
        const spy = spyBin();
        const client = countingClient(
          cliClient({
            bin: spy.bin,
            env: isolatedEnv({
              PINRAIL_URL: url,
              PINRAIL_DATA_DIR: dataDir,
              PATH: `${process.env.PATH}`,
            }),
          })
        );
        const { fake } = startWatch(undefined, client);
        await fake.startSession();
        await afterPolls(client, 3);

        assert.equal(fake.messages.length, 0);
        assert.deepEqual(fake.notifications, []);
        assert.ok(spy.calls().length > 0);
        assert.ok(spy.calls().every((call) => call.includes(`--url ${url}`)));
        assert.equal(existsSync(join(dataDir, "server.json")), false);
      });

      it("a server.json with a dead pid: the CLI is never run", async () => {
        const dataDir = tempDir("pinrail-watch-dead-");
        const record = JSON.stringify({
          url: `http://127.0.0.1:${await freePort()}`,
          port: 1,
          pid: 2 ** 22 - 1,
          started_at: "2026-01-01T00:00:00Z",
        });
        writeFileSync(join(dataDir, "server.json"), record);
        const spy = spyBin();
        const client = countingClient(
          cliClient({
            bin: spy.bin,
            env: isolatedEnv({ PINRAIL_DATA_DIR: dataDir }),
          })
        );
        const { fake } = startWatch(undefined, client);
        await fake.startSession();
        await afterPolls(client, 3);

        assert.equal(fake.messages.length, 0);
        assert.deepEqual(fake.notifications, []);
        assert.deepEqual(spy.calls(), []);
        assert.equal(
          readFileSync(join(dataDir, "server.json"), "utf8"),
          record
        );
      });
    });

    describe("reviews of pstack descendants", () => {
      it("1. delivers the answer to an ended child that timed out, naming the agent", async () => {
        const child = newAgent("Draft the plan");
        const ask = await askTimedOut(child.sessionId, "Child timed out?");
        await writeTimedOutAsk(child, ask);
        const { fake, client } = startWatch(parentWith([child, "completed"]));
        await fake.startSession();
        await waitFor("the poll to find it", () =>
          trackedPending(fake, ask.id)
        );

        await decide(ask.id, "go ahead child");
        await waitFor("the notice", () => fake.messages.length > 0);
        await afterPolls(client, 3);

        assert.equal(fake.messages.length, 1);
        const [{ message, options }] = fake.messages;
        assert.deepEqual(options, { triggerTurn: true });
        const { content } = message;
        assert.ok(content.includes(ask.id));
        assert.ok(content.includes(child.id));
        assert.ok(content.includes("Draft the plan"));
        assert.match(
          content,
          /asked Pinrail and ended before the answer arrived/
        );
        assert.match(content, /go ahead child/);
        assert.match(content, new RegExp(`send_message\` to \`${child.id}\``));
      });

      it("2. stays silent when the child's transcript shows it got the answer", async () => {
        const child = newAgent("Ask and wait");
        const parent = parentWith([child, "running"]);
        const { fake, client } = startWatch(parent);
        await fake.startSession();
        const command = 'pinrail ask "Child blocking?" --yes-no';
        const running = runShell(command, server.env(child.sessionId));
        await waitFor(
          "the poll to find it",
          () => watchRecords(fake).length > 0
        );
        const { id } = watchRecords(fake)[0].data as { id: string };

        await decide(id, "child got it");
        const result = await running;
        assert.equal(result.exitCode, 0, result.output);
        writeTranscript(child, [
          bashCall("call-1", command),
          bashResult("call-1", result.output, false),
        ]);
        parent.entries.push(agentEntry(child, "completed"));
        await afterPolls(client, 4);

        assert.equal(fake.messages.length, 0);
      });

      it("3. holds while the child is running, then delivers once it has ended", async () => {
        const child = newAgent("Still working");
        const ask = await askTimedOut(child.sessionId, "Child running?");
        await writeTimedOutAsk(child, ask);
        const parent = parentWith([child, "running"]);
        const { fake, client } = startWatch(parent);
        await fake.startSession();
        await waitFor("the poll to find it", () =>
          trackedPending(fake, ask.id)
        );

        await decide(ask.id, "while it ran");
        await afterPolls(client, 4);
        assert.equal(fake.messages.length, 0);

        parent.entries.push(agentEntry(child, "completed"));
        await waitFor("the notice", () => fake.messages.length > 0);
        await afterPolls(client, 3);

        assert.equal(fake.messages.length, 1);
        assert.match(fake.messages[0].message.content, /while it ran/);
        assert.ok(fake.messages[0].message.content.includes(child.id));
      });

      it("4. delivers the answer to an ended grandchild found through the child's transcript", async () => {
        const child = newAgent("Lead");
        const grandchild = newAgent("Probe");
        const ask = await askTimedOut(grandchild.sessionId, "Grandchild?");
        writeTranscript(child, [agentEntry(grandchild, "completed")]);
        await writeTimedOutAsk(grandchild, ask);
        const { fake, client } = startWatch(parentWith([child, "completed"]));
        await fake.startSession();
        await waitFor("the poll to find it", () =>
          trackedPending(fake, ask.id)
        );

        await decide(ask.id, "for the grandchild");
        await waitFor("the notice", () => fake.messages.length > 0);
        await afterPolls(client, 3);

        assert.equal(fake.messages.length, 1);
        const { content } = fake.messages[0].message;
        assert.ok(content.includes(grandchild.id));
        assert.ok(content.includes("Probe"));
        assert.match(content, /for the grandchild/);
        assert.match(content, new RegExp(`started by agent \`${child.id}\``));
        assert.deepEqual(fake.messages[0].options, { triggerTurn: true });
      });

      it("4b. treats a grandchild as ended when the child that started it has ended", async () => {
        const child = newAgent("Lead");
        const grandchild = newAgent("Orphaned probe");
        const ask = await askTimedOut(grandchild.sessionId, "Orphan?");
        writeTranscript(child, [agentEntry(grandchild, "running")]);
        await writeTimedOutAsk(grandchild, ask);
        const { fake, client } = startWatch(parentWith([child, "stopped"]));
        await fake.startSession();
        await waitFor("the poll to find it", () =>
          trackedPending(fake, ask.id)
        );

        await decide(ask.id, "after the lead stopped");
        await waitFor("the notice", () => fake.messages.length > 0);
        await afterPolls(client, 3);

        assert.equal(fake.messages.length, 1);
      });

      it("5. ignores the review of an unrelated session even with agents present", async () => {
        const child = newAgent("Bystander");
        const own = await askTimedOut(child.sessionId, "Child own?");
        await writeTimedOutAsk(child, own);
        const { fake, client } = startWatch(parentWith([child, "completed"]));
        await fake.startSession();
        const otherId = await askWithoutTool(
          uniqueId("someone-else"),
          "Not mine?"
        );
        await afterPolls(client, 2);
        assert.equal(trackedPending(fake, otherId), false);

        await decide(otherId, "for someone else");
        await afterPolls(client, 3);

        assert.equal(fake.messages.length, 0);
        assert.equal(trackedPending(fake, otherId), false);
      });

      it("6. does not treat a descendant's review as foreign after the session waited on it", async () => {
        const child = newAgent("Waited on by the parent");
        const ask = await askTimedOut(child.sessionId, "Parent waits?");
        await writeTimedOutAsk(child, ask);
        const { fake, client } = startWatch(parentWith([child, "completed"]));
        await fake.startSession();
        fake.idle = false;
        const wait = await agentBash(
          fake,
          "call-6",
          `pinrail wait ${ask.id} --timeout 1`
        );
        assert.equal(wait.exitCode, 4, wait.output);
        fake.idle = true;

        await decide(ask.id, "parent waited");
        await waitFor("the notice", () => fake.messages.length > 0);
        await afterPolls(client, 3);

        assert.equal(fake.messages.length, 1);
        assert.ok(fake.messages[0].message.content.includes(child.id));
      });

      it("7. stays silent when the session's own wait printed the descendant's answer", async () => {
        const child = newAgent("Read by the parent");
        const ask = await askTimedOut(child.sessionId, "Parent reads?");
        await writeTimedOutAsk(child, ask);
        const { fake, client } = startWatch(parentWith([child, "completed"]));
        await fake.startSession();
        await waitFor("the poll to find it", () =>
          trackedPending(fake, ask.id)
        );

        const waiting = runShell(
          `pinrail wait ${ask.id}`,
          server.env(fake.session.id)
        );
        await fake.toolStarts("call-7", `pinrail wait ${ask.id}`);
        await decide(ask.id, "read by the parent");
        const result = await waiting;
        assert.equal(result.exitCode, 0, result.output);
        await fake.toolEnds("call-7", result.output, false);
        await afterPolls(client, 4);

        assert.equal(fake.messages.length, 0);
      });

      it("8. redelivers a descendant's answer after a restart, then never again", async () => {
        const child = newAgent("Across restart");
        const ask = await askTimedOut(child.sessionId, "Child across restart?");
        await writeTimedOutAsk(child, ask);
        const first = startWatch(parentWith([child, "completed"]));
        await first.fake.startSession();
        await waitFor("the poll to find it", () =>
          trackedPending(first.fake, ask.id)
        );
        await first.fake.shutdownSession();

        await decide(ask.id, "decided while away");

        const second = startWatch(first.session);
        await second.fake.startSession();
        await waitFor("the notice", () => second.fake.messages.length > 0);
        await afterPolls(second.client, 3);
        assert.equal(second.fake.messages.length, 1);
        assert.ok(second.fake.messages[0].message.content.includes(child.id));
        await second.fake.shutdownSession();

        const third = startWatch(first.session);
        await third.fake.startSession();
        await afterPolls(third.client, 3);
        assert.equal(third.fake.messages.length, 0);
      });

      it("9. tells the parent to stop and not ask again after the person discards a child's question", async () => {
        const child = newAgent("Discarded child");
        const ask = await askTimedOut(child.sessionId, "Child discarded?");
        await writeTimedOutAsk(child, ask);
        const { fake, client } = startWatch(parentWith([child, "failed"]));
        await fake.startSession();
        await waitFor("the poll to find it", () =>
          trackedPending(fake, ask.id)
        );

        await person(`pinrail discard ${ask.id} --reason "wrong question"`);
        await waitFor("the notice", () => fake.messages.length > 0);
        await afterPolls(client, 3);

        assert.equal(fake.messages.length, 1);
        const { content } = fake.messages[0].message;
        assert.match(content, /wrong question/);
        assert.match(content, /do not ask again/);
        assert.ok(content.includes(child.id));
      });
    });
  }
);
