import assert from "node:assert/strict";
import { test } from "node:test";

import {
  checkCompatibility,
  COMPARED_PROPERTIES,
  formatProperty,
  PROPERTY_LABELS,
  type ComparedProperty,
  type CompatibilityReport,
} from "../src/compat.ts";
import type { ReadableClip } from "../src/types.ts";

/**
 * Every field of a plausible clip, overridable one at a time. Display
 * dimensions and the computed frame rate follow their sources unless a test
 * overrides them, so a test only ever states the property it is about.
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

  // `exactOptionalPropertyTypes` means an absent audio field must be missing,
  // not present-and-undefined: that is the distinction the grouping relies on.
  for (const [key, value] of Object.entries(merged)) {
    if (value === undefined) delete merged[key];
  }

  return merged as unknown as ReadableClip;
}

/** A clip with no audio stream at all, the way `probeClip` reports one. */
function silentClip(filename: string, overrides: ClipOverrides = {}): ReadableClip {
  return makeClip(filename, {
    audioCodec: undefined,
    sampleRate: undefined,
    channelLayout: undefined,
    ...overrides,
  });
}

function names(clips: readonly ReadableClip[]): string[] {
  return clips.map((clip) => clip.filename);
}

/** Asserts the report is incompatible and hands it back narrowed. */
function assertIncompatible(
  report: CompatibilityReport,
): Extract<CompatibilityReport, { kind: "subset" | "no-subset" }> {
  assert.notEqual(report.kind, "compatible");
  assert.ok(report.kind !== "compatible");
  return report;
}

/** The differing clips as `filename -> differing property names`. */
function differencesByName(
  report: Extract<CompatibilityReport, { kind: "subset" | "no-subset" }>,
): Record<string, ComparedProperty[]> {
  return Object.fromEntries(
    report.differences.map((difference) => [
      difference.clip.filename,
      [...difference.properties],
    ]),
  );
}

test("a uniform set is compatible and keeps its tick order", () => {
  const clips = [makeClip("c.mov"), makeClip("a.mov"), makeClip("b.mov")];

  const report = checkCompatibility(clips);

  assert.equal(report.kind, "compatible");
  assert.ok(report.kind === "compatible");
  assert.deepEqual(names(report.clips), ["c.mov", "a.mov", "b.mov"]);
  assert.deepEqual(report.warnings, []);
});

test("a single clip is compatible", () => {
  const report = checkCompatibility([makeClip("only.mov")]);

  assert.equal(report.kind, "compatible");
  assert.ok(report.kind === "compatible");
  assert.deepEqual(names(report.clips), ["only.mov"]);
});

test("an empty selection is compatible with nothing in it", () => {
  const report = checkCompatibility([]);

  assert.equal(report.kind, "compatible");
  assert.ok(report.kind === "compatible");
  assert.deepEqual(report.clips, []);
});

test("one clip differing on coded dimensions is named, with that property", () => {
  const clips = [
    makeClip("a.mov"),
    makeClip("b.mov", { width: 1280, height: 720 }),
    makeClip("c.mov"),
  ];

  const report = assertIncompatible(checkCompatibility(clips));

  assert.equal(report.kind, "subset");
  assert.deepEqual(names(report.largestGroup.clips), ["a.mov", "c.mov"]);
  assert.deepEqual(differencesByName(report), { "b.mov": ["dimensions"] });
});

test("a clip differing only on video codec is incompatible", () => {
  const clips = [makeClip("a.mov"), makeClip("b.mov", { videoCodec: "hevc" })];

  const report = assertIncompatible(checkCompatibility(clips));

  assert.deepEqual(differencesByName(report), { "b.mov": ["videoCodec"] });
});

test("a clip differing only on pixel format is incompatible", () => {
  const clips = [makeClip("a.mov"), makeClip("b.mov", { pixelFormat: "yuv422p10le" })];

  const report = assertIncompatible(checkCompatibility(clips));

  assert.deepEqual(differencesByName(report), { "b.mov": ["pixelFormat"] });
});

test("a clip differing only on declared frame rate is incompatible", () => {
  const clips = [makeClip("a.mov"), makeClip("b.mov", { frameRate: "60/1" })];

  const report = assertIncompatible(checkCompatibility(clips));

  assert.deepEqual(differencesByName(report), { "b.mov": ["frameRate"] });
  assert.deepEqual(report.warnings, []);
});

