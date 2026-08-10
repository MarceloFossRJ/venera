import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  createFfprobeRunner,
  parseProbeOutput,
  probeClip,
  PROBE_TIMEOUT_MS,
  timedOutMessage,
  VENERA_OUTPUT_TAG,
  VENERA_OUTPUT_TAG_VALUE,
  type ProbeRunner,
} from "../src/probe.ts";
import { tempOutputName } from "../src/merge.ts";
import { findMissingBinaries } from "../src/preflight.ts";
import { listMovFiles, scanClips } from "../src/scan.ts";
import type { ReadableClip } from "../src/types.ts";

const execFileAsync = promisify(execFile);

const fixturesDir = fileURLToPath(new URL("./fixtures/", import.meta.url));

/**
 * Fixtures are real `ffprobe -show_streams -show_format` JSON captured from
 * clips generated with ffmpeg's testsrc/sine sources. The only edits are the
 * removal of each stream's `disposition` block (bulky and irrelevant here) and
 * a stable `format.filename`. `missing-stream-duration.json` additionally has
 * the per-stream `duration` keys removed: the mov muxer always writes one, so
 * that is the only way to exercise the container-duration fallback.
 */
async function fixture(name: string): Promise<string> {
  return await readFile(path.join(fixturesDir, name), "utf8");
}

/** Parses a fixture and asserts the clip came back readable. */
async function parseFixture(
  name: string,
  clipPath = `/clips/${name.replace(/\.json$/, ".mov")}`,
): Promise<ReadableClip> {
  const clip = parseProbeOutput(clipPath, await fixture(name));
  assert.equal(clip.unreadable, false, `expected ${name} to parse as readable`);
  assert.ok(clip.unreadable === false);
  return clip;
}

test("a landscape clip parses to matching stream and display dimensions", async () => {
  const clip = await parseFixture("landscape.json");

  assert.equal(clip.path, "/clips/landscape.mov");
  assert.equal(clip.filename, "landscape.mov");
  assert.equal(clip.width, 1920);
  assert.equal(clip.height, 1080);
  assert.equal(clip.rotation, 0);
  assert.equal(clip.displayWidth, 1920);
  assert.equal(clip.displayHeight, 1080);
  assert.equal(clip.videoCodec, "h264");
  assert.equal(clip.pixelFormat, "yuv420p");
  assert.equal(clip.frameRate, "30/1");
  assert.equal(clip.averageFrameRate, "30/1");
  assert.equal(clip.audioCodec, "aac");
  assert.equal(clip.sampleRate, 48000);
  assert.equal(clip.channelLayout, "stereo");
  assert.equal(clip.duration, 0.5);
  assert.equal(clip.isVeneraOutput, false);
});

test("a quarter-turn clip swaps display dimensions but not stream dimensions", async () => {
  const clip = await parseFixture("rotated-90.json");

  assert.equal(clip.width, 1920);
  assert.equal(clip.height, 1080);
  assert.equal(clip.rotation, 90);
  assert.equal(clip.displayWidth, 1080);
  assert.equal(clip.displayHeight, 1920);
});

test("a negative display-matrix rotation normalizes to 0-359 degrees", async () => {
  const clip = await parseFixture("rotated-270.json");

  assert.equal(clip.rotation, 270);
  assert.equal(clip.width, 1920);
  assert.equal(clip.height, 1080);
  assert.equal(clip.displayWidth, 1080);
  assert.equal(clip.displayHeight, 1920);
});

test("a clip with no audio stream parses with absent audio fields", async () => {
  const clip = await parseFixture("no-audio.json");

  assert.equal(clip.width, 1280);
  assert.equal(clip.height, 720);
  assert.equal(clip.audioCodec, undefined);
  assert.equal(clip.sampleRate, undefined);
  assert.equal(clip.channelLayout, undefined);
  assert.ok(!("audioCodec" in clip));
});

test("video fields ffprobe did not report are absent, not filled with a sentinel", () => {
  const sparse = JSON.stringify({
    streams: [{ codec_type: "video", width: 1920, height: 1080 }],
    format: { duration: "1.000000" },
  });

  const clip = parseProbeOutput("/clips/sparse.mov", sparse);

  assert.equal(clip.unreadable, false);
  assert.ok(clip.unreadable === false);
  // Present-and-undefined would still hash equal to another clip's absence, so
  // the keys must be missing outright.
  assert.equal("videoCodec" in clip, false);
  assert.equal("pixelFormat" in clip, false);
  assert.equal("frameRate" in clip, false);
  assert.equal("averageFrameRate" in clip, false);
});

