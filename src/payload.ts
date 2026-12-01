export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function commandOf(args: unknown): string | undefined {
  if (!isRecord(args)) return undefined;
  return typeof args.command === "string" ? args.command : undefined;
}

export function resultText(result: unknown): string {
  if (!isRecord(result) || !Array.isArray(result.content)) return "";
  return result.content
    .flatMap((part: unknown) =>
      isRecord(part) && part.type === "text" && typeof part.text === "string"
        ? [part.text]
        : []
    )
    .join("\n");
}
