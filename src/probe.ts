import { execFile } from "node:child_process";
import path from "node:path";

import { ROTATIONS, type ClipInfo, type Rotation } from "./types.ts";
import { describeError } from "./errors.ts";

import type { ExecFileException } from "node:child_process";

/**
 * Container metadata tag that marks a file as venera's own output. The read
 * side lives here and the write side (`-movflags use_metadata_tags`) imports
 * these constants, so the two cannot drift.
 */
export const VENERA_OUTPUT_TAG = "venera_output";
export const VENERA_OUTPUT_TAG_VALUE = "1";

/** What one `ffprobe` invocation produced. A non-zero status is not an error. */
export interface ProbeResult {
  status: number;
  stdout: string;
  stderr: string;
}

export type ProbeRunner = (filePath: string) => Promise<ProbeResult>;

const MAX_PROBE_OUTPUT = 16 * 1024 * 1024;

/**
 * How long one metadata read may take before ffprobe is killed. Thirty seconds
 * is generous for reading a header, and the case it exists for is not a slow
 * read but one that never returns: a sleeping external drive, a pulled SD card,
 * a stalled network mount. The whole scan runs before the picker draws, so
 * without a deadline `venera merge` hangs with nothing on screen.
 */
export const PROBE_TIMEOUT_MS = 30_000;

/** What a clip that ran out of time is reported as. */
export function timedOutMessage(timeoutMs: number): string {
  return `ffprobe did not answer within ${Math.round(timeoutMs / 1000)}s — the file may be on a disconnected or stalled drive`;
}

/** The exact argument list every probe uses; fixtures are captured with it. */
export function ffprobeArgs(filePath: string): string[] {
  return [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_streams",
    "-show_format",
    filePath,
  ];
}

/**
 * Runs the system `ffprobe`, resolving even when it fails. `timeoutMs` is a
 * seam for the tests, which cannot wait out the real deadline.
 */
export function createFfprobeRunner(timeoutMs: number = PROBE_TIMEOUT_MS): ProbeRunner {
  return (filePath) =>
    new Promise((resolve) => {
      execFile(
        "ffprobe",
        ffprobeArgs(filePath),
        {
          encoding: "utf8",
          maxBuffer: MAX_PROBE_OUTPUT,
          timeout: timeoutMs,
          // A read blocked in the kernel on unreachable storage never gets far
          // enough to notice a SIGTERM; only SIGKILL is certain to end it.
          killSignal: "SIGKILL",
        },
        (error: ExecFileException | null, stdout, stderr) => {
          if (error === null) {
            resolve({ status: 0, stdout, stderr });
            return;
          }

          // `killed` is how node reports the deadline it enforced itself, and
          // ffprobe said nothing on the way out, so the reason must come from
          // here rather than from an empty stderr.
          if (error.killed === true) {
            resolve({ status: 1, stdout, stderr: timedOutMessage(timeoutMs) });
            return;
          }

          const status = typeof error.code === "number" ? error.code : 1;
          resolve({
            status: status === 0 ? 1 : status,
            stdout,
            stderr: stderr === "" ? error.message : stderr,
          });
        },
      );
    });
}

/** Runs the system `ffprobe`, resolving even when it fails. */
export const runFfprobe: ProbeRunner = createFfprobeRunner();

/** Reads one clip. A failed probe becomes an unreadable record, never a throw. */
export async function probeClip(
  filePath: string,
  run: ProbeRunner = runFfprobe,
): Promise<ClipInfo> {
  let result: ProbeResult;
  try {
    result = await run(filePath);
  } catch (error) {
    return unreadable(filePath, describeError(error));
  }

  if (result.status !== 0) {
    return unreadable(
      filePath,
      lastLine(result.stderr) ?? `ffprobe exited with status ${result.status}`,
    );
  }

  return parseProbeOutput(filePath, result.stdout);
}