test("a missing stream duration falls back to the container duration", async () => {
  const clip = await parseFixture("missing-stream-duration.json");

  assert.equal(clip.duration, 0.5);
});

test("declared and computed frame rates that diverge are both retained", async () => {
  const clip = await parseFixture("variable-frame-rate.json");

  assert.equal(clip.frameRate, "10/1");
  assert.equal(clip.averageFrameRate, "75/7");
});

test("a fractional frame rate is kept exactly, not rounded", async () => {
  const clip = await parseFixture("ntsc-fractional-rate.json");

  assert.equal(clip.frameRate, "30000/1001");
  assert.equal(clip.averageFrameRate, "30000/1001");
  assert.equal(clip.sampleRate, 44100);
  assert.equal(clip.channelLayout, "mono");
  assert.equal(clip.duration, 0.467133);
});

test("a clip carrying the venera tag parses as venera output", async () => {
  const tagged = await parseFixture("venera-tagged.json");
  assert.equal(tagged.isVeneraOutput, true);

  const untagged = await parseFixture("landscape.json");
  assert.equal(untagged.isVeneraOutput, false);
});

test("the venera tag constants are the ones the fixture carries", async () => {
  const raw = JSON.parse(await fixture("venera-tagged.json")) as {
    format: { tags: Record<string, string> };
  };

  assert.equal(raw.format.tags[VENERA_OUTPUT_TAG], VENERA_OUTPUT_TAG_VALUE);
});

test("a probe failure yields an unreadable record instead of throwing", async () => {
  const failing: ProbeRunner = async () => ({
    status: 1,
    stdout: "{\n\n}\n",
    stderr: "broken.mov: Invalid data found when processing input\n",
  });

  const clip = await probeClip("/clips/broken.mov", failing);

  assert.equal(clip.unreadable, true);
  assert.ok(clip.unreadable === true);
  assert.equal(clip.filename, "broken.mov");
  assert.match(clip.reason, /Invalid data/);
});

test("probe output without a video stream is unreadable rather than half-filled", async () => {
  const audioOnly = JSON.stringify({
    streams: [{ codec_type: "audio", codec_name: "aac", sample_rate: "48000" }],
    format: { duration: "1.000000" },
  });

  const clip = parseProbeOutput("/clips/audio-only.mov", audioOnly);

  assert.equal(clip.unreadable, true);
});

test("unparseable probe output is unreadable rather than throwing", () => {
  const clip = parseProbeOutput("/clips/garbage.mov", "not json at all");

  assert.equal(clip.unreadable, true);
});

/** Creates a throwaway folder with the given (empty) files and subfolders. */
async function makeFolder(entries: {
  files?: readonly string[];
  dirs?: Readonly<Record<string, readonly string[]>>;
}): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), "venera-scan-"));
  for (const file of entries.files ?? []) {
    await writeFile(path.join(folder, file), "");
  }
  for (const [dir, files] of Object.entries(entries.dirs ?? {})) {
    await mkdir(path.join(folder, dir), { recursive: true });
    for (const file of files) {
      await writeFile(path.join(folder, dir, file), "");
    }
  }
  return folder;
}

