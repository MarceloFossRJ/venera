import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";

import { PROPERTY_LABELS, checkCompatibility, type CompatibilityReport } from "../src/compat.ts";
import {
  MISMATCH_TITLE,
  NO_SUBSET_MESSAGE,
  OFFER_HEADING,
  OUTLIERS_HEADING,
  WARNINGS_HEADING,
  renderMismatch,
  resolveMismatch,
  type MismatchIo,
  type MismatchResult,
} from "../src/mismatch.ts";
import { createConfirmPrompt } from "../src/prompt.ts";
import type { ConfirmPrompt, ConfirmQuestion } from "../src/prompt.ts";
import type { ReadableClip } from "../src/types.ts";

/**
 * The same plausible clip the compatibility tests use, overridable one field at
 * a time, so a test only ever states the property it is about.
 */
type ClipOverrides = { readonly [K in keyof ReadableClip]?: ReadableClip[K] | undefined };

function makeClip(filename: string, overrides: ClipOverrides = {}): ReadableClip {
  const width = overrides.width ?? 1920;
  const height = overrides.height ?? 1080;
  const rotation = overrides.rotation ?? 0;
  const quarterTurn = rotation === 90 || rotation === 270;
  const frameRate = overrides.frameRate ?? "30/1";

  const merged: Record<string, unknown> = {
    unreadable: false,
    path: `/clips/${filename}`,
    filename,
    width,
    height,
    rotation,
    displayWidth: quarterTurn ? height : width,
    displayHeight: quarterTurn ? width : height,
    videoCodec: "h264",
    pixelFormat: "yuv420p",
    frameRate,
    averageFrameRate: frameRate,
    audioCodec: "aac",
    sampleRate: 48000,
    channelLayout: "stereo",
    duration: 5,
    isVeneraOutput: false,
    ...overrides,
  };

  // An absent audio field must be missing, not present-and-undefined: that is
  // the distinction the grouping — and so the report — relies on.
  for (const [key, value] of Object.entries(merged)) {
    if (value === undefined) delete merged[key];
  }

  return merged as unknown as ReadableClip;
}

/** The report for `clips`, asserted to be incompatible and handed back narrowed. */
function incompatibleReport(
  clips: readonly ReadableClip[],
): Extract<CompatibilityReport, { kind: "subset" | "no-subset" }> {
  const report = checkCompatibility(clips);
  assert.ok(report.kind !== "compatible", "expected these clips to be incompatible");
  return report;
}

function names(clips: readonly ReadableClip[]): string[] {
  return clips.map((clip) => clip.filename);
}

/** Everything `resolveMismatch` wrote, plus every question it asked. */
interface Recorded {
  readonly io: MismatchIo;
  readonly written: string[];
  readonly questions: ConfirmQuestion[];
}

function recording(answer: boolean | ConfirmPrompt): Recorded {
  const written: string[] = [];
  const questions: ConfirmQuestion[] = [];
  const confirm: ConfirmPrompt = async (question) => {
    questions.push(question);
    return typeof answer === "boolean" ? answer : answer(question);
  };

  return {
    io: {
      write: (text) => {
        written.push(text);
      },
      confirm,
    },
    written,
    questions,
  };
}

/** The whole report as lines, so a test can assert on one exact line. */
function writtenLines(recorded: Recorded): string[] {
  return recorded.written.join("").split("\n");
}

test("a one-outlier selection names the outlier, the property, and both values", async () => {
  const report = incompatibleReport([
    makeClip("a.mov"),
    makeClip("b.mov", { frameRate: "60/1" }),
    makeClip("c.mov"),
  ]);

  const recorded = recording(true);
  const result = await resolveMismatch(report, recorded.io);

  const lines = writtenLines(recorded);
  assert.ok(lines.includes(MISMATCH_TITLE), lines.join("\n"));
  assert.ok(lines.includes(OUTLIERS_HEADING));
  assert.ok(
    lines.includes(`  b.mov — ${PROPERTY_LABELS.frameRate} 60/1, not 30/1`),
    lines.join("\n"),
  );

  assert.equal(result.outcome, "continue");
  assert.ok(result.outcome === "continue");
  assert.deepEqual(names(result.clips), ["a.mov", "c.mov"]);
});

