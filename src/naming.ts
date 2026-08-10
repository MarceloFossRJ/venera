/**
 * What the merged file is called, and where it lands.
 *
 * Two rules hold this module together. The output always sits in the folder the
 * clips came from — a name is a name, never a path — and it never lands on a
 * file that already exists. The second rule is enforced by *taking* the name
 * rather than by asking whether it is free: `reserveOutputPath` creates a
 * zero-byte placeholder with an exclusive create, so between checking and
 * merging no second run can slip in and claim the same path. The merge renames
 * its finished file over the placeholder; anything that stops earlier hands the
 * name back with `releaseOutputPath`.
 *
 * The filesystem is injected, so every rule here is testable without one.
 */

import { rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type { ReadableClip } from "./types.ts";

/** The one extension venera writes, and the one the scan looks for. */
export const OUTPUT_EXTENSION = ".mov";

/** Joins the first clip's base name to the count. */
const NAME_SEPARATOR = "-";
const MERGED_LABEL = "merged";

/** The words a rejected name is explained with, so every caller says the same ones. */
export const SEPARATOR_MESSAGE =
  "A name, not a path: the merged file goes in the folder the clips came from.";
export const EMPTY_NAME_MESSAGE = "The merged file needs a name.";

export function takenMessage(name: string): string {
  return `${name} already exists here. Choose a different name — venera never overwrites a file.`;
}

/**
 * The filesystem naming needs. Injected so tests need no real files, and
 * narrow on purpose: the only two things this module may do to a folder are
 * take a name and give it back.
 */
export interface NamingFs {
  /**
   * Creates `target` as an empty file and answers true. Answers false when
   * something already holds that path. Any other failure throws.
   */
  readonly createExclusive: (target: string) => Promise<boolean>;
  /** Removes `target`, and is content when it is already gone. */
  readonly remove: (target: string) => Promise<void>;
}

/** The real filesystem. `wx` is the exclusive create the reservation rests on. */
export const nodeNamingFs: NamingFs = {
  createExclusive: async (target) => {
    try {
      await writeFile(target, "", { flag: "wx" });
      return true;
    } catch (error) {
      if (isErrnoCode(error, "EEXIST")) return false;
      throw error;
    }
  },
  remove: async (target) => {
    await rm(target, { force: true });
  },
};

/** Why a name cannot be used. Each one is something the user can fix by typing. */
export type NameProblem = "empty" | "separator" | "taken" | "unwritable";

/** A usable name and the path it reserved, or the reason it is not usable. */
export type NameCheck =
  | {
      readonly ok: true;
      /** The name as it will appear on disk, extension included. */
      readonly name: string;
      /** Absolute, inside the folder, and held by a zero-byte placeholder. */
      readonly path: string;
    }
  | { readonly ok: false; readonly problem: NameProblem; readonly message: string };

/**
 * The name to offer for a merge of `clips`. It carries the first clip's base
 * name — the one the user recognizes as the start of the sequence — and the
 * number of clips, so merging two of a folder's clips and then three of them
 * does not propose the same name twice.
 */
export function proposeOutputName(
  clips: readonly [ReadableClip, ...ReadableClip[]],
): string {
  const [first] = clips;
  const base = path.basename(first.filename, path.extname(first.filename));
  return `${base}${NAME_SEPARATOR}${MERGED_LABEL}${NAME_SEPARATOR}${clips.length}${OUTPUT_EXTENSION}`;
}

/**
 * `name` with `.mov` on the end, trimmed of the whitespace typing leaves behind.
 * A name that already ends in `.mov` is left exactly as it was typed, in
 * whatever case it was typed: the scan matches the extension case-insensitively,
 * so `holiday.MOV` is already a name venera can find again.
 */
export function withOutputExtension(name: string): string {
  const trimmed = name.trim();
  if (trimmed.toLowerCase().endsWith(OUTPUT_EXTENSION)) return trimmed;
  return `${trimmed}${OUTPUT_EXTENSION}`;
}

/**
 * Takes `name` in `folder` for the merged file, or says why it cannot be taken.
 * Success means the path is held from this moment on, not merely that it was
 * free a moment ago — which is the difference between "never overwrites" and
 * "did not overwrite the last time we looked".
 */
export async function reserveOutputPath(
  folder: string,
  name: string,
  fs: NamingFs = nodeNamingFs,
): Promise<NameCheck> {
  const trimmed = name.trim();
  if (trimmed === "") {
    return { ok: false, problem: "empty", message: EMPTY_NAME_MESSAGE };
  }
  // Checked before the extension is added, and for both separators whatever the
  // platform: the output belongs in the source folder, and nowhere else.
  if (trimmed.includes("/") || trimmed.includes("\\")) {
    return { ok: false, problem: "separator", message: SEPARATOR_MESSAGE };
  }

  const filename = withOutputExtension(trimmed);
  const target = path.join(folder, filename);

  let created: boolean;
  try {
    created = await fs.createExclusive(target);
  } catch (error) {
    return { ok: false, problem: "unwritable", message: describeError(error) };
  }

  if (!created) {
    return { ok: false, problem: "taken", message: takenMessage(filename) };
  }
  return { ok: true, name: filename, path: target };
}

/**
 * Hands a reserved path back. Called when the run stops before the merge lands,
 * and by the merge itself when it does not finish — a placeholder that outlives
 * its run is a name nobody can use again.
 */
export async function releaseOutputPath(
  target: string,
  fs: NamingFs = nodeNamingFs,
): Promise<void> {
  await fs.remove(target);
}

function isErrnoCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
