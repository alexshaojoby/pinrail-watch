import type { Asker, Outcome, Terminal } from "./tracker.ts";

export const NOTICE_TYPE = "pinrail-answer";

const NEXT_STEP: Record<Terminal, string> = {
  decided:
    "Do what the person decided, as they decided it. Treat anything they left undecided as not approved.",
  discarded:
    "The person discarded this. Stop the work it was about, report their reason, and do not ask again.",
  withdrawn:
    "It was withdrawn. Nobody decided. Stop, and say that nobody decided.",
  expired: "It expired. Nobody decided. Stop, and say that nobody decided.",
};

function introOf({ id, description, via }: Asker): string {
  const intro = `Agent \`${id}\` (${description}) asked Pinrail and ended before the answer arrived.`;
  return via
    ? `${intro} It was started by agent \`${via.id}\` (${via.description}).`
    : intro;
}

function handBackOf({ id, via }: Asker): string {
  return via
    ? `\`send_message\` to \`${via.id}\`, the agent that started \`${id}\`, hands it the answer and resumes it with its earlier context. Ask it to pass the answer on to \`${id}\`.`
    : `\`send_message\` to \`${id}\` hands the answer back and resumes the agent with its earlier context.`;
}

function sectionOf({ status, text, agent }: Outcome): string {
  const body = [text, NEXT_STEP[status]];
  return (agent ? [introOf(agent), ...body, handBackOf(agent)] : body).join(
    "\n\n"
  );
}

export function noticeText(outcomes: readonly Outcome[]): string {
  const opening =
    "Pinrail answered while you were not waiting. This is what `pinrail wait` would have printed.";
  return [opening, ...outcomes.map(sectionOf)].join("\n\n---\n\n");
}
