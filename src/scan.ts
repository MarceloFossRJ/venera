import { readdir } from "node:fs/promises";
import path from "node:path";

import { OUTPUT_EXTENSION } from "./naming.ts";
import { probeClip } from "./probe.ts";

import type { ClipInfo } from "./types.ts";

/**
 * How many clips are probed at once. Each probe is a spawned ffprobe, and the
 * whole scan runs before the picker can draw anything, so this is time the user
 * spends looking at nothing. Sequential probing costs roughly a fifth of a
 * second for ten local clips and considerably more from an SD card, where the
 * moov atom often sits at the end of the file.
 */
const PROBE_CONCURRENCY = 4;

/** Orders filenames the way a person reads them: clip2 before clip10. */
const byName = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
}).compare;

export function isMovFilename(filename: string): boolean {
  return path.extname(filename).toLowerCase() === OUTPUT_EXTENSION;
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
 *
 * Probes run a few at a time, but each result is written to its own slot, so
 * the returned order is the name-sorted order regardless of which probe
 * finishes first — the picker's row order must not depend on disk timing.
 */
export async function scanClips(
  folder: string,
  probe: (filePath: string) => Promise<ClipInfo> = probeClip,
): Promise<ClipInfo[]> {
  const files = await listMovFiles(folder);
  const clips = new Array<ClipInfo>(files.length);

  let next = 0;
  const probeInTurn = async (): Promise<void> => {
    while (next < files.length) {
      const index = next++;
      const file = files[index];
      if (file === undefined) return;
      clips[index] = await probe(file);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(PROBE_CONCURRENCY, files.length) }, probeInTurn),
  );

  return clips;
}
