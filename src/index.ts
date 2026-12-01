import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { cliClient } from "./pinrail.ts";
import { createWatch } from "./watch.ts";

export default function pinrailWatch(pi: ExtensionAPI): void {
  createWatch(pi, { client: cliClient() });
}
