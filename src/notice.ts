import type { Outcome, Terminal } from "./tracker.ts";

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

export function noticeText(outcomes: readonly Outcome[]): string {
  const opening =
    "Pinrail answered while you were not waiting. This is what `pinrail wait` would have printed.";
  const sections = outcomes.map(
    ({ status, text }) => `${text}\n\n${NEXT_STEP[status]}`
  );
  return [opening, ...sections].join("\n\n---\n\n");
}
