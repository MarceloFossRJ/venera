/**
 * The merge itself: the ordered clips stream-copied into the confirmed output.
 *
 * Three rules shape this module.
 *
 * Nothing is re-encoded. The clips were already checked to share every property
 * a stream copy needs, so ffmpeg's concat demuxer joins them with `-c copy` and
 * the output inherits the sources' resolution and encoding (R10).
 *
 * Nothing partial survives. The merge writes to a temporary file in the
 * destination folder — same filesystem, so the rename into place is atomic —
 * and that rename happens only after ffmpeg exits zero. A non-zero exit, a
 * thrown error, or an interrupt removes the temporary file and hands the
 * reserved name back with `releaseOutputPath` (R15). Sources are only ever
 * opened for reading (R16).
 *
 * Nothing runs silently. ffmpeg's `-progress` stream is parsed into a fraction
 * of the selection's total duration while the merge runs (R14).
 *
 * Three empirical facts about ffmpeg are load-bearing here, and each is a
 * silent failure when it is missing:
 *
 *   - `-safe 0`. The concat list lives outside the source folder, so its
 *     entries are absolute paths, and the demuxer refuses those without it.
 *   - `-movflags use_metadata_tags`. The mov muxer discards non-standard
 *     metadata keys without it, so the venera tag would never be written and
 *     `probeClip` would never read one back.
 *   - `out_time_ms` holds *microseconds*, identical to `out_time_us`. Reading
 *     it as milliseconds puts the progress bar out by a factor of a thousand,
 *     so only `out_time_us` is read here.
 *
 * ffmpeg and the filesystem are both injected, so every path above — including
 * the interrupt — is testable without spawning anything.
 */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { nodeNamingFs, releaseOutputPath, type NamingFs } from "./naming.ts";
import { VENERA_OUTPUT_TAG, VENERA_OUTPUT_TAG_VALUE } from "./probe.ts";
import { describeError } from "./errors.ts";
import { formatClock } from "./format.ts";

import type { ReadableClip } from "./types.ts";

/**
 * The half-written output is dot-prefixed and is not a `.mov`, so a hard kill
 * that strands it leaves something the next run's scan will not offer as
 * source footage.
 */
export const TEMP_OUTPUT_PREFIX = ".venera-merge-";
export const TEMP_OUTPUT_SUFFIX = ".part";

const CONCAT_DIR_PREFIX = "venera-concat-";
const CONCAT_LIST_FILENAME = "concat.txt";

/** The words an interrupted merge is reported with. */
export const INTERRUPTED_MESSAGE = "Merge stopped — nothing was written.";

/**
 * The signals that end a merge early. `SIGHUP` is here because closing the
 * terminal or dropping an SSH session is the one interrupt the user never sees
 * the result of: without it the run dies holding a dot-prefixed, possibly
 * multi-gigabyte `.part` file Finder does not show, and an orphaned placeholder.
 */
const INTERRUPT_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

export type InterruptSignal = (typeof INTERRUPT_SIGNALS)[number];

/** How much of ffmpeg's stderr is kept for the error message. */
const MAX_STDERR_TAIL = 8 * 1024;

/**
 * How long a stopped ffmpeg is given to close its files before it is killed
 * outright. Registering a SIGINT listener suppresses node's own termination, so
 * without this escalation an ffmpeg wedged on an unplugged SD card — venera's
 * normal input medium — takes ctrl-c away from the user entirely and the run
 * hangs. Nothing is lost by killing: the temp file is removed on the interrupt
 * path either way.
 */
const KILL_GRACE_MS = 5_000;

/** Anything the merge could not finish. `interrupted` distinguishes ctrl-c. */
export class MergeError extends Error {
  readonly interrupted: boolean;