test("the scan lists only top-level .mov files, case-insensitively", async () => {
  const folder = await makeFolder({
    files: ["b.mov", "a.MOV", "notes.txt", "clip.mp4", "c.MoV"],
    dirs: { nested: ["deep.mov"], "bundle.mov": ["inside.mov"] },
  });

  try {
    const found = await listMovFiles(folder);

    assert.deepEqual(
      found.map((file) => path.basename(file)),
      ["a.MOV", "b.mov", "c.MoV"],
    );
    assert.ok(found.every((file) => path.isAbsolute(file)));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("a merge temp file stranded by a hard kill is not offered as source footage", async () => {
  const stranded = tempOutputName();
  const folder = await makeFolder({ files: ["a.mov", stranded] });

  try {
    assert.deepEqual(
      (await listMovFiles(folder)).map((file) => path.basename(file)),
      ["a.mov"],
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("a directory with no .mov files returns an empty list", async () => {
  const folder = await makeFolder({ files: ["notes.txt"], dirs: { sub: ["x.mov"] } });

  try {
    assert.deepEqual(await listMovFiles(folder), []);
    assert.deepEqual(await scanClips(folder, async () => {
      throw new Error("should not probe anything");
    }), []);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("the scan does not abort when one file fails to probe", async () => {
  const folder = await makeFolder({ files: ["good.mov", "bad.mov", "also-good.mov"] });

  const runner: ProbeRunner = async (filePath) =>
    path.basename(filePath) === "bad.mov"
      ? { status: 1, stdout: "", stderr: "moov atom not found\n" }
      : { status: 0, stdout: await fixture("landscape.json"), stderr: "" };

  try {
    const clips = await scanClips(folder, (filePath) => probeClip(filePath, runner));

    assert.deepEqual(
      clips.map((clip) => clip.filename),
      ["also-good.mov", "bad.mov", "good.mov"],
    );
    assert.deepEqual(
      clips.map((clip) => clip.unreadable),
      [false, true, false],
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("the real probe has a deadline, so a stalled read cannot wedge the scan", () => {
  // The value itself is the guard: without one, `execFile` waits forever.
  assert.ok(Number.isFinite(PROBE_TIMEOUT_MS) && PROBE_TIMEOUT_MS > 0);
  assert.match(timedOutMessage(PROBE_TIMEOUT_MS), /30s/);
});

test("integration: a read that never returns becomes an unreadable clip, not a hang", async (t) => {
  if (findMissingBinaries().length > 0) {
    t.skip("ffmpeg and ffprobe are not both on PATH");
    return;
  }

  const folder = await mkdtemp(path.join(tmpdir(), "venera-probe-"));
  // A fifo with no writer blocks the reader indefinitely — the same shape as a
  // sleeping external drive or a pulled SD card, without needing either.
  const stalled = path.join(folder, "stalled.mov");

  try {
    await execFileAsync("mkfifo", [stalled]);

    const started = Date.now();
    const clip = await probeClip(stalled, createFfprobeRunner(250));
    const elapsed = Date.now() - started;

    assert.equal(clip.unreadable, true);
    assert.ok(clip.unreadable === true);
    assert.equal(clip.reason, timedOutMessage(250));
    assert.ok(elapsed < 10_000, `the probe took ${elapsed}ms, so nothing cut it short`);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("integration: probing a generated clip matches how it was generated", async (t) => {
  if (findMissingBinaries().length > 0) {
    t.skip("ffmpeg and ffprobe are not both on PATH");
    return;
  }

  const folder = await mkdtemp(path.join(tmpdir(), "venera-probe-"));
  const clipPath = path.join(folder, "generated.mov");

  try {
    await execFileAsync("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=25:duration=0.4",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=0.4",
      "-map", "0:v", "-map", "1:a",
      "-c:v", "libx264", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-ar", "48000", "-ac", "2", "-shortest",
      "-movflags", "use_metadata_tags",
      "-metadata", `${VENERA_OUTPUT_TAG}=${VENERA_OUTPUT_TAG_VALUE}`,
      clipPath,
    ]);

    const clips = await scanClips(folder);
    assert.equal(clips.length, 1);

    const [clip] = clips;
    assert.ok(clip !== undefined && clip.unreadable === false);
    assert.equal(clip.filename, "generated.mov");
    assert.equal(clip.path, clipPath);
    assert.equal(clip.width, 1280);
    assert.equal(clip.height, 720);
    assert.equal(clip.rotation, 0);
    assert.equal(clip.displayWidth, 1280);
    assert.equal(clip.displayHeight, 720);
    assert.equal(clip.videoCodec, "h264");
    assert.equal(clip.pixelFormat, "yuv420p");
    assert.equal(clip.frameRate, "25/1");
    assert.equal(clip.audioCodec, "aac");
    assert.equal(clip.sampleRate, 48000);
    assert.equal(clip.channelLayout, "stereo");
    assert.ok(clip.duration !== undefined && Math.abs(clip.duration - 0.4) < 0.05);
    assert.equal(clip.isVeneraOutput, true);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
