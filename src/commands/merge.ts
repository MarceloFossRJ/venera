/**
 * `venera merge`, end to end: scan, pick, check, resolve, confirm, merge.
 *
 * This module owns the order of the run and nothing else — every stage is a
 * function from its own module, injected here, so the pipeline can be walked
 * without a terminal, a disk, or ffmpeg.
 *
 * Two rules hold it together. Every path that ends early leaves nothing
 * written: before the confirmation nothing has been created at all, and the
 * confirmation gives its reserved name back itself when it is declined, as the
 * merge does when it fails. And a choice is not a failure: ticking nothing,
 * cancelling the picker, declining the mismatch offer and declining the
 * confirmation all exit zero. Only something that actually went wrong does not.
 */

import { checkCompatibility } from "../compat.ts";
import { confirmOutput } from "../confirm.ts";
import { mergeClips, MergeError } from "../merge.ts";
import { renderWarnings, resolveMismatch } from "../mismatch.ts";
import { pickClips } from "../picker.ts";
import { EMPTY_LIST_MESSAGE } from "../picker-render.ts";
import { scanClips } from "../scan.ts";
import { describeError } from "../errors.ts";

import type { FrameRateWarning, IncompatibleReport } from "../compat.ts";
import type { ConfirmResult } from "../confirm.ts";
import type { MergeOutcome, MergeRequest } from "../merge.ts";
import type { MismatchResult } from "../mismatch.ts";
import type { PickerResult } from "../picker-render.ts";
import type { ClipInfo, ReadableClip } from "../types.ts";

/** The words each ending is put in, so every caller says the same ones. */
export const NOTHING_PICKED_MESSAGE = "No clips ticked — nothing to merge.";
export const CANCELLED_MESSAGE = "Cancelled — nothing was written.";
export const STOPPED_MESSAGE = "Stopped — nothing was written.";

/** The run finished, or ended on a choice. */
export const SUCCESS_EXIT_CODE = 0;
/** Something went wrong. */
export const FAILURE_EXIT_CODE = 1;
/** Ctrl-C, by the shell's own convention: 128 plus SIGINT. */
export const INTERRUPTED_EXIT_CODE = 130;

/** `Merged 3 clips into /clips/holiday.mov`. */
export function mergedMessage(outcome: MergeOutcome): string {
  const clips = outcome.clips === 1 ? "1 clip" : `${outcome.clips} clips`;
  return `Merged ${clips} into ${outcome.outputPath}`;
}

/** Every stage of the run, and the two streams it speaks on. */
export interface MergeCommandIo {
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  readonly scan: (folder: string) => Promise<readonly ClipInfo[]>;
  readonly pick: (clips: readonly ClipInfo[]) => Promise<PickerResult>;
  readonly resolveMismatch: (report: IncompatibleReport) => Promise<MismatchResult>;
  readonly confirm: (
    clips: readonly [ReadableClip, ...ReadableClip[]],
    folder: string,
  ) => Promise<ConfirmResult>;
  readonly merge: (request: MergeRequest) => Promise<MergeOutcome>;
}

/**
 * Runs `venera merge` in `folder` and resolves to the process exit code.
 *
 * Nothing here throws: a failure becomes a sentence on stderr and a non-zero
 * code, because a stack trace is not something a user can act on.
 */
export async function runMerge(
  folder: string,
  io: MergeCommandIo = terminalIo,
): Promise<number> {
  let clips: readonly ClipInfo[];
  try {
    clips = await io.scan(folder);
  } catch (error) {
    return fail(io, `could not read ${folder}: ${describeError(error)}`);
  }

  // Asked before the picker opens: an empty folder is not a prompt worth
  // showing, and the picker would have nothing to draw.
  if (clips.length === 0) {
    io.out(`${EMPTY_LIST_MESSAGE}\n`);
    return SUCCESS_EXIT_CODE;
  }

  let picked: PickerResult;
  try {
    picked = await io.pick(clips);
  } catch (error) {
    // The non-TTY guard lands here. It is already a sentence; keep it one.
    return fail(io, describeError(error));
  }

  if (picked.outcome === "empty") {
    io.out(`${NOTHING_PICKED_MESSAGE}\n`);
    return SUCCESS_EXIT_CODE;
  }
  if (picked.outcome === "cancelled") {
    io.out(`${CANCELLED_MESSAGE}\n`);
    return SUCCESS_EXIT_CODE;
  }

  let settled: SettledSelection | undefined;
  try {
    settled = await settleSelection(picked.clips, io);
  } catch (error) {
    return fail(io, describeError(error));
  }

  if (settled === undefined) {
    io.out(`${STOPPED_MESSAGE}\n`);
    return SUCCESS_EXIT_CODE;
  }

  // Said before the confirmation, not after it: a variable-rate clip in an
  // otherwise matching selection is exactly the case the user may want to
  // decline, and after the confirmation the advice comes too late to act on.
  if (settled.warnings.length > 0) io.out(`${renderWarnings(settled.warnings)}\n`);

  // Everything up to here has written nothing; from here a name is held. The
  // confirmation gives its own reservation back before it throws, so there is
  // nothing to clean up here — only something to say.
  let confirmation: ConfirmResult;
  try {
    confirmation = await io.confirm(settled.clips, folder);
  } catch (error) {
    return fail(io, describeError(error));
  }

  if (confirmation.outcome === "stop") {
    // The confirmation released whatever it had taken.
    io.out(`${STOPPED_MESSAGE}\n`);
    return SUCCESS_EXIT_CODE;
  }

  try {
    const outcome = await io.merge({
      clips: confirmation.clips,
      outputPath: confirmation.outputPath,
      reserved: confirmation.reserved,
    });
    io.out(`${mergedMessage(outcome)}\n`);
    return SUCCESS_EXIT_CODE;
  } catch (error) {
    // The merge has already removed its temp file and handed the name back.
    if (error instanceof MergeError && error.interrupted) {
      io.out(`${error.message}\n`);
      return INTERRUPTED_EXIT_CODE;
    }
    return fail(io, describeError(error));
  }
}

/** What the compatibility stage settled on, and anything left to say about it. */
interface SettledSelection {
  readonly clips: readonly [ReadableClip, ...ReadableClip[]];
  /**
   * Only ever the compatible verdict's warnings. A mismatch report renders its
   * own, so carrying them here too would say the same thing twice.
   */
  readonly warnings: readonly FrameRateWarning[];
}

/**
 * The clips to go on with: the whole selection when it is compatible, the
 * group the user accepted when it is not, and `undefined` when the run ends
 * here. A single clip is trivially compatible with itself.
 */
async function settleSelection(
  clips: readonly [ReadableClip, ...ReadableClip[]],
  io: MergeCommandIo,
): Promise<SettledSelection | undefined> {
  const report = checkCompatibility(clips);
  if (report.kind === "compatible") return { clips, warnings: report.warnings };

  const resolved = await io.resolveMismatch(report);
  if (resolved.outcome !== "continue") return undefined;
  return { clips: resolved.clips, warnings: [] };
}

function fail(io: MergeCommandIo, message: string): number {
  io.err(`venera: ${message}\n`);
  return FAILURE_EXIT_CODE;
}

const terminalIo: MergeCommandIo = {
  out: (text) => {
    process.stdout.write(text);
  },
  err: (text) => {
    process.stderr.write(text);
  },
  scan: async (folder) => await scanClips(folder),
  pick: async (clips) => await pickClips(clips),
  resolveMismatch: async (report) => await resolveMismatch(report),
  confirm: async (clips, folder) => await confirmOutput(clips, folder),
  merge: async (request) => await mergeClips(request),
};
