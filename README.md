# pinrail-watch

A Pi extension that makes sure the agent receives every Pinrail answer, including answers to questions and reviews it, or an agent it started, stopped waiting for.

## What it does

Pinrail tags each question and review with the Pi session that asked it. Every 3 seconds the extension lists this session's pending reviews. When one ends (decided, discarded, withdrawn, or expired) and the agent has not seen the outcome in a bash result, the extension sends the outcome into the session as a `pinrail-answer` message:

- If the agent is idle, the message starts a turn.
- If the agent is busy, the message steers it after its current tool calls.
- While a `pinrail` bash call is running, delivery waits, because the agent may be waiting on that same review.

The message holds what `pinrail wait` would have printed, followed by the next step that Pinrail's exit codes call for.

The agent has seen an outcome when its own bash call printed it: a blocking `pinrail ask` or `submit --wait` that returned, or a `wait` or `show` that printed the decision. A call that timed out (exit 4), was killed, or ran in the background does not count. The extension saves its tracking state in the session. An answer given while Pi was closed arrives when you reopen that session.

When the extension cannot tell whether the agent saw an outcome, it delivers the outcome, so you may get a duplicate but never a missed answer.

## Agents the session started

A pstack agent is a separate Pi process. It loads your instructions, runs `pinrail ask` itself, and Pinrail tags the review with the agent's session id, not the session's. If the ask times out and the agent ends, the answer would reach nobody.

The extension therefore also watches the reviews of the session's pstack descendants:

- It finds the agents from the `pstack-agents` entries in the session. An agent that started agents of its own leaves the same entries in its transcript, so the extension finds those to any depth.
- It tracks their pending reviews like the session's own.
- When one ends, the agent's transcript decides. If a bash result in it shows the outcome, the agent saw it and nothing is delivered. If the agent, or an agent above it, is still running, the extension waits, because the agent may still pick the answer up. Otherwise the extension delivers the outcome.
- The message names the agent and its description, says that it asked Pinrail and ended before the answer arrived, and carries the same Markdown and next step as for the session's own reviews. It also says that `send_message` to the agent hands the answer back and resumes it with its earlier context. For an agent that another agent started, it names the agent to message instead.
- A bash call of the session itself that shows the outcome of an agent's review counts as seen too.

Transcripts are read from where the last read stopped, and only the lines that can matter are parsed, so a poll stays cheap. pi-subagents children need nothing here. They escalate through `contact_supervisor`, and the session asks Pinrail for them.

## Limits

- It runs only in the interactive TUI. pstack and pi-subagents children run in RPC mode and end once their run settles.
- A review that a pstack agent submitted without waiting, and the person answered within one 3-second poll, is not delivered.
- It never starts a Pinrail server. It reads the address from `PINRAIL_URL` or the server's `server.json` and skips a poll when the app is not running.
- A review submitted outside the bash tool and answered within one 3-second poll is not delivered.

## Develop

```bash
npm install
npm test            # includes scenarios against an isolated headless Pinrail server
npm run lint
npm run format:check
npx tsc --noEmit
```

The integration tests start `/Applications/Pinrail.app/Contents/MacOS/Pinrail --headless` with their own `PINRAIL_DATA_DIR` and port, and act as the person with `pinrail decide`, `discard`, and `withdraw`. They never touch the real inbox.
