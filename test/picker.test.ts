/**
 * The picker's terminal wiring, driven by real keypresses.
 *
 * `picker-render.test.ts` proves the reducer: tick order is built by appending,
 * and unticking renumbers what is left. That is not the same as proving the
 * keys reach it. This file drives the actual `@clack/core` prompt over a pair
 * of pipes and asserts on what it hands back, so the one link that turns a
 * keystroke into merge order is covered rather than assumed.
 *
 * Every case here ticks clips in an order the list does not have. A test that
 * ticks top to bottom would pass identically against a picker that ignored tick
 * order and returned list order, which is the bug this exists to catch.
 */

import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";

import { pickClips, NON_INTERACTIVE_MESSAGE } from "../src/picker.ts";
import { makeReadableClip } from "./fixtures.ts";

import type { PickerIo } from "../src/picker.ts";

/** Real ANSI sequences, as a terminal sends them. */
const KEY = {
  up: "[A",
  down: "[B",
  space: " ",
  enter: "\r",
  escape: "",
} as const;

/**
 * A pair of pipes the prompt accepts as a terminal. `isTTY` is what the
 * non-interactive guard checks; `setRawMode` is what clack calls on the way in
 * and is a no-op on a pipe.
 */
function fakeTerminal(): PickerIo & { input: PassThrough; output: PassThrough } {
  const input = new PassThrough() as PassThrough & {
    isTTY?: boolean;
    setRawMode?: (mode: boolean) => unknown;
  };
  const output = new PassThrough() as PassThrough & {
    isTTY?: boolean;
    columns?: number;
    rows?: number;
  };

  input.isTTY = true;
  input.setRawMode = () => input;
  output.isTTY = true;
  output.columns = 80;
  output.rows = 24;

  // Nothing reads the frames here; draining keeps the pipe from filling up.
  output.resume();

  return { input, output };
}

/** Sends keys one at a time, letting the prompt settle between each. */
async function press(
  io: { input: PassThrough },
  keys: readonly string[],
): Promise<void> {
  for (const key of keys) {
    io.input.write(key);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

const THREE_CLIPS = [
  makeReadableClip("a.mov"),
  makeReadableClip("b.mov"),
  makeReadableClip("c.mov"),
];

test("the selection comes back in tick order, not list order", async () => {
  const io = fakeTerminal();
  const picking = pickClips(THREE_CLIPS, io);

  // Cursor starts on a.mov. Tick c, then a, then b — an order the list has not
  // got, so list order and tick order cannot be confused for one another.
  await press(io, [
    KEY.down,
    KEY.down,
    KEY.space, // c.mov
    KEY.up,
    KEY.up,
    KEY.space, // a.mov
    KEY.down,
    KEY.space, // b.mov
    KEY.enter,
  ]);

  const result = await picking;
  assert.equal(result.outcome, "selected");
  assert.ok(result.outcome === "selected");
  assert.deepEqual(
    result.clips.map((clip) => clip.filename),
    ["c.mov", "a.mov", "b.mov"],
  );
});

test("unticking through the real prompt renumbers what is left", async () => {
  const io = fakeTerminal();
  const picking = pickClips(THREE_CLIPS, io);

  // Tick all three bottom-up, then untick the one ticked first.
  await press(io, [
    KEY.down,
    KEY.down,
    KEY.space, // c.mov
    KEY.up,
    KEY.space, // b.mov
    KEY.up,
    KEY.space, // a.mov
    KEY.down,
    KEY.down,
    KEY.space, // c.mov again, off
    KEY.enter,
  ]);

  const result = await picking;
  assert.ok(result.outcome === "selected");
  assert.deepEqual(
    result.clips.map((clip) => clip.filename),
    ["b.mov", "a.mov"],
  );
});

test("a clip ticked again after being unticked goes to the end", async () => {
  const io = fakeTerminal();
  const picking = pickClips(THREE_CLIPS, io);

  await press(io, [
    KEY.space, // a.mov on
    KEY.down,
    KEY.space, // b.mov on
    KEY.up,
    KEY.space, // a.mov off
    KEY.space, // a.mov on again — now last, not first
    KEY.enter,
  ]);

  const result = await picking;
  assert.ok(result.outcome === "selected");
  assert.deepEqual(
    result.clips.map((clip) => clip.filename),
    ["b.mov", "a.mov"],
  );
});

test("confirming with nothing ticked is empty, not an empty selection", async () => {
  const io = fakeTerminal();
  const picking = pickClips(THREE_CLIPS, io);

  await press(io, [KEY.down, KEY.up, KEY.enter]);

  const result = await picking;
  assert.equal(result.outcome, "empty");
});

test("cancelling discards ticks that were already made", async () => {
  const io = fakeTerminal();
  const picking = pickClips(THREE_CLIPS, io);

  await press(io, [KEY.space, KEY.down, KEY.space, KEY.escape]);

  const result = await picking;
  assert.equal(result.outcome, "cancelled");
});

test("an unreadable clip cannot be ticked through the real prompt", async () => {
  const io = fakeTerminal();
  const clips = [
    makeReadableClip("good.mov"),
    { unreadable: true as const, path: "/clips/broken.mov", filename: "broken.mov", reason: "ffprobe exited 1" },
    makeReadableClip("also-good.mov"),
  ];
  const picking = pickClips(clips, io);

  // Try to tick the broken one in the middle; only the two readable ones land.
  await press(io, [
    KEY.down,
    KEY.space, // broken.mov — ignored
    KEY.down,
    KEY.space, // also-good.mov
    KEY.up,
    KEY.up,
    KEY.space, // good.mov
    KEY.enter,
  ]);

  const result = await picking;
  assert.ok(result.outcome === "selected");
  assert.deepEqual(
    result.clips.map((clip) => clip.filename),
    ["also-good.mov", "good.mov"],
  );
});

test("a pipe rather than a terminal fails instead of hanging", async () => {
  const io = fakeTerminal();
  io.input.isTTY = false;

  await assert.rejects(
    async () => await pickClips(THREE_CLIPS, io),
    (error: Error) => error.message === NON_INTERACTIVE_MESSAGE,
  );
});