  constructor(message: string, options?: { interrupted?: boolean; cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "MergeError";
    this.interrupted = options?.interrupted ?? false;
  }
}

/** What one ffmpeg run ended as. A non-zero status is not an exception. */
export interface FfmpegExit {
  /** `null` when the process was signalled, or never started. */
  readonly status: number | null;
  readonly signal: string | null;
  /** The tail of stderr — the only place the failure reason appears. */
  readonly stderr: string;
}

/** Where a running ffmpeg's progress stream is delivered. */
export interface FfmpegHandlers {
  readonly onStdout: (chunk: string) => void;
}

/** A running ffmpeg: how it ends, and how to ask it to stop. */
export interface FfmpegRun {
  readonly completed: Promise<FfmpegExit>;
  readonly stop: () => void;
}

export type FfmpegSpawner = (
  args: readonly string[],
  handlers: FfmpegHandlers,
) => FfmpegRun;

/**
 * The filesystem the merge needs. Narrow on purpose: a scratch directory for
 * the concat list, a write, the atomic rename, and a removal. Nothing here can
 * touch a source clip.
 */
export interface MergeFs {
  readonly makeTempDir: (prefix: string) => Promise<string>;
  readonly writeFile: (target: string, contents: string) => Promise<void>;
  readonly rename: (from: string, to: string) => Promise<void>;
  /** Removes a file or a directory, and is content when it is already gone. */
  readonly remove: (target: string) => Promise<void>;
}

/** Where interrupts come from. Injected so a test can raise one. */
export interface SignalSource {
  readonly on: (signal: InterruptSignal, handler: () => void) => void;
  readonly off: (signal: InterruptSignal, handler: () => void) => void;
}

/** How far along the merge is. */
export interface MergeProgress {
  /** Seconds of output written so far. */
  readonly seconds: number;
  /** Seconds the finished file should hold, when every clip reported one. */
  readonly totalSeconds: number | undefined;
  /** `seconds / totalSeconds`, clamped to [0, 1], or undefined when unknown. */
  readonly fraction: number | undefined;
  /** True on the final update, when ffmpeg reports `progress=end`. */
  readonly done: boolean;
}

/** Everything the merge reaches outside itself. */
export interface MergeDeps {
  readonly spawn: FfmpegSpawner;
  readonly fs: MergeFs;
  /** Used only to hand a reserved name back. */
  readonly naming: NamingFs;
  readonly signals: SignalSource;
  readonly onProgress: (progress: MergeProgress) => void;
  readonly newTempName: () => string;
}

/** What to merge, and the name already held for the result. */
export interface MergeRequest {
  /** In merge order, never empty. */
  readonly clips: readonly [ReadableClip, ...ReadableClip[]];
  /** Absolute, inside the source folder. */
  readonly outputPath: string;
  /**
   * True when a zero-byte placeholder holds `outputPath`. The finished file is
   * renamed over it; a merge that does not finish gives the name back.
   */
  readonly reserved: boolean;
}

export interface MergeOutcome {
  readonly outputPath: string;
  readonly clips: number;
}

/**
 * Stream-copies `request.clips` into `request.outputPath`.
 *
 * Resolves only when the finished file is in place under the confirmed name.
 * Every other ending — a non-zero ffmpeg exit, a filesystem error, an
 * interrupt — throws a `MergeError` after removing the temporary output and
 * releasing the reservation, so the folder is left exactly as it was found.
 */
export async function mergeClips(
  request: MergeRequest,
  deps: MergeDeps = nodeMergeDeps,
): Promise<MergeOutcome> {
  const folder = path.dirname(request.outputPath);
  const tempOutput = path.join(folder, deps.newTempName());
  let listDir: string | undefined;

  try {
    listDir = await deps.fs.makeTempDir(CONCAT_DIR_PREFIX);
    const listPath = path.join(listDir, CONCAT_LIST_FILENAME);
    await deps.fs.writeFile(
      listPath,
      renderConcatList(request.clips.map((clip) => clip.path)),
    );

    const run = await runFfmpeg(
      ffmpegArgs(listPath, tempOutput),
      totalDuration(request.clips),
      deps,
    );

    if (run.interrupted) {
      throw new MergeError(INTERRUPTED_MESSAGE, { interrupted: true });
    }
    if (run.exit.status !== 0) {
      throw new MergeError(failureMessage(request.outputPath, run.exit));
    }

    // The one moment the output exists: an atomic rename within one filesystem,
    // over the placeholder that has held the name since the confirmation.
    await deps.fs.rename(tempOutput, request.outputPath);

    return { outputPath: request.outputPath, clips: request.clips.length };
  } catch (error) {
    await abandon(request, tempOutput, deps);
    throw asMergeError(error);
  } finally {
    if (listDir !== undefined) await ignoreFailure(deps.fs.remove(listDir));
  }
}

/**
 * Removes the half-written output and gives the reserved name back. Neither
 * failure may mask the error that brought us here, so both are swallowed.
 */
async function abandon(
  request: MergeRequest,
  tempOutput: string,
  deps: MergeDeps,
): Promise<void> {
  await ignoreFailure(deps.fs.remove(tempOutput));
  if (request.reserved) {
    await ignoreFailure(releaseOutputPath(request.outputPath, deps.naming));
  }
}

async function ignoreFailure(work: Promise<unknown>): Promise<void> {
  try {
    await work;
  } catch {
    // Cleanup is best effort; the original failure is the one worth reporting.
  }
}

function asMergeError(error: unknown): MergeError {
  if (error instanceof MergeError) return error;
  const message = describeError(error);
  return new MergeError(`The merge could not finish: ${message}`, { cause: error });
}

/** `ffmpeg could not merge into holiday.mov (exit 1).` plus what it said. */
function failureMessage(outputPath: string, exit: FfmpegExit): string {
  const ending =
    exit.signal !== null
      ? `signal ${exit.signal}`
      : `exit ${exit.status === null ? "unknown" : String(exit.status)}`;
  const reported = exit.stderr.trim();

  return (
    `ffmpeg could not merge into ${path.basename(outputPath)} (${ending}).` +
    (reported === "" ? "" : `\n${reported}`)
  );
}

/**
 * Runs ffmpeg to completion, reporting progress and listening for an
 * interrupt. The handlers are removed however the run ends — a merge that
 * leaves a SIGINT handler behind would swallow the next ctrl-c.
 */
async function runFfmpeg(
  args: readonly string[],
  totalSeconds: number | undefined,
  deps: MergeDeps,
): Promise<{ readonly exit: FfmpegExit; readonly interrupted: boolean }> {
  const reader = createProgressReader(totalSeconds, deps.onProgress);
  const run = deps.spawn(args, { onStdout: reader.push });

  let interrupted = false;
  const onInterrupt = () => {
    interrupted = true;
    run.stop();
  };

  for (const signal of INTERRUPT_SIGNALS) deps.signals.on(signal, onInterrupt);
  try {
    const exit = await run.completed;
    reader.flush();
    reader.finish();
    return { exit, interrupted };
  } finally {
    for (const signal of INTERRUPT_SIGNALS) deps.signals.off(signal, onInterrupt);
  }
}

/**
 * The exact argument list every merge uses.
 *
 * `-safe 0` is what lets the demuxer accept the absolute paths in the list;
 * `-movflags use_metadata_tags` is what lets the venera tag survive the mov
 * muxer; `-progress pipe:1` is the parseable progress stream. All three are
 * mechanism, not decoration.
 */
export function ffmpegArgs(listPath: string, outputPath: string): string[] {
  return [
    "-hide_banner",
    // Never wait on a keypress: the terminal belongs to the progress display.
    "-nostdin",
    "-loglevel",
    "error",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    listPath,
    "-c",
    "copy",
    "-movflags",
    "use_metadata_tags",
    "-metadata",
    `${VENERA_OUTPUT_TAG}=${VENERA_OUTPUT_TAG_VALUE}`,
    "-progress",
    "pipe:1",
    // The output is written under a `.part` name, and ffmpeg picks its muxer
    // from the extension: without this it refuses the file outright with
    // "Unable to choose an output format".
    "-f",
    "mov",
    // The temp name is freshly generated, but ffmpeg must never stop to ask.
    "-y",
    outputPath,
  ];
}

/** A name for the half-written output, unique within its folder. */
export function tempOutputName(): string {
  return `${TEMP_OUTPUT_PREFIX}${randomBytes(8).toString("hex")}${TEMP_OUTPUT_SUFFIX}`;
}

/**
 * One `file '...'` line. The concat format takes everything between single
 * quotes literally, so the only character needing work is the quote itself,
 * which is closed, escaped and reopened. A newline cannot be represented at
 * all — the demuxer reads the list a line at a time — so it is refused rather
 * than silently turned into two entries.
 */
export function concatListEntry(filePath: string): string {
  if (filePath.includes("\n") || filePath.includes("\r")) {
    throw new MergeError(
      `${path.basename(filePath)} has a line break in its name, which ffmpeg's concat list cannot express. Rename it and try again.`,
    );
  }
  return `file '${filePath.replaceAll("'", "'\\''")}'`;
}

/** The whole concat list, in merge order. */
export function renderConcatList(paths: readonly string[]): string {
  return paths.map((filePath) => `${concatListEntry(filePath)}\n`).join("");
}

/**
 * How long the merged file should be, or undefined when any clip's duration is
 * unknown. A partial sum would be a wrong denominator, and a progress bar that
 * lies is worse than one that only counts up.
 */
export function totalDuration(clips: readonly ReadableClip[]): number | undefined {
  let total = 0;
  for (const clip of clips) {
    if (clip.duration === undefined || !Number.isFinite(clip.duration)) return undefined;
    total += clip.duration;
  }
  return total;
}

/** One `key=value` line of the progress stream, or undefined for anything else. */
export function parseProgressLine(
  line: string,
): { readonly key: string; readonly value: string } | undefined {
  const trimmed = line.trim();
  const separator = trimmed.indexOf("=");
  if (separator <= 0) return undefined;

  const key = trimmed.slice(0, separator).trim();
  const value = trimmed.slice(separator + 1).trim();
  // ffmpeg emits `N/A` before it has anything to report.
  if (key === "" || value === "" || value === "N/A") return undefined;
  return { key, value };
}

/** Feeds ffmpeg's stdout in, gets `MergeProgress` updates out. */
export interface ProgressReader {
  readonly push: (chunk: string) => void;
  /** Consumes a trailing line that arrived without its newline. */
  readonly flush: () => void;
  /**
   * Closes the stream. A merge that dies partway never sends `progress=end`,
   * so the last update is repeated as a final one — otherwise a display that
   * ends its line on `done` would leave the failure to be printed alongside a
   * half-finished progress bar.
   */
  readonly finish: () => void;
}

/**
 * Reads the progress stream. ffmpeg emits a block of `key=value` lines
 * terminated by `progress=continue` or `progress=end`, so an update is emitted
 * on that terminator and nowhere else — a half-read block is never reported.
 * Anything unparseable is dropped: the display is not worth an exception.
 */
export function createProgressReader(
  totalSeconds: number | undefined,
  emit: (progress: MergeProgress) => void,
): ProgressReader {
  let pending = "";
  let seconds = 0;
  /** `out_time` is only trusted until the microsecond key has been seen. */
  let sawMicroseconds = false;
  let published = false;
  let closed = false;

  const publish = (done: boolean): void => {
    published = true;
    closed = done;
    emit(snapshot(seconds, totalSeconds, done));
  };

  const consume = (line: string): void => {
    const parsed = parseProgressLine(line);
    if (parsed === undefined) return;

    switch (parsed.key) {
      case "out_time_us": {
        // Despite its name, ffmpeg's `out_time_ms` carries this same
        // microsecond count, so it is deliberately not read.
        const micros = Number.parseFloat(parsed.value);
        if (Number.isFinite(micros) && micros >= 0) {
          seconds = micros / 1_000_000;
          sawMicroseconds = true;
        }
        return;
      }
      case "out_time": {
        if (sawMicroseconds) return;
        const parsedClock = parseClock(parsed.value);
        if (parsedClock !== undefined) seconds = parsedClock;
        return;
      }
      case "progress":
        publish(parsed.value === "end");
        return;
      default:
        return;
    }
  };

  return {
    push: (chunk) => {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) consume(line);
    },
    flush: () => {
      if (pending === "") return;
      const line = pending;
      pending = "";
      consume(line);
    },
    finish: () => {
      if (published && !closed) publish(true);
    },
  };
}

