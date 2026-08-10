import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";

import {
  CURSOR_MARKER,
  EMPTY_LIST_MESSAGE,
  KEY_HINT,
  PICKER_TITLE,
  UNKNOWN_DURATION,
  UNREADABLE_LABEL,
  VENERA_OUTPUT_LABEL,
  cancelSelection,
  confirmSelection,
  createPickerState,
  displayName,
  formatDuration,
  moveCursor,
  renderPicker,
  selectedClips,
  toggleAtCursor,
  truncateMiddle,
  viewportHeightFor,
  type PickerState,
} from "../src/picker-render.ts";
import { NON_INTERACTIVE_MESSAGE, pickClips } from "../src/picker.ts";
import type { ClipInfo } from "../src/types.ts";
import { makeReadableClip, makeUnreadableClip } from "./fixtures.ts";

/** A wide, tall terminal, so layout never interferes with an ordering test. */
const roomyLayout = { columns: 100, viewportHeight: 20 } as const;

function stateOf(clips: readonly ClipInfo[], layout = roomyLayout): PickerState {
  return createPickerState(clips, layout);
}

function lines(state: PickerState): string[] {
  return renderPicker(state).split("\n");
}

/** The rendered row for `filename`, which must appear exactly once. */
function rowFor(state: PickerState, filename: string): string {
  const matches = lines(state).filter((line) => line.includes(filename));
  assert.equal(matches.length, 1, `expected one row mentioning ${filename}`);
  return matches[0] as string;
}

/** Whatever sits inside a row's `[...]` box, trimmed: "" , "2", or "-". */
function boxOf(state: PickerState, filename: string): string {
  const match = /\[([^\]]*)\]/.exec(rowFor(state, filename));
  assert.ok(match !== null, `expected a box in the row for ${filename}`);
  return (match[1] as string).trim();
}

/** Moves the cursor onto `filename` and toggles it, the way a user would. */
function tick(state: PickerState, filename: string): PickerState {
  const index = state.clips.findIndex((clip) => clip.filename === filename);
  assert.notEqual(index, -1, `no clip named ${filename}`);
  return toggleAtCursor({ ...state, cursor: index });
}

function selectedNames(state: PickerState): string[] {
  return selectedClips(state).map((clip) => clip.filename);
}

test("an empty selection renders every row unticked with no ordinals", () => {
  const state = stateOf([makeReadableClip("a.mov"), makeReadableClip("b.mov"), makeReadableClip("c.mov")]);

  assert.equal(boxOf(state, "a.mov"), "");
  assert.equal(boxOf(state, "b.mov"), "");
  assert.equal(boxOf(state, "c.mov"), "");
  assert.deepEqual(selectedNames(state), []);
  assert.ok(renderPicker(state).includes(PICKER_TITLE));
  assert.ok(renderPicker(state).includes(KEY_HINT));
});

test("ticking three rows numbers them in tick order, not list order", () => {
  const start = stateOf([makeReadableClip("a.mov"), makeReadableClip("b.mov"), makeReadableClip("c.mov")]);

  // Deliberately out of list order: a list-order implementation renders 1,2,3
  // down the screen and fails every assertion below.
  const state = tick(tick(tick(start, "c.mov"), "a.mov"), "b.mov");

  assert.equal(boxOf(state, "c.mov"), "1");
  assert.equal(boxOf(state, "a.mov"), "2");
  assert.equal(boxOf(state, "b.mov"), "3");
  assert.deepEqual(selectedNames(state), ["c.mov", "a.mov", "b.mov"]);
});

test("unticking the middle selection renumbers the rest, keeping their order", () => {
  const start = stateOf([makeReadableClip("a.mov"), makeReadableClip("b.mov"), makeReadableClip("c.mov")]);
  const ticked = tick(tick(tick(start, "c.mov"), "a.mov"), "b.mov");

  const state = tick(ticked, "a.mov");

  assert.equal(boxOf(state, "c.mov"), "1");
  assert.equal(boxOf(state, "b.mov"), "2");
  assert.equal(boxOf(state, "a.mov"), "");
  assert.deepEqual(selectedNames(state), ["c.mov", "b.mov"]);
});