test("the offer keeps tick order rather than list order", async () => {
  // Ticked last-first-middle: any re-sorting, by name or by path, shows up.
  const report = incompatibleReport([
    makeClip("z.mov"),
    makeClip("a.mov", { videoCodec: "hevc" }),
    makeClip("m.mov"),
  ]);

  const recorded = recording(true);
  const result = await resolveMismatch(report, recorded.io);

  assert.ok(result.outcome === "continue");
  assert.deepEqual(names(result.clips), ["z.mov", "m.mov"]);

  const lines = writtenLines(recorded);
  const offer = lines.indexOf(OFFER_HEADING);
  assert.notEqual(offer, -1, lines.join("\n"));
  assert.deepEqual(lines.slice(offer + 1, offer + 3), ["  1. z.mov", "  2. m.mov"]);
});

test("declining the offer ends the run with nothing to merge", async () => {
  const report = incompatibleReport([
    makeClip("a.mov"),
    makeClip("b.mov", { frameRate: "60/1" }),
    makeClip("c.mov"),
  ]);

  const recorded = recording(false);
  const result = await resolveMismatch(report, recorded.io);

  assert.deepEqual(result, { outcome: "stop" });
  assert.equal(recorded.questions.length, 1, "the offer is made exactly once");
  // The mismatch is still explained: declining is not a silent exit.
  assert.ok(writtenLines(recorded).includes(MISMATCH_TITLE));
});

test("the offer says how many clips it keeps and how many it drops", async () => {
  const report = incompatibleReport([
    makeClip("a.mov"),
    makeClip("b.mov", { frameRate: "60/1" }),
    makeClip("c.mov"),
  ]);

  const recorded = recording(false);
  await resolveMismatch(report, recorded.io);

  const [question] = recorded.questions;
  assert.ok(question !== undefined);
  assert.match(question.message, /\b2\b.*\b1\b/);
  assert.equal(question.initialValue, false, "enter must not silently drop a clip");
});

test("a selection with no compatible pair reports it and offers nothing", async () => {
  const report = incompatibleReport([
    makeClip("a.mov"),
    makeClip("b.mov", { videoCodec: "hevc" }),
    makeClip("c.mov", { width: 1280, height: 720 }),
  ]);
  assert.equal(report.kind, "no-subset");

  const recorded = recording(true);
  const result = await resolveMismatch(report, recorded.io);

  assert.deepEqual(result, { outcome: "stop" });
  assert.deepEqual(recorded.questions, [], "there is nothing worth offering");

  const lines = writtenLines(recorded);
  assert.ok(lines.includes(NO_SUBSET_MESSAGE), lines.join("\n"));
  assert.ok(!lines.includes(OFFER_HEADING));
  assert.ok(lines.includes(`  b.mov — ${PROPERTY_LABELS.videoCodec} hevc, not h264`));
  assert.ok(lines.includes(`  c.mov — ${PROPERTY_LABELS.dimensions} 1280x720, not 1920x1080`));
  // The values are all relative to a baseline, so the report names it.
  assert.ok(lines.some((line) => line.includes("a.mov")), lines.join("\n"));
});

test("a clip differing on several properties at once names each of them", () => {
  const report = incompatibleReport([
    makeClip("a.mov"),
    makeClip("b.mov", {
      width: 1280,
      height: 720,
      videoCodec: "hevc",
      channelLayout: "mono",
    }),
    makeClip("c.mov"),
  ]);

  const line = renderMismatch(report)
    .split("\n")
    .find((candidate) => candidate.includes("b.mov"));

  assert.ok(line !== undefined, renderMismatch(report));
  assert.ok(line.includes(`${PROPERTY_LABELS.dimensions} 1280x720, not 1920x1080`), line);
  assert.ok(line.includes(`${PROPERTY_LABELS.videoCodec} hevc, not h264`), line);
  assert.ok(line.includes(`${PROPERTY_LABELS.channelLayout} mono, not stereo`), line);
});

test("a clip with no audio reads as absent rather than blank", () => {
  const report = incompatibleReport([
    makeClip("loud.mov"),
    makeClip("silent.mov", {
      audioCodec: undefined,
      sampleRate: undefined,
      channelLayout: undefined,
    }),
  ]);

  const rendered = renderMismatch(report);

  assert.ok(rendered.includes(`${PROPERTY_LABELS.audioCodec} none, not aac`), rendered);
  assert.ok(rendered.includes(`${PROPERTY_LABELS.sampleRate} none, not 48000`), rendered);
});