function snapshot(
  seconds: number,
  totalSeconds: number | undefined,
  done: boolean,
): MergeProgress {
  const fraction =
    totalSeconds === undefined || totalSeconds <= 0
      ? undefined
      : Math.min(1, Math.max(0, seconds / totalSeconds));

  return { seconds, totalSeconds, fraction, done };
}

/** `00:01:02.500000` in seconds, or undefined when it is not that shape. */
function parseClock(value: string): number | undefined {
  const match = /^(\d+):([0-5]\d):([0-5]\d(?:\.\d+)?)$/.exec(value);
  if (match === null) return undefined;
  const [, hours, minutes, secs] = match;
  const total = Number(hours) * 3600 + Number(minutes) * 60 + Number(secs);
  return Number.isFinite(total) ? total : undefined;
}

/** `Merging  38%  0:03 / 0:08`, or elapsed time alone when the total is unknown. */
export function formatProgress(progress: MergeProgress): string {
  const elapsed = formatSeconds(progress.seconds);
  if (progress.fraction === undefined || progress.totalSeconds === undefined) {
    return `Merging  ${elapsed} (total length unknown)`;
  }

  const percent = String(Math.round(progress.fraction * 100)).padStart(3, " ");
  return `Merging  ${percent}%  ${elapsed} / ${formatSeconds(progress.totalSeconds)}`;
}

