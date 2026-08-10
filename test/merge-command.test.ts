import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import {
  CANCELLED_MESSAGE,
  INTERRUPTED_EXIT_CODE,
  NOTHING_PICKED_MESSAGE,
  STOPPED_MESSAGE,
  mergedMessage,
  runMerge,
  type MergeCommandIo,
} from "../src/commands/merge.ts";
import { MergeError, type MergeOutcome, type MergeRequest } from "../src/merge.ts";
import { NON_INTERACTIVE_MESSAGE } from "../src/picker.ts";
import { EMPTY_LIST_MESSAGE } from "../src/picker-render.ts";

import type { ConfirmResult } from "../src/confirm.ts";
import type { MismatchResult } from "../src/mismatch.ts";
import type { PickerResult } from "../src/picker-render.ts";
import type { ClipInfo, ReadableClip } from "../src/types.ts";

const FOLDER = "/clips";

/** A clip that differs from the others only where a test asks it to. */
function makeClip(filename: string, overrides: Partial<ReadableClip> = {}): ReadableClip {
  return {
    unreadable: false,
    path: path.join(FOLDER, filename),
    filename,
    width: 1920,
    height: 1080,
    rotation: 0,
    displayWidth: 1920,
    displayHeight: 1080,
    videoCodec: "h264",
    pixelFormat: "yuv420p",
    frameRate: "30/1",
    averageFrameRate: "30/1",
    audioCodec: "aac",
    sampleRate: 48000,
    channelLayout: "stereo",
    duration: 4,
    isVeneraOutput: false,
    ...overrides,
  };
}

/** Everything the command reached for, and everything it said. */
interface Recorder {
  readonly io: MergeCommandIo;
  readonly out: string[];
  readonly err: string[];
  readonly picked: (readonly ClipInfo[])[];
  readonly mismatches: number[];
  readonly confirmed: (readonly ReadableClip[])[];
  readonly merges: MergeRequest[];
}

interface Script {
  readonly clips?: readonly ClipInfo[];
  readonly scanError?: Error;
  readonly pick?: PickerResult;
  readonly pickError?: Error;
  readonly mismatch?: MismatchResult;
  readonly confirm?: ConfirmResult;
  readonly mergeError?: Error;
}

function recorder(script: Script): Recorder {
  const out: string[] = [];
  const err: string[] = [];
  const picked: (readonly ClipInfo[])[] = [];
  const mismatches: number[] = [];
  const confirmed: (readonly ReadableClip[])[] = [];
  const merges: MergeRequest[] = [];

  const io: MergeCommandIo = {
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    scan: async () => {
      if (script.scanError !== undefined) throw script.scanError;
      return script.clips ?? [];
    },
    pick: async (clips) => {
      picked.push(clips);
      if (script.pickError !== undefined) throw script.pickError;
      return script.pick ?? { outcome: "cancelled" };
    },
    resolveMismatch: async (report) => {
      mismatches.push(report.differences.length);
      return script.mismatch ?? { outcome: "stop" };
    },
    confirm: async (clips) => {
      confirmed.push(clips);
      return script.confirm ?? { outcome: "stop" };
    },
    merge: async (request): Promise<MergeOutcome> => {
      merges.push(request);
      if (script.mergeError !== undefined) throw script.mergeError;
      return { outputPath: request.outputPath, clips: request.clips.length };
    },
  };

  return { io, out, err, picked, mismatches, confirmed, merges };
}

function said(recorded: Recorder): string {
  return recorded.out.join("");
}

/** Every path that ends the run early must reach the merge. */
function wroteNothing(recorded: Recorder): void {
  assert.deepEqual(recorded.merges, [], "the merge should not have run");
}

test("an empty folder says so and never prompts", async () => {
  const recorded = recorder({ clips: [] });

  assert.equal(await runMerge(FOLDER, recorded.io), 0);
  assert.match(said(recorded), new RegExp(EMPTY_LIST_MESSAGE.replaceAll(".", "\\.")));
  assert.deepEqual(recorded.picked, [], "the picker should not have opened");
  wroteNothing(recorded);
});

test("a folder holding only unreadable clips still opens the picker", async () => {
  const unreadable: ClipInfo = {
    unreadable: true,
    path: `${FOLDER}/broken.mov`,
    filename: "broken.mov",
    reason: "moov atom not found",
  };
  const recorded = recorder({ clips: [unreadable], pick: { outcome: "cancelled" } });

  assert.equal(await runMerge(FOLDER, recorded.io), 0);
  assert.deepEqual(recorded.picked, [[unreadable]]);
  wroteNothing(recorded);
});

test("ticking nothing ends the run at zero", async () => {
  const recorded = recorder({ clips: [makeClip("a.mov")], pick: { outcome: "empty" } });

  assert.equal(await runMerge(FOLDER, recorded.io), 0);
  assert.match(said(recorded), /No clips ticked/);
  assert.equal(said(recorded).includes(NOTHING_PICKED_MESSAGE), true);
  assert.deepEqual(recorded.confirmed, []);
  wroteNothing(recorded);
});

test("cancelling the picker ends the run at zero", async () => {
  const recorded = recorder({
    clips: [makeClip("a.mov")],
    pick: { outcome: "cancelled" },
  });

  assert.equal(await runMerge(FOLDER, recorded.io), 0);
  assert.ok(said(recorded).includes(CANCELLED_MESSAGE));
  assert.deepEqual(recorded.confirmed, []);
  wroteNothing(recorded);
});

