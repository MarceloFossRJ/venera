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
import { makeReadableClip, names, type ClipOverrides } from "./fixtures.ts";

/** A clip with no audio stream at all, the way `probeClip` reports one. */
function silentClip(filename: string, overrides: ClipOverrides = {}): ReadableClip {
  return makeReadableClip(filename, {
    audioCodec: undefined,
    sampleRate: undefined,
    channelLayout: undefined,
    ...overrides,
  });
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
  const clips = [makeReadableClip("c.mov"), makeReadableClip("a.mov"), makeReadableClip("b.mov")];

  const report = checkCompatibility(clips);

  assert.equal(report.kind, "compatible");
  assert.ok(report.kind === "compatible");
  assert.deepEqual(names(report.clips), ["c.mov", "a.mov", "b.mov"]);
  assert.deepEqual(report.warnings, []);
});

test("a single clip is compatible", () => {
  const report = checkCompatibility([makeReadableClip("only.mov")]);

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
    makeReadableClip("a.mov"),
    makeReadableClip("b.mov", { width: 1280, height: 720 }),
    makeReadableClip("c.mov"),
  ];

  const report = assertIncompatible(checkCompatibility(clips));

  assert.equal(report.kind, "subset");
  assert.deepEqual(names(report.largestGroup.clips), ["a.mov", "c.mov"]);
  assert.deepEqual(differencesByName(report), { "b.mov": ["dimensions"] });
});

test("a clip differing only on video codec is incompatible", () => {
  const clips = [makeReadableClip("a.mov"), makeReadableClip("b.mov", { videoCodec: "hevc" })];

  const report = assertIncompatible(checkCompatibility(clips));

  assert.deepEqual(differencesByName(report), { "b.mov": ["videoCodec"] });
});

test("a clip differing only on pixel format is incompatible", () => {
  const clips = [makeReadableClip("a.mov"), makeReadableClip("b.mov", { pixelFormat: "yuv422p10le" })];

  const report = assertIncompatible(checkCompatibility(clips));

  assert.deepEqual(differencesByName(report), { "b.mov": ["pixelFormat"] });
});

test("a clip differing only on declared frame rate is incompatible", () => {
  const clips = [makeReadableClip("a.mov"), makeReadableClip("b.mov", { frameRate: "60/1" })];

  const report = assertIncompatible(checkCompatibility(clips));

  assert.deepEqual(differencesByName(report), { "b.mov": ["frameRate"] });
  assert.deepEqual(report.warnings, []);
});

test("a clip differing only on sample rate is incompatible", () => {
  const clips = [makeReadableClip("a.mov"), makeReadableClip("b.mov", { sampleRate: 44100 })];

  const report = assertIncompatible(checkCompatibility(clips));

  assert.deepEqual(differencesByName(report), { "b.mov": ["sampleRate"] });
});

test("a clip differing only on channel layout is incompatible", () => {
  const clips = [makeReadableClip("a.mov"), makeReadableClip("b.mov", { channelLayout: "mono" })];

  const report = assertIncompatible(checkCompatibility(clips));

  assert.deepEqual(differencesByName(report), { "b.mov": ["channelLayout"] });
});

test("a half turn is incompatible even though the display dimensions match", () => {
  const upright = makeReadableClip("upright.mov");
  const upsideDown = makeReadableClip("upside-down.mov", { rotation: 180 });

  // The premise: these two really are indistinguishable by display dimensions.
  assert.equal(upright.displayWidth, upsideDown.displayWidth);
  assert.equal(upright.displayHeight, upsideDown.displayHeight);

  const report = assertIncompatible(checkCompatibility([upright, upsideDown]));

  assert.equal(report.kind, "no-subset");
  assert.deepEqual(differencesByName(report), { "upside-down.mov": ["rotation"] });
});

test("matching display dimensions over swapped coded dimensions are incompatible", () => {
  const landscape = makeReadableClip("landscape.mov", { width: 1920, height: 1080, rotation: 0 });
  const portrait = makeReadableClip("portrait.mov", { width: 1080, height: 1920, rotation: 90 });

  // The premise: a quarter turn makes the portrait clip display as landscape.
  assert.equal(landscape.displayWidth, portrait.displayWidth);
  assert.equal(landscape.displayHeight, portrait.displayHeight);

  const report = assertIncompatible(checkCompatibility([landscape, portrait]));

  assert.deepEqual(differencesByName(report), {
    "portrait.mov": ["dimensions", "rotation"],
  });
});