/** Turns one successful `ffprobe` JSON payload into a clip record. */
export function parseProbeOutput(filePath: string, stdout: string): ClipInfo {
  let payload: FfprobeOutput;
  try {
    payload = JSON.parse(stdout) as FfprobeOutput;
  } catch (error) {
    return unreadable(filePath, `ffprobe output did not parse: ${describeError(error)}`);
  }

  const streams = payload.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === "video");
  if (video === undefined) {
    return unreadable(filePath, "the file has no video stream");
  }
  if (typeof video.width !== "number" || typeof video.height !== "number") {
    return unreadable(filePath, "the video stream reported no dimensions");
  }

  const audio = streams.find((stream) => stream.codec_type === "audio");
  const rotation = normalizeRotation(displayMatrixRotation(video));
  const quarterTurn = rotation === 90 || rotation === 270;

  const videoCodec = video.codec_name;
  const pixelFormat = video.pix_fmt;
  const frameRate = video.r_frame_rate;
  const averageFrameRate = video.avg_frame_rate;

  const audioCodec = audio?.codec_name;
  const sampleRate = toNumber(audio?.sample_rate);
  const channelLayout = audio?.channel_layout;
  const duration = toNumber(video.duration) ?? toNumber(payload.format?.duration);

  return {
    unreadable: false,
    path: filePath,
    filename: path.basename(filePath),
    width: video.width,
    height: video.height,
    rotation,
    displayWidth: quarterTurn ? video.height : video.width,
    displayHeight: quarterTurn ? video.width : video.height,
    // Spread when present, exactly like the audio fields: a field ffprobe did
    // not report stays missing rather than collapsing onto a sentinel that two
    // unrelated clips would share.
    ...(videoCodec === undefined ? {} : { videoCodec }),
    ...(pixelFormat === undefined ? {} : { pixelFormat }),
    ...(frameRate === undefined ? {} : { frameRate }),
    ...(averageFrameRate === undefined ? {} : { averageFrameRate }),
    ...(audioCodec === undefined ? {} : { audioCodec }),
    ...(sampleRate === undefined ? {} : { sampleRate }),
    ...(channelLayout === undefined ? {} : { channelLayout }),
    ...(duration === undefined ? {} : { duration }),
    isVeneraOutput: hasVeneraTag(payload.format?.tags),
  };
}

function unreadable(filePath: string, reason: string): ClipInfo {
  return {
    unreadable: true,
    path: filePath,
    filename: path.basename(filePath),
    reason,
  };
}

/** The display-matrix angle in degrees, or undefined when there is no matrix. */
function displayMatrixRotation(stream: FfprobeStream): number | undefined {
  const matrix = stream.side_data_list?.find(
    (side) => side.side_data_type === "Display Matrix",
  );
  return typeof matrix?.rotation === "number" ? matrix.rotation : undefined;
}

/** Folds any angle onto the nearest quarter turn in [0, 360). */
function normalizeRotation(degrees: number | undefined): Rotation {
  if (degrees === undefined || !Number.isFinite(degrees)) return 0;
  const quarters = (((Math.round(degrees / 90) % 4) + 4) % 4) as 0 | 1 | 2 | 3;
  return ROTATIONS[quarters];
}

function hasVeneraTag(tags: Record<string, string> | undefined): boolean {
  if (tags === undefined) return false;
  return Object.keys(tags).some(
    (key) => key.toLowerCase() === VENERA_OUTPUT_TAG.toLowerCase(),
  );
}

function toNumber(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function lastLine(text: string): string | undefined {
  const lines = text.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  return lines.at(-1);
}

/** The subset of `ffprobe -show_streams -show_format` output venera reads. */
interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: {
    duration?: string;
    tags?: Record<string, string>;
  };
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  duration?: string;
  sample_rate?: string;
  channel_layout?: string;
  side_data_list?: { side_data_type?: string; rotation?: number }[];
}
