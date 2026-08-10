/**
 * Decides whether a set of clips can be concatenated with a stream copy, and
 * when it cannot, which subset to offer instead. Everything here is pure: the
 * caller does the reporting and the prompting.
 */

import type { ReadableClip } from "./types.ts";

/**
 * Every property that must match for a stream copy, in the order a report
 * names them. `dimensions` is the *coded* size and `rotation` the display
 * matrix: concatenation applies the first clip's matrix to the whole output,
 * so two clips at one coded size in different orientations must not merge.
 * `displayWidth`/`displayHeight` are deliberately absent — a half turn leaves
 * them unchanged, and a quarter turn makes differently coded clips look alike.
 */
export const COMPARED_PROPERTIES = [
  "dimensions",
  "rotation",
  "videoCodec",
  "pixelFormat",
  "frameRate",
  "audioCodec",
  "sampleRate",
  "channelLayout",
] as const;

export type ComparedProperty = (typeof COMPARED_PROPERTIES)[number];

/** The words a report is rendered with, so every caller says the same ones. */
export const PROPERTY_LABELS: Readonly<Record<ComparedProperty, string>> = {
  dimensions: "dimensions",
  rotation: "orientation",
  videoCodec: "video codec",
  pixelFormat: "pixel format",
  frameRate: "frame rate",
  audioCodec: "audio codec",
  sampleRate: "sample rate",
  channelLayout: "channel layout",
};

/** Shown where a clip has no value for a property, i.e. it carries no audio. */
export const ABSENT_VALUE_LABEL = "none";

/**
 * Clips that share one compatibility key, in their original tick order. A
 * group only exists because a clip landed in it, so it is never empty.
 */
export interface ClipGroup {
  readonly clips: readonly [ReadableClip, ...ReadableClip[]];
}

/** One clip that falls outside the largest group, and why. */
export interface ClipDifference {
  readonly clip: ReadableClip;
  /** Non-empty, in `COMPARED_PROPERTIES` order. */
  readonly properties: readonly ComparedProperty[];
}

/**
 * A clip whose declared rate is not the rate it actually averages — a
 * variable-rate source, which concatenates unevenly. Advisory, never a
 * reason to call a selection incompatible.
 */
export interface FrameRateWarning {
  readonly clip: ReadableClip;
  /** Absent when ffprobe reported no rate; a warning needs only one of the two. */
  readonly declared: string | undefined;
  readonly computed: string | undefined;
}

/** Every clip shares one key: the whole selection can be stream-copied. */
export interface CompatibleReport {
  readonly kind: "compatible";
  /** The input, in tick order. */
  readonly clips: readonly ReadableClip[];
  readonly warnings: readonly FrameRateWarning[];
}

/**
 * The clips fall into more than one group. `kind` says whether the largest one
 * is worth offering (`"subset"`, two or more clips) or whether no two clips
 * match at all (`"no-subset"`, every group holds a single clip).
 */
export interface IncompatibleReport {
  readonly kind: "subset" | "no-subset";
  /** Every group, ordered by its earliest-ticked member. */
  readonly groups: readonly ClipGroup[];
  /**
   * The biggest group, ties broken towards the one holding the earliest-ticked
   * clip. It is the group to offer when `kind` is `"subset"`, and in both cases
   * the baseline `differences` are measured against.
   */
  readonly largestGroup: ClipGroup;
  /** Every clip outside `largestGroup`, in tick order. */
  readonly differences: readonly ClipDifference[];
  readonly warnings: readonly FrameRateWarning[];
}

export type CompatibilityReport = CompatibleReport | IncompatibleReport;

/**
 * Groups `clips` — given in tick order, earliest first — by their stream-copy
 * compatibility key. Frame-rate divergence rides along as a warning either way.
 */