test("a clip with audio among silent clips is incompatible", () => {
  const clips = [silentClip("a.mov"), makeReadableClip("loud.mov"), silentClip("b.mov")];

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

test("an unreported frame rate is not the same value as a reported 0/0", () => {
  // ffprobe emits `"0/0"` for some mov streams — a rate it holds but could not
  // compute — and omits `r_frame_rate` entirely for others. Collapsing the
  // absent one onto a `"0/0"` sentinel made these two hash alike, so the
  // stream-copy gate passed on clips nothing had actually compared.
  const reported = makeReadableClip("reported.mov", { frameRate: "0/0" });
  const absent = makeReadableClip("absent.mov", { frameRate: undefined });

  assert.equal(reported.frameRate, "0/0");
  assert.equal("frameRate" in absent, false, "the field must be missing, not undefined");

  const report = assertIncompatible(checkCompatibility([reported, absent]));

  assert.equal(report.kind, "no-subset");
  assert.deepEqual(differencesByName(report), { "absent.mov": ["frameRate"] });
});

test("an unreported video codec is not the same value as a codec named unknown", () => {
  const named = makeReadableClip("named.mov", { videoCodec: "unknown" });
  const absent = makeReadableClip("absent.mov", { videoCodec: undefined });

  const report = assertIncompatible(checkCompatibility([named, absent]));

  assert.deepEqual(differencesByName(report), { "absent.mov": ["videoCodec"] });
});

test("an unreported pixel format is not the same value as a format named unknown", () => {
  const named = makeReadableClip("named.mov", { pixelFormat: "unknown" });
  const absent = makeReadableClip("absent.mov", { pixelFormat: undefined });

  const report = assertIncompatible(checkCompatibility([named, absent]));

  assert.deepEqual(differencesByName(report), { "absent.mov": ["pixelFormat"] });
});

test("an absent video field is reported as an absence, not as a sentinel", () => {
  const absent = makeReadableClip("absent.mov", {
    videoCodec: undefined,
    frameRate: undefined,
  });

  assert.equal(formatProperty(absent, "videoCodec"), "none");
  assert.equal(formatProperty(absent, "frameRate"), "none");
});

test("a clip reporting only one of the two frame rates warns about the absence", () => {
  const report = checkCompatibility([
    makeReadableClip("half.mov", { frameRate: undefined, averageFrameRate: "30/1" }),
  ]);

  assert.equal(report.warnings.length, 1);
  const [warning] = report.warnings;
  assert.ok(warning !== undefined);
  assert.equal(warning.declared, undefined);
  assert.equal(warning.computed, "30/1");
});

test("a clip reporting neither frame rate has nothing to warn about", () => {
  const report = checkCompatibility([
    makeReadableClip("mute.mov", { frameRate: undefined, averageFrameRate: undefined }),
  ]);

  assert.deepEqual(report.warnings, []);
});

test("two equally sized groups offer the one holding the earliest-ticked clip", () => {
  const clips = [
    makeReadableClip("first.mov", { frameRate: "24/1" }),
    makeReadableClip("second.mov"),
    makeReadableClip("third.mov", { frameRate: "24/1" }),
    makeReadableClip("fourth.mov"),
  ];

  const report = assertIncompatible(checkCompatibility(clips));

  assert.equal(report.kind, "subset");
  assert.deepEqual(names(report.largestGroup.clips), ["first.mov", "third.mov"]);
  assert.deepEqual(Object.keys(differencesByName(report)), ["second.mov", "fourth.mov"]);
});

test("a three-way tie offers the group holding the earliest-ticked clip", () => {
  const clips = [
    makeReadableClip("a1.mov", { videoCodec: "prores" }),
    makeReadableClip("b1.mov", { videoCodec: "hevc" }),
    makeReadableClip("c1.mov"),
    makeReadableClip("c2.mov"),
    makeReadableClip("b2.mov", { videoCodec: "hevc" }),
    makeReadableClip("a2.mov", { videoCodec: "prores" }),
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
    makeReadableClip("pair-1.mov", { sampleRate: 44100 }),
    makeReadableClip("trio-1.mov"),
    makeReadableClip("lonely.mov", { videoCodec: "prores" }),
    makeReadableClip("trio-2.mov"),
    makeReadableClip("pair-2.mov", { sampleRate: 44100 }),
    makeReadableClip("trio-3.mov"),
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
    makeReadableClip("a.mov"),
    makeReadableClip("b.mov", { videoCodec: "hevc" }),
    makeReadableClip("c.mov", { width: 1280, height: 720 }),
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
    makeReadableClip("steady.mov"),
    makeReadableClip("variable.mov", { frameRate: "30/1", averageFrameRate: "75/7" }),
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
    makeReadableClip("a.mov", { frameRate: "30/1", averageFrameRate: "60/2" }),
  ]);

  assert.deepEqual(report.warnings, []);
});

test("a near-miss NTSC average diverges from a whole declared rate", () => {
  const report = checkCompatibility([
    makeReadableClip("a.mov", { frameRate: "30/1", averageFrameRate: "30000/1001" }),
  ]);

  assert.equal(report.warnings.length, 1);
});

test("an unreported average rate does not warn against itself", () => {
  const report = checkCompatibility([
    makeReadableClip("a.mov", { frameRate: "0/0", averageFrameRate: "0/0" }),
  ]);

  assert.deepEqual(report.warnings, []);
});

test("warnings survive an incompatible verdict", () => {
  const clips = [
    makeReadableClip("a.mov", { averageFrameRate: "2997/100" }),
    makeReadableClip("b.mov", { videoCodec: "hevc" }),
  ];

  const report = assertIncompatible(checkCompatibility(clips));

  assert.deepEqual(
    report.warnings.map((warning) => warning.clip.filename),
    ["a.mov"],
  );
});

test("a clip differing on several properties names all of them, in compare order", () => {
  const clips = [
    makeReadableClip("a.mov"),
    makeReadableClip("b.mov", {
      width: 1280,
      height: 720,
      videoCodec: "hevc",
      channelLayout: "mono",
    }),
    makeReadableClip("c.mov"),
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
  const clip = makeReadableClip("a.mov", { rotation: 90 });

  assert.equal(formatProperty(clip, "dimensions"), "1920x1080");
  assert.equal(formatProperty(clip, "rotation"), "90°");
  assert.equal(formatProperty(clip, "frameRate"), "30/1");
  assert.equal(formatProperty(clip, "sampleRate"), "48000");
  assert.equal(formatProperty(silentClip("b.mov"), "audioCodec"), "none");
  assert.equal(formatProperty(silentClip("b.mov"), "sampleRate"), "none");
});
