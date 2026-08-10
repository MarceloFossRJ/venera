/**
 * The last thing that happens before anything is written: the ordered clips,
 * the name they will be merged into, and the folder that name lands in, shown
 * together and answered explicitly. Every run passes through here — venera has
 * no way to skip the confirmation, by design.
 *
 * Declining ends the run. It does not go back to the picker: the run is over,
 * and nothing has been written.
 *
 * The plan is rendered by a pure function, the two questions are asked through
 * injected prompts, and the filesystem is injected too, so the whole flow — the
 * re-prompt on a taken name included — is testable without a terminal or a disk.
 */

import {
  nodeNamingFs,
  proposeOutputName,
  releaseOutputPath,
  reserveOutputPath,
  type NamingFs,
} from "./naming.ts";
import { createConfirmPrompt, createTextPrompt } from "./prompt.ts";

import type { ConfirmPrompt, TextPrompt } from "./prompt.ts";
import type { ReadableClip } from "./types.ts";

/** The words the confirmation is put in, so every caller says the same ones. */
export const CONFIRM_HEADING = "Merging, in the order you ticked them:";
export const DESTINATION_HEADING = "Into:";
export const NAME_QUESTION = "Name for the merged file";

/** Indents a clip line under its heading, as the mismatch report does. */
const INDENT = "  ";

/** How the plan is shown, how the two questions are asked, and where files live. */
export interface ConfirmIo {
  readonly write: (text: string) => void;
  readonly text: TextPrompt;
  readonly confirm: ConfirmPrompt;
  readonly fs: NamingFs;
}

/**
 * What the caller does next. `proceed` carries the clips in merge order and a
 * path that is free and held; `stop` means the run ends here, having written
 * nothing the user did not ask for.
 */
export type ConfirmResult =
  | {
      readonly outcome: "proceed";
      /** In tick order, never empty. */
      readonly clips: readonly [ReadableClip, ...ReadableClip[]];
      /** Absolute, inside the source folder, and free at the moment it was taken. */
      readonly outputPath: string;
      /**
       * True when a zero-byte placeholder holds `outputPath`. The merge must
       * rename its finished file over that placeholder, and must hand the path
       * back with `releaseOutputPath` if it does not finish — otherwise the
       * name stays taken by a file with nothing in it.
       */
      readonly reserved: boolean;
    }
  | { readonly outcome: "stop" };

/**
 * Shows the plan, asks for the output name until one is usable, and asks for a
 * yes before anything is written. Cancelling either question is a decline, and
 * a decline gives back any name that was taken along the way.
 */
export async function confirmOutput(
  clips: readonly [ReadableClip, ...ReadableClip[]],
  folder: string,
  io: ConfirmIo = terminalIo,
): Promise<ConfirmResult> {
  io.write(`${renderPlan(clips, folder)}\n`);

  const reservation = await reserveName(clips, folder, io);
  if (reservation === undefined) return { outcome: "stop" };

  const accepted = await io.confirm({
    message: `Merge ${clips.length} clips into ${reservation.path}?`,
    // The user has just seen every clip and named the file; enter agrees with
    // what is on the screen. Nothing is overwritten either way.
    initialValue: true,
  });

  if (!accepted) {
    // Nothing was written, so nothing may be left behind either.
    await releaseOutputPath(reservation.path, io.fs);
    return { outcome: "stop" };
  }

  return { outcome: "proceed", clips, outputPath: reservation.path, reserved: true };
}

/**
 * The clips in merge order and the folder they will be merged into. Numbered
 * the way the picker numbered the ticks, so the order can be checked before it
 * is acted on.
 */
export function renderPlan(
  clips: readonly [ReadableClip, ...ReadableClip[]],
  folder: string,
): string {
  const lines = clips.map((clip, index) => `${INDENT}${index + 1}. ${clip.filename}`);
  return [CONFIRM_HEADING, ...lines, "", `${DESTINATION_HEADING} ${folder}`].join("\n");
}

/**
 * Asks for a name until one is free and is a name rather than a path, and
 * takes it. `undefined` when the user cancels, which is a decline.
 */
async function reserveName(
  clips: readonly [ReadableClip, ...ReadableClip[]],
  folder: string,
  io: ConfirmIo,
): Promise<{ readonly path: string } | undefined> {
  let initialValue = proposeOutputName(clips);
  let error: string | undefined;

  for (;;) {
    const typed = await io.text({
      message: NAME_QUESTION,
      initialValue,
      ...(error === undefined ? {} : { error }),
    });
    if (typed === undefined) return undefined;

    const check = await reserveOutputPath(folder, typed, io.fs);
    if (check.ok) return { path: check.path };

    // Re-offer what they typed rather than the proposal: a rejected name is
    // usually one small edit away from a usable one.
    error = check.message;
    initialValue = typed;
  }
}

const terminalIo: ConfirmIo = {
  write: (text) => {
    process.stdout.write(text);
  },
  text: createTextPrompt(),
  confirm: createConfirmPrompt(),
  fs: nodeNamingFs,
};