test("re-ticking a previously unticked clip puts it last", () => {
  const start = stateOf([makeReadableClip("a.mov"), makeReadableClip("b.mov"), makeReadableClip("c.mov")]);
  const ticked = tick(tick(tick(start, "c.mov"), "a.mov"), "b.mov");
  const untickedA = tick(ticked, "a.mov");

  const state = tick(untickedA, "a.mov");

  assert.deepEqual(selectedNames(state), ["c.mov", "b.mov", "a.mov"]);
  assert.equal(boxOf(state, "c.mov"), "1");
  assert.equal(boxOf(state, "b.mov"), "2");
  assert.equal(boxOf(state, "a.mov"), "3");
});

test("a venera output is labelled on its row", () => {
  const state = stateOf([
    makeReadableClip("camera.mov"),
    makeReadableClip("merged.mov", { isVeneraOutput: true }),
  ]);

  assert.ok(rowFor(state, "merged.mov").includes(VENERA_OUTPUT_LABEL));
  assert.ok(!rowFor(state, "camera.mov").includes(VENERA_OUTPUT_LABEL));
});

test("a row shows filename, display dimensions and duration", () => {
  const state = stateOf([
    // A quarter turn, so the display dimensions are the coded ones swapped.
    makeReadableClip("portrait.mov", {
      width: 1920,
      height: 1080,
      rotation: 90,
      duration: 83,
    }),
  ]);

  const row = rowFor(state, "portrait.mov");
  assert.ok(row.includes("1080x1920"), row);
  assert.ok(!row.includes("1920x1080"), "display dimensions, never the coded ones");
  assert.ok(row.includes("1:23"), row);
});

test("an unreadable clip renders disabled with its reason and will not toggle", () => {
  const reason = "ffprobe reported no video stream";
  const start = stateOf([makeReadableClip("a.mov"), makeUnreadableClip("broken.mov", reason)]);

  const row = rowFor(start, "broken.mov");
  assert.ok(row.includes(UNREADABLE_LABEL), row);
  assert.ok(row.includes(reason), row);
  assert.equal(boxOf(start, "broken.mov"), "-");

  const attempted = tick(start, "broken.mov");
  assert.deepEqual(attempted.selection, start.selection);
  assert.deepEqual(selectedNames(attempted), []);
  assert.equal(boxOf(attempted, "broken.mov"), "-");
});

test("an unreadable clip never reaches the confirmed selection", () => {
  const start = stateOf([
    makeUnreadableClip("broken.mov", "boom"),
    makeReadableClip("a.mov"),
  ]);
  const state = tick(tick(start, "a.mov"), "broken.mov");

  assert.deepEqual(selectedNames(state), ["a.mov"]);
});