test("no terminal is reported as a sentence, not a stack trace", async () => {
  const recorded = recorder({
    clips: [makeClip("a.mov")],
    pickError: new Error(NON_INTERACTIVE_MESSAGE),
  });

  assert.notEqual(await runMerge(FOLDER, recorded.io), 0);

  const reported = recorded.err.join("");
  assert.ok(reported.includes(NON_INTERACTIVE_MESSAGE), reported);
  assert.ok(!reported.includes("    at "), "an error message must carry no stack");
  wroteNothing(recorded);
});

test("a scan that fails is reported without a stack, at a non-zero code", async () => {
  const recorded = recorder({ scanError: new Error("EACCES: permission denied") });

  assert.equal(await runMerge(FOLDER, recorded.io), 1);
  assert.match(recorded.err.join(""), /permission denied/);
  assert.ok(!recorded.err.join("").includes("    at "));
  wroteNothing(recorded);
});

test("a compatible selection goes straight to the confirmation", async () => {
  const a = makeClip("a.mov");
  const b = makeClip("b.mov");
  const outputPath = path.join(FOLDER, "a-merged-2.mov");
  const recorded = recorder({
    clips: [a, b],
    pick: { outcome: "selected", clips: [b, a] },
    confirm: { outcome: "proceed", clips: [b, a], outputPath, reserved: true },
  });

  assert.equal(await runMerge(FOLDER, recorded.io), 0);

  assert.deepEqual(recorded.mismatches, [], "no mismatch should have been reported");
  // Tick order, not list order.
  assert.deepEqual(recorded.confirmed, [[b, a]]);
  assert.deepEqual(recorded.merges, [
    { clips: [b, a], outputPath, reserved: true },
  ]);
  assert.ok(said(recorded).includes(mergedMessage({ outputPath, clips: 2 })));
});

test("an incompatible selection is resolved before the confirmation", async () => {
  const a = makeClip("a.mov");
  const b = makeClip("b.mov");
  const odd = makeClip("odd.mov", { width: 1280, height: 720 });
  const outputPath = path.join(FOLDER, "a-merged-2.mov");

  const recorded = recorder({
    clips: [a, b, odd],
    pick: { outcome: "selected", clips: [a, b, odd] },
    mismatch: { outcome: "continue", clips: [a, b] },
    confirm: { outcome: "proceed", clips: [a, b], outputPath, reserved: true },
  });

  assert.equal(await runMerge(FOLDER, recorded.io), 0);

  assert.deepEqual(recorded.mismatches, [1], "one clip should have been the outlier");
  assert.deepEqual(recorded.confirmed, [[a, b]]);
  assert.deepEqual(recorded.merges[0]?.clips, [a, b]);
});

test("declining the mismatch offer ends the run at zero, before any name is taken", async () => {
  const a = makeClip("a.mov");
  const odd = makeClip("odd.mov", { width: 1280, height: 720 });
  const recorded = recorder({
    clips: [a, odd],
    pick: { outcome: "selected", clips: [a, odd] },
    mismatch: { outcome: "stop" },
  });

  assert.equal(await runMerge(FOLDER, recorded.io), 0);
  assert.ok(said(recorded).includes(STOPPED_MESSAGE));
  assert.deepEqual(recorded.confirmed, [], "no name should have been reserved");
  wroteNothing(recorded);
});

test("declining the confirmation ends the run at zero", async () => {
  const a = makeClip("a.mov");
  const recorded = recorder({
    clips: [a],
    pick: { outcome: "selected", clips: [a] },
    confirm: { outcome: "stop" },
  });

  assert.equal(await runMerge(FOLDER, recorded.io), 0);
  assert.ok(said(recorded).includes(STOPPED_MESSAGE));
  wroteNothing(recorded);
});

test("a failed merge reports what failed at a non-zero code", async () => {
  const a = makeClip("a.mov");
  const outputPath = path.join(FOLDER, "a-merged-1.mov");
  const recorded = recorder({
    clips: [a],
    pick: { outcome: "selected", clips: [a] },
    confirm: { outcome: "proceed", clips: [a], outputPath, reserved: true },
    mergeError: new MergeError(
      "ffmpeg could not merge into a-merged-1.mov (exit 1).\nInvalid data found when processing input",
    ),
  });

  const code = await runMerge(FOLDER, recorded.io);

  assert.notEqual(code, 0);
  assert.equal(code, 1);
  const reported = recorded.err.join("");
  assert.match(reported, /Invalid data found when processing input/);
  assert.ok(!reported.includes("    at "));
  // The merge was attempted, but nothing was announced as finished.
  assert.equal(said(recorded).includes("Merged"), false);
});

test("an interrupted merge reports the interrupt at the conventional code", async () => {
  const a = makeClip("a.mov");
  const outputPath = path.join(FOLDER, "a-merged-1.mov");
  const recorded = recorder({
    clips: [a],
    pick: { outcome: "selected", clips: [a] },
    confirm: { outcome: "proceed", clips: [a], outputPath, reserved: true },
    mergeError: new MergeError("Merge stopped — nothing was written.", {
      interrupted: true,
    }),
  });

  assert.equal(await runMerge(FOLDER, recorded.io), INTERRUPTED_EXIT_CODE);
  assert.notEqual(INTERRUPTED_EXIT_CODE, 0);
  assert.match(said(recorded) + recorded.err.join(""), /nothing was written/);
  assert.equal(said(recorded).includes("Merged"), false);
});

test("the finished file is announced by name, counted in clips", async () => {
  assert.equal(
    mergedMessage({ outputPath: "/clips/holiday.mov", clips: 3 }),
    "Merged 3 clips into /clips/holiday.mov",
  );
  assert.equal(
    mergedMessage({ outputPath: "/clips/one.mov", clips: 1 }),
    "Merged 1 clip into /clips/one.mov",
  );
});