export function checkCompatibility(
  clips: readonly ReadableClip[],
): CompatibilityReport {
  const warnings = clips.filter(hasDivergentFrameRate).map((clip) => ({
    clip,
    declared: clip.frameRate,
    computed: clip.averageFrameRate,
  }));

  const byKey = new Map<string, [ReadableClip, ...ReadableClip[]]>();
  for (const clip of clips) {
    const key = compatibilityKey(clip);
    const members = byKey.get(key);
    if (members === undefined) byKey.set(key, [clip]);
    else members.push(clip);
  }

  if (byKey.size <= 1) return { kind: "compatible", clips, warnings };

  // Map insertion order is the tick order of each group's first member, so a
  // strict `>` keeps the earliest-ticked group when two sizes tie.
  const groups: ClipGroup[] = [...byKey.values()].map((members) => ({ clips: members }));
  const largestGroup = groups.reduce((largest, group) =>
    group.clips.length > largest.clips.length ? group : largest,
  );

  const [baseline] = largestGroup.clips;
  const offered = new Set<ReadableClip>(largestGroup.clips);
  const differences: ClipDifference[] = clips
    .filter((clip) => !offered.has(clip))
    .map((clip) => ({ clip, properties: differingProperties(baseline, clip) }));

  return {
    kind: largestGroup.clips.length > 1 ? "subset" : "no-subset",
    groups,
    largestGroup,
    differences,
    warnings,
  };
}

/** One property of one clip, rendered for a person to read. */
export function formatProperty(clip: ReadableClip, property: ComparedProperty): string {
  const value = readProperty(clip, property);
  if (value === undefined) return ABSENT_VALUE_LABEL;
  return property === "rotation" ? `${value}°` : String(value);
}

/**
 * The compared properties on which `clip` differs from `baseline`, in
 * `COMPARED_PROPERTIES` order. An absent value is a value: a clip with no
 * audio differs from one with audio rather than matching anything.
 */
function differingProperties(
  baseline: ReadableClip,
  clip: ReadableClip,
): ComparedProperty[] {
  return COMPARED_PROPERTIES.filter(
    (property) => readProperty(baseline, property) !== readProperty(clip, property),
  );
}

/**
 * A string that two clips share exactly when every compared property matches.
 * JSON keeps an absent value (`null`) distinct from any value a clip can hold.
 */
function compatibilityKey(clip: ReadableClip): string {
  return JSON.stringify(
    COMPARED_PROPERTIES.map((property) => readProperty(clip, property) ?? null),
  );
}

function readProperty(
  clip: ReadableClip,
  property: ComparedProperty,
): string | number | undefined {
  switch (property) {
    case "dimensions":
      return `${clip.width}x${clip.height}`;
    case "rotation":
      return clip.rotation;
    case "videoCodec":
      return clip.videoCodec;
    case "pixelFormat":
      return clip.pixelFormat;
    case "frameRate":
      return clip.frameRate;
    case "audioCodec":
      return clip.audioCodec;
    case "sampleRate":
      return clip.sampleRate;
    case "channelLayout":
      return clip.channelLayout;
  }
}

/**
 * True when the declared rate is not the rate the clip actually averages.
 * Rates are exact fractions, so they are compared by cross-multiplying rather
 * than by string: `60/2` is `30/1`. Rates ffprobe could not compute (a zero
 * denominator, `"0/0"`) or did not report at all fall back to comparing what
 * was reported, so an absent rate diverges from a present one and two absent
 * rates say nothing worth warning about.
 */
function hasDivergentFrameRate(clip: ReadableClip): boolean {
  if (clip.frameRate === undefined || clip.averageFrameRate === undefined) {
    return clip.frameRate !== clip.averageFrameRate;
  }

  const declared = parseFraction(clip.frameRate);
  const computed = parseFraction(clip.averageFrameRate);
  if (declared === undefined || computed === undefined) {
    return clip.frameRate !== clip.averageFrameRate;
  }
  return declared.numerator * computed.denominator !==
    computed.numerator * declared.denominator;
}

interface Fraction {
  readonly numerator: number;
  readonly denominator: number;
}

/** `"30000/1001"` as its two parts, or undefined when it is not usable. */
function parseFraction(rate: string): Fraction | undefined {
  const match = /^(\d+)\/(\d+)$/.exec(rate);
  if (match === null) return undefined;
  const numerator = Number(match[1]);
  const denominator = Number(match[2]);
  if (denominator === 0 || !Number.isSafeInteger(numerator)) return undefined;
  return { numerator, denominator };
}