test("a list longer than the viewport scrolls a window that holds the cursor", () => {
  const clips = Array.from({ length: 11 }, (_, index) => makeReadableClip(`clip${index + 1}.mov`));
  const start = createPickerState(clips, { columns: 100, viewportHeight: 4 });

  const firstFrame = renderPicker(start);
  assert.ok(firstFrame.includes("clip1.mov"));
  assert.ok(!firstFrame.includes("clip11.mov"));

  let state = start;
  for (let step = 0; step < 6; step += 1) state = moveCursor(state, 1);

  assert.equal(state.cursor, 6);
  const row = rowFor(state, "clip7.mov");
  assert.ok(row.startsWith(CURSOR_MARKER), row);
  assert.equal(
    lines(state).filter((line) => /^(?: {2}|>).*\[/.test(line)).length,
    4,
    "the viewport height is fixed",
  );
});

test("the window follows the cursor back up the list", () => {
  const clips = Array.from({ length: 11 }, (_, index) => makeReadableClip(`clip${index + 1}.mov`));
  let state = createPickerState(clips, { columns: 100, viewportHeight: 4 });

  for (let step = 0; step < 8; step += 1) state = moveCursor(state, 1);
  assert.ok(renderPicker(state).includes("6-9 of 11"), renderPicker(state));

  for (let step = 0; step < 6; step += 1) state = moveCursor(state, -1);

  assert.equal(state.cursor, 2);
  assert.ok(renderPicker(state).includes("3-6 of 11"), renderPicker(state));
  assert.ok(rowFor(state, "clip3.mov").startsWith(CURSOR_MARKER));
});

test("wrapping to the end of the list scrolls the window to it", () => {
  const clips = Array.from({ length: 11 }, (_, index) => makeReadableClip(`clip${index + 1}.mov`));
  const state = moveCursor(createPickerState(clips, { columns: 100, viewportHeight: 4 }), -1);

  assert.equal(state.cursor, 10);
  assert.ok(renderPicker(state).includes("8-11 of 11"), renderPicker(state));
  assert.ok(rowFor(state, "clip11.mov").startsWith(CURSOR_MARKER));
});

test("the position indicator follows the cursor", () => {
  const clips = Array.from({ length: 11 }, (_, index) => makeReadableClip(`clip${index + 1}.mov`));
  const start = createPickerState(clips, { columns: 100, viewportHeight: 4 });

  assert.ok(renderPicker(start).includes("1-4 of 11"), renderPicker(start));

  let state = start;
  for (let step = 0; step < 6; step += 1) state = moveCursor(state, 1);

  assert.ok(renderPicker(state).includes("4-7 of 11"), renderPicker(state));
});

test("the cursor wraps at both ends of the list", () => {
  const clips = [makeReadableClip("a.mov"), makeReadableClip("b.mov"), makeReadableClip("c.mov")];
  const start = stateOf(clips);

  assert.equal(moveCursor(start, -1).cursor, 2);
  assert.equal(moveCursor(moveCursor(moveCursor(start, 1), 1), 1).cursor, 0);
});

test("a row wider than the terminal is truncated rather than wrapped", () => {
  const long = "MVI_20260809_143512_LONG_CAMERA_PREFIX_0042.mov";
  const state = createPickerState([makeReadableClip(long), makeReadableClip("short.mov")], {
    columns: 40,
    viewportHeight: 10,
  });

  const frame = renderPicker(state);
  for (const line of frame.split("\n")) {
    assert.ok(line.length <= 40, `line longer than the terminal: ${JSON.stringify(line)}`);
  }

  const row = frame.split("\n").find((line) => line.includes("MVI_"));
  assert.ok(row !== undefined, frame);
  assert.ok(row.includes("…"), row);
  assert.ok(row.includes("0042.mov"), "the tail that distinguishes the clip survives");
});

test("a long unreadable reason is truncated to the terminal width", () => {
  const state = createPickerState(
    [makeUnreadableClip("broken.mov", "ffprobe exited with status 1: ".repeat(6))],
    { columns: 40, viewportHeight: 10 },
  );

  for (const line of renderPicker(state).split("\n")) {
    assert.ok(line.length <= 40, `line longer than the terminal: ${JSON.stringify(line)}`);
  }
});

test("confirming with clips ticked returns them in tick order", () => {
  const start = stateOf([makeReadableClip("a.mov"), makeReadableClip("b.mov"), makeReadableClip("c.mov")]);
  const state = tick(tick(start, "c.mov"), "a.mov");

  const result = confirmSelection(state);

  assert.equal(result.outcome, "selected");
  assert.ok(result.outcome === "selected");
  assert.deepEqual(
    result.clips.map((clip) => clip.filename),
    ["c.mov", "a.mov"],
  );
});

test("confirming with nothing ticked is its own outcome", () => {
  const state = stateOf([makeReadableClip("a.mov")]);

  assert.deepEqual(confirmSelection(state), { outcome: "empty" });
});

test("cancelling is a different outcome from confirming", () => {
  const state = stateOf([makeReadableClip("a.mov")]);
  const ticked = tick(state, "a.mov");

  assert.deepEqual(cancelSelection(), { outcome: "cancelled" });
  assert.notEqual(cancelSelection().outcome, confirmSelection(state).outcome);
  assert.notEqual(cancelSelection().outcome, confirmSelection(ticked).outcome);
});

test("an empty folder renders a message instead of rows", () => {
  const state = stateOf([]);

  assert.ok(renderPicker(state).includes(EMPTY_LIST_MESSAGE));
});

test("durations are formatted, and an absent one is marked as unknown", () => {
  assert.equal(formatDuration(0), "0:00");
  assert.equal(formatDuration(9), "0:09");
  assert.equal(formatDuration(83), "1:23");
  assert.equal(formatDuration(600), "10:00");
  assert.equal(formatDuration(3725), "1:02:05");
  assert.equal(formatDuration(undefined), UNKNOWN_DURATION);
  assert.equal(formatDuration(Number.NaN), UNKNOWN_DURATION);
  assert.equal(formatDuration(-1), UNKNOWN_DURATION);
});

test("a clip with no duration still renders a row", () => {
  const state = stateOf([makeReadableClip("a.mov", { duration: undefined })]);

  assert.ok(rowFor(state, "a.mov").includes(UNKNOWN_DURATION));
});

test("truncateMiddle keeps the head and the tail", () => {
  assert.equal(truncateMiddle("short", 10), "short");
  assert.equal(truncateMiddle("abcdefghij", 10), "abcdefghij");
  assert.equal(truncateMiddle("abcdefghijk", 10), "abcde…hijk");
  assert.equal(truncateMiddle("abcdefghijk", 1), "a");
  assert.equal(truncateMiddle("abcdefghijk", 0), "");
});

test("the viewport leaves room for the prompt's own lines", () => {
  assert.equal(viewportHeightFor(24, 11), 11);
  assert.equal(viewportHeightFor(10, 30), 6);
  assert.ok(viewportHeightFor(4, 30) >= 3, "never collapses to nothing");
});

// --- Filenames that fight the terminal -------------------------------------

/** ESC, the character that starts every cursor-movement sequence. */
const ESCAPE = "\u001b";
/** RIGHT-TO-LEFT OVERRIDE, which reorders everything printed after it. */
const BIDI_OVERRIDE = "\u202e";
/** ZERO WIDTH SPACE, which occupies no column at all. */
const ZERO_WIDTH = "\u200b";

test("control and format characters are replaced, one for one", () => {
  assert.equal(displayName(`bad${ESCAPE}[2Aname.mov`), "bad\u{FFFD}[2Aname.mov");
  assert.equal(displayName(`in${BIDI_OVERRIDE}vom.txt`), "in\u{FFFD}vom.txt");
  assert.equal(displayName(`a${ZERO_WIDTH}b.mov`), "a\u{FFFD}b.mov");
  assert.equal(displayName("a\nb\r\tc.mov"), "a\u{FFFD}b\u{FFFD}\u{FFFD}c.mov");

  // One character for one, so a column sized from the raw name still lines up.
  const raw = `a${ESCAPE}b${BIDI_OVERRIDE}c.mov`;
  assert.equal(displayName(raw).length, raw.length);
});

test("an ordinary name passes through untouched", () => {
  assert.equal(displayName("IMG_0042.mov"), "IMG_0042.mov");
  // Accents and emoji are not control characters, and must survive.
  assert.equal(displayName("f\u00e9rias \u{1F334}.mov"), "f\u00e9rias \u{1F334}.mov");
});

test("a picker row cannot emit an escape sequence of its own", () => {
  const state = stateOf([
    makeReadableClip(`sneaky${ESCAPE}[2Aclip.mov`),
    makeUnreadableClip("broken.mov", `moov atom not found${ESCAPE}[2A`),
  ]);

  const rendered = renderPicker(state);

  assert.equal(rendered.includes(ESCAPE), false, JSON.stringify(rendered));
  assert.ok(rendered.includes("\u{FFFD}"), rendered);
  assert.ok(rendered.includes(UNREADABLE_LABEL), rendered);
});

test("the rendered rows stay aligned when a name carries an escape sequence", () => {
  // The alignment is the point: the ordinals and the detail columns must sit
  // where they would have sat had the name been ordinary.
  const sneaky = `sneaky${ESCAPE}[2Aclip.mov`;
  const plain = "sneakyX[2Aclip.mov";
  assert.equal(sneaky.length, plain.length, "the two names must be the same width");

  const withEscape = renderPicker(stateOf([makeReadableClip(sneaky), makeReadableClip("b.mov")]));
  const withoutEscape = renderPicker(stateOf([makeReadableClip(plain), makeReadableClip("b.mov")]));

  assert.equal(
    withEscape.replaceAll("\u{FFFD}", "X"),
    withoutEscape,
    "an escaped name must lay the frame out exactly as a plain one of that width does",
  );
});

test("a non-interactive stdin fails with a clear message instead of hanging", async () => {
  const input = new PassThrough();
  const output = new PassThrough();

  await assert.rejects(
    pickClips([makeReadableClip("a.mov")], { input, output }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, NON_INTERACTIVE_MESSAGE);
      return true;
    },
  );
});

test("a folder with no clips resolves before any terminal is touched", async () => {
  const input = new PassThrough();
  const output = new PassThrough();

  assert.deepEqual(await pickClips([], { input, output }), { outcome: "empty" });
});