test("a divergent frame rate is surfaced as a warning, not as a difference", () => {
  const report = incompatibleReport([
    makeClip("steady.mov"),
    makeClip("variable.mov", { averageFrameRate: "75/7" }),
    makeClip("other.mov", { videoCodec: "hevc" }),
  ]);
  assert.equal(report.warnings.length, 1);

  const lines = renderMismatch(report).split("\n");

  assert.ok(lines.includes(WARNINGS_HEADING), lines.join("\n"));
  assert.ok(
    lines.some((line) => line.includes("variable.mov") && line.includes("75/7")),
    lines.join("\n"),
  );
});

test("a report without warnings says nothing about frame rates", () => {
  const report = incompatibleReport([makeClip("a.mov"), makeClip("b.mov", { videoCodec: "hevc" })]);

  assert.ok(!renderMismatch(report).includes(WARNINGS_HEADING));
});

test("the clips the offer continues with are themselves compatible", async () => {
  const report = incompatibleReport([
    makeClip("trio-1.mov"),
    makeClip("pair-1.mov", { sampleRate: 44100 }),
    makeClip("trio-2.mov"),
    makeClip("lonely.mov", { rotation: 90 }),
    makeClip("pair-2.mov", { sampleRate: 44100 }),
    makeClip("trio-3.mov"),
  ]);

  const result = await resolveMismatch(report, recording(true).io);

  assert.ok(result.outcome === "continue");
  assert.deepEqual(names(result.clips), ["trio-1.mov", "trio-2.mov", "trio-3.mov"]);
  // The whole point of the offer: what it hands on can be stream-copied.
  assert.equal(checkCompatibility(result.clips).kind, "compatible");
});

test("rendering is pure: it neither writes nor prompts", () => {
  const report = incompatibleReport([makeClip("a.mov"), makeClip("b.mov", { videoCodec: "hevc" })]);

  assert.equal(renderMismatch(report), renderMismatch(report));
});

test("a compatible report is not something this module accepts", () => {
  const report = checkCompatibility([makeClip("a.mov"), makeClip("b.mov")]);
  assert.equal(report.kind, "compatible");

  // A compatible selection never reaches the offer, and the type says so:
  // `npm run typecheck` fails if the call below ever starts compiling.
  const rejected = (): Promise<MismatchResult> =>
    // @ts-expect-error — `resolveMismatch` takes an incompatible report only.
    resolveMismatch(report, recording(false).io);

  assert.equal(typeof rejected, "function");
});

test("ctrl-c at the offer is a decline", async () => {
  const report = incompatibleReport([
    makeClip("a.mov"),
    makeClip("b.mov", { frameRate: "60/1" }),
    makeClip("c.mov"),
  ]);

  const input = new PassThrough();
  const output = new PassThrough();
  output.resume();

  const written: string[] = [];
  const pending = resolveMismatch(report, {
    write: (text) => {
      written.push(text);
    },
    confirm: createConfirmPrompt({ input, output }),
  });

  // The real prompt, driven through streams instead of a terminal: \x03 is the
  // ctrl-c clack answers with its cancellation symbol.
  setTimeout(() => input.write("\x03"), 20);

  assert.deepEqual(await pending, { outcome: "stop" });
  assert.ok(written.join("").includes(MISMATCH_TITLE));
});

test("answering the real prompt yes continues with the subset", async () => {
  const report = incompatibleReport([
    makeClip("a.mov"),
    makeClip("b.mov", { frameRate: "60/1" }),
    makeClip("c.mov"),
  ]);

  const input = new PassThrough();
  const output = new PassThrough();
  output.resume();

  const pending = resolveMismatch(report, {
    write: () => {},
    confirm: createConfirmPrompt({ input, output }),
  });

  setTimeout(() => input.write("y"), 20);
  setTimeout(() => input.write("\r"), 40);

  const result = await pending;
  assert.ok(result.outcome === "continue");
  assert.deepEqual(names(result.clips), ["a.mov", "c.mov"]);
});
