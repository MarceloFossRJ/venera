/**
 * The interactive clip picker: terminal wiring only. Every decision about what
 * the screen says, and about what a keypress does to the selection, lives in
 * `./picker-render.ts` so it can be tested without a terminal.
 *
 * Built on `@clack/core`'s bare `Prompt`, which supplies raw mode, keypress
 * decoding, frame diffing and cancellation, and leaves the frame to us.
 * `MultiSelectPrompt` was the obvious candidate — it does take a custom
 * `render`, and its value array genuinely appends on toggle — but it also
 * binds `a` to select-all and `i` to invert, both of which rebuild the
 * selection in list order and would silently destroy a tick order the user had
 * built. The ordering is the whole point of this picker, so we keep it.
 */

import { Prompt, getColumns, getRows, isCancel } from "@clack/core";

import {
  cancelSelection,
  confirmSelection,
  createPickerState,
  moveCursor,
  renderPicker,
  toggleAtCursor,
  viewportHeightFor,
  withLayout,
  type PickerLayout,
  type PickerResult,
} from "./picker-render.ts";

import type { Readable, Writable } from "node:stream";
import type { ClipInfo } from "./types.ts";

export type { PickerResult } from "./picker-render.ts";

/** Shown when there is no terminal to prompt on, instead of hanging on stdin. */
export const NON_INTERACTIVE_MESSAGE =
  "venera needs an interactive terminal to pick clips, but stdin or stdout is not one. Run it directly in a terminal rather than through a pipe or a script.";

/** The streams the picker draws on. Defaults to the process's own. */
export interface PickerIo {
  readonly input: Readable & { isTTY?: boolean | undefined };
  readonly output: Writable & { isTTY?: boolean | undefined };
}

const processIo: PickerIo = { input: process.stdin, output: process.stdout };

/**
 * Lists every clip — readable or not, venera's own output or not — and returns
 * the ones the user ticked, in the order they ticked them. Nothing is filtered
 * out of the list: which clips belong in a merge is the user's call.
 *
 * Throws when there is no terminal to prompt on.
 */
export async function pickClips(
  clips: readonly ClipInfo[],
  io: PickerIo = processIo,
): Promise<PickerResult> {
  if (clips.length === 0) return { outcome: "empty" };

  if (io.input.isTTY !== true || io.output.isTTY !== true) {
    throw new Error(NON_INTERACTIVE_MESSAGE);
  }

  let state = createPickerState(clips, layoutFor(io.output, clips.length));

  const prompt = new Prompt<readonly string[]>(
    {
      input: io.input,
      output: io.output,
      // The prompt re-renders on resize, so the layout is refreshed here rather
      // than from a second listener that could run after the frame is built.
      render: () => {
        state = withLayout(state, layoutFor(io.output, clips.length));
        return renderPicker(state);
      },
    },
    false,
  );

  prompt.on("cursor", (action) => {
    switch (action) {
      case "up":
        state = moveCursor(state, -1);
        break;
      case "down":
        state = moveCursor(state, 1);
        break;
      case "space":
        state = toggleAtCursor(state);
        break;
      default:
        break;
    }
  });

  const outcome = await prompt.prompt();
  return isCancel(outcome) ? cancelSelection() : confirmSelection(state);
}

function layoutFor(output: Writable, clipCount: number): PickerLayout {
  return {
    columns: getColumns(output),
    viewportHeight: viewportHeightFor(getRows(output), clipCount),
  };
}
