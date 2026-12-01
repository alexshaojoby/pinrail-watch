const ID = "r_[0-9A-Z]{26}";

export const REVIEW_ID = new RegExp(ID);

const PINRAIL_COMMAND = /(?<![\w-])pinrail(?![\w-])/;
const SUBMITTED_LINE = new RegExp(`review (${ID}) submitted([^\\n]*)`, "g");
const STILL_PENDING = new RegExp(`review (${ID}) is still pending`, "g");
const WAS_WITHDRAWN = new RegExp(`review (${ID}) was withdrawn`, "g");
const TERMINAL_HEADING = new RegExp(
  `^(${ID}) · (?:decided|discarded|withdrawn|expired) ·`,
  "gm"
);
const CLOSING_COMMAND = new RegExp(
  `(?<![\\w-])pinrail\\s+(?:withdraw|discard)\\b[^\\n;&|]*?\\b(${ID})`,
  "g"
);
const DECLINED = /declined to answer/;
const BLOCKING_SUFFIX = /;\s*waiting for/;
const BACKGROUNDED =
  /(?:^|[^&>|])&(?![&>])|(?<![\w-])(?:nohup|setsid|disown)(?![\w-])/;

export interface Evidence {
  submitted: string[];
  seen: string[];
}

export function mentionsPinrail(command: string): boolean {
  return PINRAIL_COMMAND.test(command);
}

function firstGroups(pattern: RegExp, text: string): string[] {
  return [...text.matchAll(pattern)].map((match) => match[1]);
}

export function readEvidence(
  command: string,
  output: string,
  isError: boolean
): Evidence {
  const submittedLines = [...output.matchAll(SUBMITTED_LINE)];
  const stillPending = firstGroups(STILL_PENDING, output);
  const withdrawn = firstGroups(WAS_WITHDRAWN, output);
  const answerReachedAgent = !isError || DECLINED.test(output);
  const waitedInForeground = !BACKGROUNDED.test(command);

  const submitted = [
    ...submittedLines.map((match) => match[1]),
    ...stillPending,
  ];

  const seen = [
    ...firstGroups(TERMINAL_HEADING, output),
    ...submittedLines
      .filter((match) => waitedInForeground && BLOCKING_SUFFIX.test(match[2]))
      .map((match) => match[1])
      .filter(
        (id) =>
          !stillPending.includes(id) &&
          (answerReachedAgent || withdrawn.includes(id))
      ),
    ...(isError ? [] : firstGroups(CLOSING_COMMAND, command)),
  ];

  return { submitted: [...new Set(submitted)], seen: [...new Set(seen)] };
}
