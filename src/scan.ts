import { readdir } from "node:fs/promises";
import path from "node:path";

import { probeClip } from "./probe.ts";

import type { ClipInfo } from "./types.ts";

const MOV_EXTENSION = ".mov";

/** Orders filenames the way a person reads them: clip2 before clip10. */
const byName = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
}).compare;

export function isMovFilename(filename: string): boolean {
  return path.extname(filename).toLowerCase() === MOV_EXTENSION;
}

/**
 * Absolute paths of the `.mov` files directly inside `folder`, name-sorted.
 * The scan never recurses and never filters: selection stays with the human.
 */
export async function listMovFiles(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true });

  return entries
    .filter((entry) => !entry.isDirectory() && isMovFilename(entry.name))
    .map((entry) => path.join(folder, entry.name))
    .sort(byName);
}

/**
 * Reads every `.mov` file in `folder` into a clip record. Files that fail to
 * probe come back as unreadable entries; they never abort the scan.
 */
export async function scanClips(
  folder: string,
  probe: (filePath: string) => Promise<ClipInfo> = probeClip,
): Promise<ClipInfo[]> {
  const files = await listMovFiles(folder);

  const clips: ClipInfo[] = [];
  for (const file of files) {
    clips.push(await probe(file));
  }
  return clips;
}
