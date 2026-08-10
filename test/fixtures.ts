/**
 * The clip fixtures every test builds its input from.
 *
 * There is one builder per branch of `ClipInfo`, so a field added to
 * `ReadableClip` is given a plausible default here once, rather than in each
 * test file that happens to need a clip. A test states only the fields it is
 * about; everything else — including the display dimensions, which follow the
 * coded ones through `rotation` — is derived.
 */

import path from "node:path";

import type { ClipInfo, ReadableClip, UnreadableClip } from "../src/types.ts";

/** Where a clip named by its basename alone is taken to live. */
export const CLIP_FOLDER = "/clips";

/**
 * Every field of `ReadableClip`, overridable one at a time. `undefined` is a
 * meaningful override: it removes the field, which is how a clip with no audio
 * stream, or with no readable duration, is built.
 */
export type ClipOverrides = {
  readonly [K in keyof ReadableClip]?: ReadableClip[K] | undefined;
};

/**
 * A plausible readable clip. `nameOrPath` is either a bare filename, which
 * lands in `CLIP_FOLDER`, or a path, which is used as given; either way the
 * `filename` is its basename.
 *
 * Display dimensions follow the coded ones through `rotation` — a quarter turn
 * swaps them, a half turn does not — and the computed frame rate follows the
 * declared one, unless a test overrides them. Overriding `frameRate` with
 * `undefined` removes both rates, the way a probe that reported neither does.
 */
export function makeReadableClip(
  nameOrPath: string,
  overrides: ClipOverrides = {},
): ReadableClip {
  const width = overrides.width ?? 1920;
  const height = overrides.height ?? 1080;
  const rotation = overrides.rotation ?? 0;
  const quarterTurn = rotation === 90 || rotation === 270;
  // Read through `in` rather than `??`, so an explicit `undefined` removes the
  // rate instead of falling back to the default and reintroducing a sentinel.
  const frameRate = "frameRate" in overrides ? overrides.frameRate : "30/1";

  const merged: Record<string, unknown> = {
    unreadable: false,
    path: clipPath(nameOrPath),
    filename: path.basename(nameOrPath),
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

  // `exactOptionalPropertyTypes` means an absent optional field must be
  // missing, not present-and-undefined: that is the distinction the
  // compatibility grouping — and so every report built on it — relies on.
  for (const [key, value] of Object.entries(merged)) {
    if (value === undefined) delete merged[key];
  }

  return merged as unknown as ReadableClip;
}

/** A file ffprobe could not read, the way `probeClip` reports one. */
export function makeUnreadableClip(nameOrPath: string, reason: string): UnreadableClip {
  return {
    unreadable: true,
    path: clipPath(nameOrPath),
    filename: path.basename(nameOrPath),
    reason,
  };
}

/**
 * A non-empty run of readable clips, which is the shape every stage past the
 * picker takes.
 */
export function clips(
  ...namesOrPaths: [string, ...string[]]
): readonly [ReadableClip, ...ReadableClip[]] {
  const [first, ...rest] = namesOrPaths;
  return [makeReadableClip(first), ...rest.map((each) => makeReadableClip(each))];
}

/** The filenames of `list`, for asserting on order without the whole record. */
export function names(list: readonly ClipInfo[]): string[] {
  return list.map((clip) => clip.filename);
}

function clipPath(nameOrPath: string): string {
  return path.dirname(nameOrPath) === "." ? path.join(CLIP_FOLDER, nameOrPath) : nameOrPath;
}