/** `0:07`, or `1:02:03` once there is an hour to show. */
export function formatSeconds(seconds: number): string {
  return formatClock(Math.max(0, Math.floor(seconds)));
}

/** Where a progress line is drawn, and whether redrawing in place works. */
export interface ProgressWriterIo {
  readonly write: (text: string) => void;
  readonly isTty: boolean;
}

const processProgressIo: ProgressWriterIo = {
  write: (text) => {
    process.stdout.write(text);
  },
  get isTty() {
    return process.stdout.isTTY === true;
  },
};

/**
 * Redraws one line in place while the merge runs. On anything that is not a
 * terminal the frames are dropped rather than written: a log file full of
 * carriage returns helps nobody, and the merge's result is still announced.
 */
export function createProgressWriter(
  io: ProgressWriterIo = processProgressIo,
): (progress: MergeProgress) => void {
  return (progress) => {
    if (!io.isTty) return;
    // Erase the line first: a shorter frame must not leave the last one's tail.
    io.write(`\r\u001b[2K${formatProgress(progress)}`);
    if (progress.done) io.write("\n");
  };
}

/** The real ffmpeg. stderr is buffered because nothing else names a failure. */
export const spawnFfmpeg: FfmpegSpawner = (args, handlers) => {
  const child = spawn("ffmpeg", [...args], { stdio: ["ignore", "pipe", "pipe"] });

  let stderr = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    handlers.onStdout(chunk);
  });
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    stderr = keepTail(stderr + chunk);
  });

  /** Armed by the first `stop()`, disarmed however the process ends. */
  let escalation: ReturnType<typeof setTimeout> | undefined;
  const disarm = (): void => {
    if (escalation === undefined) return;
    clearTimeout(escalation);
    escalation = undefined;
  };

  const completed = new Promise<FfmpegExit>((resolve) => {
    // Whichever arrives first wins; a promise settles once.
    child.once("error", (error: Error) => {
      disarm();
      resolve({
        status: null,
        signal: null,
        stderr: stderr === "" ? error.message : `${stderr}\n${error.message}`,
      });
    });
    child.once("close", (status, signal) => {
      disarm();
      resolve({ status, signal, stderr });
    });
  });

  return {
    completed,
    // SIGTERM first: ffmpeg closes its files on the way out. But a process
    // blocked in the kernel on unreachable storage never reads it, so the grace
    // timer escalates to a signal it cannot ignore.
    stop: () => {
      child.kill("SIGTERM");

      // Repeated ctrl-c must not keep pushing the deadline back.
      if (escalation !== undefined) return;
      escalation = setTimeout(() => {
        child.kill("SIGKILL");
      }, KILL_GRACE_MS);
      // Never the reason the process stays alive after the merge has finished.
      escalation.unref();
    },
  };
};

/** Keeps the end of stderr, cut at a line boundary. */
function keepTail(text: string): string {
  if (text.length <= MAX_STDERR_TAIL) return text;
  const cut = text.slice(text.length - MAX_STDERR_TAIL);
  const newline = cut.indexOf("\n");
  return newline === -1 ? cut : cut.slice(newline + 1);
}

/** The real filesystem. */
export const nodeMergeFs: MergeFs = {
  makeTempDir: async (prefix) => await mkdtemp(path.join(tmpdir(), prefix)),
  writeFile: async (target, contents) => {
    await writeFile(target, contents, "utf8");
  },
  rename: async (from, to) => {
    await rename(from, to);
  },
  remove: async (target) => {
    await rm(target, { force: true, recursive: true });
  },
};

/** The real process's signals. */
export const processSignals: SignalSource = {
  on: (signal, handler) => {
    process.on(signal, handler);
  },
  off: (signal, handler) => {
    process.off(signal, handler);
  },
};

export const nodeMergeDeps: MergeDeps = {
  spawn: spawnFfmpeg,
  fs: nodeMergeFs,
  naming: nodeNamingFs,
  signals: processSignals,
  onProgress: createProgressWriter(),
  newTempName: tempOutputName,
};