test("a clip differing only on sample rate is incompatible", () => {
  const clips = [makeClip("a.mov"), makeClip("b.mov", { sampleRate: 44100 })];

  const report = assertIncompatible(checkCompatibility(clips));

  assert.deepEqual(differencesByName(report), { "b.mov": ["sampleRate"] });
});

test("a clip differing only on channel layout is incompatible", () => {
  const clips = [makeClip("a.mov"), makeClip("b.mov", { channelLayout: "mono" })];

  const report = assertIncompatible(checkCompatibility(clips));

  assert.deepEqual(differencesByName(report), { "b.mov": ["channelLayout"] });
});

test("a half turn is incompatible even though the display dimensions match", () => {
  const upright = makeClip("upright.mov");
  const upsideDown = makeClip("upside-down.mov", { rotation: 180 });

  // The premise: these two really are indistinguishable by display dimensions.
  assert.equal(upright.displayWidth, upsideDown.displayWidth);
  assert.equal(upright.displayHeight, upsideDown.displayHeight);

  const report = assertIncompatible(checkCompatibility([upright, upsideDown]));

  assert.equal(report.kind, "no-subset");
  assert.deepEqual(differencesByName(report), { "upside-down.mov": ["rotation"] });
});

test("matching display dimensions over swapped coded dimensions are incompatible", () => {
  const landscape = makeClip("landscape.mov", { width: 1920, height: 1080, rotation: 0 });
  const portrait = makeClip("portrait.mov", { width: 1080, height: 1920, rotation: 90 });

  // The premise: a quarter turn makes the portrait clip display as landscape.
  assert.equal(landscape.displayWidth, portrait.displayWidth);
  assert.equal(landscape.displayHeight, portrait.displayHeight);

  const report = assertIncompatible(checkCompatibility([landscape, portrait]));

  assert.deepEqual(differencesByName(report), {
    "portrait.mov": ["dimensions", "rotation"],
  });
});

test("a clip with audio among silent clips is incompatible", () => {
  const clips = [silentClip("a.mov"), makeClip("loud.mov"), silentClip("b.mov")];

  const report = assertIncompatible(checkCompatibility(clips));

  assert.equal(report.kind, "subset");
  assert.deepEqual(names(report.largestGroup.clips), ["a.mov", "b.mov"]);
  assert.deepEqual(differencesByName(report), {
    "loud.mov": ["audioCodec", "sampleRate", "channelLayout"],
  });
});

test("clips that all lack audio are compatible on the audio properties", () => {
  const report = checkCompatibility([silentClip("a.mov"), silentClip("b.mov")]);

  assert.equal(report.kind, "compatible");
});

test("two equally sized groups offer the one holding the earliest-ticked clip", () => {
  const clips = [
    makeClip("first.mov", { frameRate: "24/1" }),
    makeClip("second.mov"),
    makeClip("third.mov", { frameRate: "24/1" }),
    makeClip("fourth.mov"),
  ];

  const report = assertIncompatible(checkCompatibility(clips));

  assert.equal(report.kind, "subset");
  assert.deepEqual(names(report.largestGroup.clips), ["first.mov", "third.mov"]);
  assert.deepEqual(Object.keys(differencesByName(report)), ["second.mov", "fourth.mov"]);
});

test("a three-way tie offers the group holding the earliest-ticked clip", () => {
  const clips = [
    makeClip("a1.mov", { videoCodec: "prores" }),
    makeClip("b1.mov", { videoCodec: "hevc" }),
    makeClip("c1.mov"),
    makeClip("c2.mov"),
    makeClip("b2.mov", { videoCodec: "hevc" }),
    makeClip("a2.mov", { videoCodec: "prores" }),
  ];

  const report = assertIncompatible(checkCompatibility(clips));

  assert.equal(report.kind, "subset");
  assert.deepEqual(names(report.largestGroup.clips), ["a1.mov", "a2.mov"]);
  assert.equal(report.groups.length, 3);
  assert.deepEqual(
    report.groups.map((group) => names(group.clips)),
    [["a1.mov", "a2.mov"], ["b1.mov", "b2.mov"], ["c1.mov", "c2.mov"]],
  );
});

test("groups of three, two and one offer the group of three", () => {
  const clips = [
    makeClip("pair-1.mov", { sampleRate: 44100 }),
    makeClip("trio-1.mov"),
    makeClip("lonely.mov", { videoCodec: "prores" }),
    makeClip("trio-2.mov"),
    makeClip("pair-2.mov", { sampleRate: 44100 }),
    makeClip("trio-3.mov"),
  ];

  const report = assertIncompatible(checkCompatibility(clips));

  assert.equal(report.kind, "subset");
  assert.deepEqual(names(report.largestGroup.clips), [
    "trio-1.mov",
    "trio-2.mov",
    "trio-3.mov",
  ]);
  assert.deepEqual(Object.keys(differencesByName(report)), [
    "pair-1.mov",
    "lonely.mov",
    "pair-2.mov",
  ]);
});

test("a set where every clip differs from every other offers no group", () => {
  const clips = [
    makeClip("a.mov"),
    makeClip("b.mov", { videoCodec: "hevc" }),
    makeClip("c.mov", { width: 1280, height: 720 }),
  ];

  const report = assertIncompatible(checkCompatibility(clips));

  assert.equal(report.kind, "no-subset");
  assert.equal(report.groups.length, 3);
  assert.deepEqual(names(report.largestGroup.clips), ["a.mov"]);
  assert.deepEqual(differencesByName(report), {
    "b.mov": ["videoCodec"],
    "c.mov": ["dimensions"],
  });
});

test("a declared rate diverging from the computed average warns but stays compatible", () => {
  const clips = [
    makeClip("steady.mov"),
    makeClip("variable.mov", { frameRate: "30/1", averageFrameRate: "75/7" }),
  ];

  const report = checkCompatibility(clips);

  assert.equal(report.kind, "compatible");
  assert.equal(report.warnings.length, 1);
  const [warning] = report.warnings;
  assert.ok(warning !== undefined);
  assert.equal(warning.clip.filename, "variable.mov");
  assert.equal(warning.declared, "30/1");
  assert.equal(warning.computed, "75/7");
});

test("the same rate written as a different fraction does not warn", () => {
  const report = checkCompatibility([
    makeClip("a.mov", { frameRate: "30/1", averageFrameRate: "60/2" }),
  ]);

  assert.deepEqual(report.warnings, []);
});

test("a near-miss NTSC average diverges from a whole declared rate", () => {
  const report = checkCompatibility([
    makeClip("a.mov", { frameRate: "30/1", averageFrameRate: "30000/1001" }),
  ]);

  assert.equal(report.warnings.length, 1);
});

test("an unreported average rate does not warn against itself", () => {
  const report = checkCompatibility([
    makeClip("a.mov", { frameRate: "0/0", averageFrameRate: "0/0" }),
  ]);

  assert.deepEqual(report.warnings, []);
});

test("warnings survive an incompatible verdict", () => {
  const clips = [
    makeClip("a.mov", { averageFrameRate: "2997/100" }),
    makeClip("b.mov", { videoCodec: "hevc" }),
  ];

  const report = assertIncompatible(checkCompatibility(clips));

  assert.deepEqual(
    report.warnings.map((warning) => warning.clip.filename),
    ["a.mov"],
  );
});

test("a clip differing on several properties names all of them, in compare order", () => {
  const clips = [
    makeClip("a.mov"),
    makeClip("b.mov", {
      width: 1280,
      height: 720,
      videoCodec: "hevc",
      channelLayout: "mono",
    }),
    makeClip("c.mov"),
  ];

  const report = assertIncompatible(checkCompatibility(clips));

  assert.deepEqual(differencesByName(report), {
    "b.mov": ["dimensions", "videoCodec", "channelLayout"],
  });
});

test("every compared property has a human-facing label", () => {
  assert.deepEqual(Object.keys(PROPERTY_LABELS).sort(), [...COMPARED_PROPERTIES].sort());
  for (const property of COMPARED_PROPERTIES) {
    assert.match(PROPERTY_LABELS[property], /^[a-z][a-z ]+$/);
  }
});

test("property values render for display, including absent audio", () => {
  const clip = makeClip("a.mov", { rotation: 90 });

  assert.equal(formatProperty(clip, "dimensions"), "1920x1080");
  assert.equal(formatProperty(clip, "rotation"), "90°");
  assert.equal(formatProperty(clip, "frameRate"), "30/1");
  assert.equal(formatProperty(clip, "sampleRate"), "48000");
  assert.equal(formatProperty(silentClip("b.mov"), "audioCodec"), "none");
  assert.equal(formatProperty(silentClip("b.mov"), "sampleRate"), "none");
});
