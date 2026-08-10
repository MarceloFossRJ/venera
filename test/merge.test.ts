import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

import {
  MergeError,
  concatListEntry,
  createProgressReader,
  ffmpegArgs,
  formatProgress,
  mergeClips,
  nodeMergeDeps,
  nodeMergeFs,
  parseProgressLine,
  renderConcatList,
  tempOutputName,
  totalDuration,
  type FfmpegExit,
  type FfmpegSpawner,
  type InterruptSignal,
  type MergeDeps,
  type MergeProgress,
  type SignalSource,
} from "../src/merge.ts";
import { nodeNamingFs, reserveOutputPath } from "../src/naming.ts";
import { findMissingBinaries } from "../src/preflight.ts";
import { probeClip, VENERA_OUTPUT_TAG } from "../src/probe.ts";
import { scanClips } from "../src/scan.ts";

import type { ReadableClip } from "../src/types.ts";
import { makeReadableClip } from "./fixtures.ts";

const execFileAsync = promisify(execFile);

/** Source clips at real paths, each two seconds long, so the total is known. */
function clipsOf(
  ...paths: [string, ...string[]]
): readonly [ReadableClip, ...ReadableClip[]] {
  const [first, ...rest] = paths;
  const twoSeconds = (each: string): ReadableClip => makeReadableClip(each, { duration: 2 });
  return [twoSeconds(first), ...rest.map(twoSeconds)];
}

/** Signal handlers in a Map, so a test can raise one without a real process. */
interface FakeSignals {
  readonly signals: SignalSource;
  readonly raise: (signal: InterruptSignal) => void;
  /** How many handlers are still installed — zero once a merge has finished. */
  readonly installed: () => number;
  /** How many are installed for one signal, so a leak can be named. */
  readonly installedFor: (signal: InterruptSignal) => number;
}

function fakeSignals(): FakeSignals {
  const handlers = new Map<string, Set<() => void>>();
  return {
    signals: {
      on: (signal, handler) => {
        const set = handlers.get(signal) ?? new Set<() => void>();
        set.add(handler);
        handlers.set(signal, set);
      },
      off: (signal, handler) => {
        handlers.get(signal)?.delete(handler);
      },
    },
    raise: (signal) => {
      for (const handler of [...(handlers.get(signal) ?? [])]) handler();
    },
    installed: () =>
      [...handlers.values()].reduce((count, set) => count + set.size, 0),
    installedFor: (signal) => handlers.get(signal)?.size ?? 0,
  };
}

/** What a fake ffmpeg does once it is spawned. */
interface FfmpegBehaviour {
  /** Runs before anything is emitted — where a fake writes its temp output. */
  readonly onSpawn?: (args: readonly string[]) => Promise<void> | void;
  /** Chunks pushed at the progress reader, split however the test likes. */
  readonly stdout?: readonly string[];
  /** How it ends. Omit to hang until `stop()` is called. */
  readonly exit?: FfmpegExit;
  /** How it ends when interrupted. */
  readonly exitOnStop?: FfmpegExit;
}

interface FakeFfmpeg {
  readonly spawn: FfmpegSpawner;
  readonly calls: readonly (readonly string[])[];
  readonly stops: () => number;
}

function fakeFfmpeg(behaviour: FfmpegBehaviour): FakeFfmpeg {
  const calls: (readonly string[])[] = [];
  let stops = 0;

  const spawn: FfmpegSpawner = (args, handlers) => {
    calls.push([...args]);

    let settle: ((exit: FfmpegExit) => void) | undefined;
    const completed = new Promise<FfmpegExit>((resolve) => {
      settle = resolve;
    });

    void (async () => {
      await behaviour.onSpawn?.(args);
      for (const chunk of behaviour.stdout ?? []) handlers.onStdout(chunk);
      if (behaviour.exit !== undefined) settle?.(behaviour.exit);
    })();

    return {
      completed,
      stop: () => {
        stops += 1;
        if (behaviour.exitOnStop !== undefined) settle?.(behaviour.exitOnStop);
      },
    };
  };

  return { spawn, calls, stops: () => stops };
}

/** Real filesystem, fake ffmpeg: the cleanup path is only true on a real disk. */
function realDeps(
  ffmpeg: FakeFfmpeg,
  signals: FakeSignals,
  progress: MergeProgress[] = [],
  tempName = ".venera-merge-test.part",
): MergeDeps {
  return {
    spawn: ffmpeg.spawn,
    fs: nodeMergeFs,
    naming: nodeNamingFs,
    signals: signals.signals,
    onProgress: (update) => progress.push(update),
    newTempName: () => tempName,
  };
}

async function makeFolder(files: readonly string[]): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), "venera-merge-"));
  for (const file of files) {
    await writeFile(path.join(folder, file), `contents of ${file}`);
  }
  return folder;
}

/** Spins the event loop until `ready` holds, so a signal lands mid-merge. */
async function waitFor(ready: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    if (ready()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("condition never became true");
}

// --- The concat list -------------------------------------------------------

test("a concat entry quotes the path and escapes single quotes", () => {
  assert.equal(concatListEntry("/clips/a.mov"), "file '/clips/a.mov'");
  assert.equal(
    concatListEntry("/clips/dad's day.mov"),
    "file '/clips/dad'\\''s day.mov'",
  );
  assert.equal(
    concatListEntry("/clips/l'été à Paris — 2024.mov"),
    "file '/clips/l'\\''été à Paris — 2024.mov'",
  );
});

test("the concat list holds one line per clip, in order, newline-terminated", () => {
  const list = renderConcatList([
    "/clips/a b.mov",
    "/clips/it's here.mov",
    "/clips/naïve.mov",
  ]);

  assert.equal(
    list,
    "file '/clips/a b.mov'\nfile '/clips/it'\\''s here.mov'\nfile '/clips/naïve.mov'\n",
  );
});

test("a path holding a newline is refused rather than written as two entries", () => {
  assert.throws(() => concatListEntry("/clips/two\nlines.mov"), MergeError);
});

// --- The argument list -----------------------------------------------------

test("the ffmpeg arguments carry every flag the merge depends on", () => {
  const args = ffmpegArgs("/tmp/list/concat.txt", "/clips/.venera-merge-x.part");

  // -safe 0: the list holds absolute paths, which the demuxer refuses without it.
  const concat = args.indexOf("-f");
  assert.equal(args[concat + 1], "concat");
  assert.equal(args[concat + 2], "-safe");
  assert.equal(args[concat + 3], "0");
  assert.ok(concat < args.indexOf("-i"), "-f concat must precede -i");
  assert.equal(args[args.indexOf("-i") + 1], "/tmp/list/concat.txt");

  // Stream copy: resolution and encoding are inherited, never re-encoded.
  assert.equal(args[args.indexOf("-c") + 1], "copy");

  // use_metadata_tags: the mov muxer silently drops the tag without it.
  assert.equal(args[args.indexOf("-movflags") + 1], "use_metadata_tags");
  assert.equal(args[args.indexOf("-metadata") + 1], `${VENERA_OUTPUT_TAG}=1`);

  // The progress stream, not scraped stderr.
  assert.equal(args[args.indexOf("-progress") + 1], "pipe:1");

  // The output muxer, named because a `.part` extension implies none.
  const outputFormat = args.lastIndexOf("-f");
  assert.notEqual(outputFormat, concat);
  assert.equal(args[outputFormat + 1], "mov");
  assert.ok(outputFormat > args.indexOf("-i"), "-f mov must be an output option");

  assert.equal(args.at(-1), "/clips/.venera-merge-x.part");
});

test("the temp output is dot-prefixed and not a .mov, so the next scan skips it", () => {
  const name = tempOutputName();

  assert.ok(name.startsWith("."), name);
  assert.notEqual(path.extname(name).toLowerCase(), ".mov");
  assert.notEqual(name, tempOutputName());
});

// --- Progress --------------------------------------------------------------

test("a progress line parses into a key and a value, and rubbish does not", () => {
  assert.deepEqual(parseProgressLine("out_time_us=1500000"), {
    key: "out_time_us",
    value: "1500000",
  });
  assert.equal(parseProgressLine(""), undefined);
  assert.equal(parseProgressLine("no separator here"), undefined);
  assert.equal(parseProgressLine("=1234"), undefined);
  assert.equal(parseProgressLine("out_time_us=N/A"), undefined);
});

test("progress lines become a fraction of the total duration", () => {
  const seen: MergeProgress[] = [];
  const reader = createProgressReader(8, (update) => seen.push(update));

  reader.push("frame=25\nout_time_us=2000000\nprogress=continue\n");
  reader.push("out_time_us=8000000\nprogress=end\n");

  assert.deepEqual(
    seen.map((update) => [update.seconds, update.fraction, update.done]),
    [
      [2, 0.25, false],
      [8, 1, true],
    ],
  );
});

test("out_time_ms is microseconds, so it never inflates progress by a thousand", () => {
  const seen: MergeProgress[] = [];
  const reader = createProgressReader(10, (update) => seen.push(update));

  // Exactly what ffmpeg emits: the two keys carry the same microsecond count.
  reader.push("out_time_us=5000000\nout_time_ms=5000000\nout_time=00:00:05.000000\n");
  reader.push("progress=continue\n");

  assert.deepEqual(seen.at(-1)?.seconds, 5);
  assert.deepEqual(seen.at(-1)?.fraction, 0.5);
});

test("a malformed progress line is ignored rather than throwing", () => {
  const seen: MergeProgress[] = [];
  const reader = createProgressReader(4, (update) => seen.push(update));

  assert.doesNotThrow(() => {
    reader.push("\n\ngarbage\nout_time_us=oops\n=\nout_time_us=2000000\n");
    reader.push("progress=continue\n");
    reader.flush();
  });

  assert.deepEqual(seen.at(-1)?.seconds, 2);
});

test("a progress chunk split mid-line is reassembled", () => {
  const seen: MergeProgress[] = [];
  const reader = createProgressReader(4, (update) => seen.push(update));

  reader.push("out_tim");
  reader.push("e_us=1000000\nprog");
  reader.push("ress=continue\n");

  assert.deepEqual(seen.at(-1)?.seconds, 1);
});

test("a stream that stops before progress=end is still closed once", () => {
  const seen: MergeProgress[] = [];
  const reader = createProgressReader(10, (update) => seen.push(update));

  reader.push("out_time_us=4000000\nprogress=continue\n");
  reader.finish();
  reader.finish();

  assert.deepEqual(
    seen.map((update) => [update.seconds, update.done]),
    [
      [4, false],
      [4, true],
    ],
  );
});

test("a stream that never reported anything is closed silently", () => {
  const seen: MergeProgress[] = [];
  const reader = createProgressReader(10, (update) => seen.push(update));

  reader.flush();
  reader.finish();

  assert.deepEqual(seen, []);
});

test("an unknown total duration leaves the fraction unknown", () => {
  const seen: MergeProgress[] = [];
  const reader = createProgressReader(undefined, (update) => seen.push(update));

  reader.push("out_time_us=3000000\nprogress=continue\n");

  assert.equal(seen.at(-1)?.fraction, undefined);
  assert.equal(seen.at(-1)?.seconds, 3);
});

test("the total duration is unknown when any clip's duration is", () => {
  const a = makeReadableClip("/a.mov", { duration: 2 });

  assert.equal(totalDuration([a, makeReadableClip("/b.mov", { duration: 3 })]), 5);
  assert.equal(
    totalDuration([a, makeReadableClip("/b.mov", { duration: undefined })]),
    undefined,
  );
});

test("progress reads as a percentage, or as elapsed time when the total is unknown", () => {
  assert.match(
    formatProgress({ seconds: 3, totalSeconds: 8, fraction: 0.375, done: false }),
    /38%.*0:03.*0:08/,
  );
  assert.match(
    formatProgress({
      seconds: 3,
      totalSeconds: undefined,
      fraction: undefined,
      done: false,
    }),
    /0:03/,
  );
});

// --- Failure, interrupt, and the cleanup that must follow both -------------

test("a non-zero ffmpeg exit removes the temp file and leaves no output", async () => {
  const folder = await makeFolder(["a.mov", "b.mov"]);
  const reservation = await reserveOutputPath(folder, "merged");
  assert.ok(reservation.ok);

  const signals = fakeSignals();
  const progress: MergeProgress[] = [];
  const ffmpeg = fakeFfmpeg({
    // A real failure happens after ffmpeg has begun writing.
    onSpawn: async (args) => {
      await writeFile(String(args.at(-1)), "half a movie");
    },
    stdout: ["out_time_us=1000000\nprogress=continue\n"],
    exit: {
      status: 1,
      signal: null,
      stderr: "[concat @ 0x14] Impossible to open 'b.mov'\nError opening input files.",
    },
  });

  try {
    await assert.rejects(
      mergeClips(
        {
          clips: clipsOf(path.join(folder, "a.mov"), path.join(folder, "b.mov")),
          outputPath: reservation.path,
          reserved: true,
        },
        realDeps(ffmpeg, signals, progress),
      ),
      (error: unknown) => {
        assert.ok(error instanceof MergeError);
        assert.equal(error.interrupted, false);
        // R15: the error names what ffmpeg reported.
        assert.match(error.message, /Impossible to open 'b\.mov'/);
        assert.match(error.message, /merged\.mov/);
        return true;
      },
    );

    // No partial output, no stranded temp file, and the name handed back.
    assert.deepEqual((await readdir(folder)).sort(), ["a.mov", "b.mov"]);
    assert.equal(signals.installed(), 0);
    // The progress display was closed, so the error does not land beside it.
    assert.equal(progress.at(-1)?.done, true);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("a failed merge leaves every source byte-identical", async () => {
  const folder = await makeFolder(["a.mov", "b.mov"]);
  const before = await Promise.all(
    ["a.mov", "b.mov"].map((name) => readFile(path.join(folder, name))),
  );
  const reservation = await reserveOutputPath(folder, "merged");
  assert.ok(reservation.ok);

  const ffmpeg = fakeFfmpeg({
    onSpawn: async (args) => {
      await writeFile(String(args.at(-1)), "partial");
    },
    exit: { status: 234, signal: null, stderr: "muxer failed" },
  });

  try {
    await assert.rejects(
      mergeClips(
        {
          clips: clipsOf(path.join(folder, "a.mov"), path.join(folder, "b.mov")),
          outputPath: reservation.path,
          reserved: true,
        },
        realDeps(ffmpeg, fakeSignals()),
      ),
      MergeError,
    );

    const after = await Promise.all(
      ["a.mov", "b.mov"].map((name) => readFile(path.join(folder, name))),
    );
    assert.deepEqual(after, before);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("an interrupt stops ffmpeg, removes the temp file, and writes no output", async () => {
  const folder = await makeFolder(["a.mov", "b.mov"]);
  const reservation = await reserveOutputPath(folder, "merged");
  assert.ok(reservation.ok);

  const signals = fakeSignals();
  let wroteTemp = false;
  const ffmpeg = fakeFfmpeg({
    onSpawn: async (args) => {
      await writeFile(String(args.at(-1)), "half a movie");
      wroteTemp = true;
    },
    // Hangs until it is stopped, the way a real merge waits on ctrl-c.
    exitOnStop: { status: null, signal: "SIGTERM", stderr: "" },
  });

  try {
    const merging = mergeClips(
      {
        clips: clipsOf(path.join(folder, "a.mov"), path.join(folder, "b.mov")),
        outputPath: reservation.path,
        reserved: true,
      },
      realDeps(ffmpeg, signals),
    );

    // Both conditions: interrupting before the fake has written its temp file
    // would race the cleanup against a write still in flight.
    await waitFor(() => wroteTemp && signals.installed() > 0);
    signals.raise("SIGINT");

    await assert.rejects(merging, (error: unknown) => {
      assert.ok(error instanceof MergeError);
      assert.equal(error.interrupted, true);
      return true;
    });

    assert.equal(ffmpeg.stops(), 1);
    assert.deepEqual((await readdir(folder)).sort(), ["a.mov", "b.mov"]);
    assert.equal(signals.installed(), 0);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("a hangup stops the merge the same way ctrl-c does", async () => {
  // Closing the terminal or dropping an SSH session is the interrupt whose
  // wreckage the user never sees: a dot-prefixed `.part` file Finder hides.
  const folder = await makeFolder(["a.mov", "b.mov"]);
  const reservation = await reserveOutputPath(folder, "merged");
  assert.ok(reservation.ok);

  const signals = fakeSignals();
  let wroteTemp = false;
  const ffmpeg = fakeFfmpeg({
    onSpawn: async (args) => {
      await writeFile(String(args.at(-1)), "half a movie");
      wroteTemp = true;
    },
    exitOnStop: { status: null, signal: "SIGTERM", stderr: "" },
  });

  try {
    const merging = mergeClips(
      {
        clips: clipsOf(path.join(folder, "a.mov"), path.join(folder, "b.mov")),
        outputPath: reservation.path,
        reserved: true,
      },
      realDeps(ffmpeg, signals),
    );

    await waitFor(() => wroteTemp && signals.installedFor("SIGHUP") > 0);
    signals.raise("SIGHUP");

    await assert.rejects(merging, (error: unknown) => {
      assert.ok(error instanceof MergeError);
      assert.equal(error.interrupted, true);
      return true;
    });

    assert.equal(ffmpeg.stops(), 1);
    // No `.part` file, and the reserved name handed back.
    assert.deepEqual((await readdir(folder)).sort(), ["a.mov", "b.mov"]);
    assert.equal(signals.installed(), 0);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("a merge that throws before ffmpeg runs still hands the name back", async () => {
  const folder = await makeFolder(["a.mov"]);
  const reservation = await reserveOutputPath(folder, "merged");
  assert.ok(reservation.ok);

  const deps: MergeDeps = {
    ...realDeps(fakeFfmpeg({ exit: { status: 0, signal: null, stderr: "" } }), fakeSignals()),
    fs: {
      ...nodeMergeFs,
      writeFile: async () => {
        throw new Error("disk full");
      },
    },
  };

  try {
    await assert.rejects(
      mergeClips(
        {
          clips: clipsOf(path.join(folder, "a.mov")),
          outputPath: reservation.path,
          reserved: true,
        },
        deps,
      ),
      (error: unknown) => {
        assert.ok(error instanceof MergeError);
        assert.match(error.message, /disk full/);
        return true;
      },
    );

    assert.deepEqual(await readdir(folder), ["a.mov"]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("an unreserved output path is not removed when the merge fails", async () => {
  const folder = await makeFolder(["a.mov"]);
  const outputPath = path.join(folder, "merged.mov");
  await writeFile(outputPath, "someone else's file");

  const ffmpeg = fakeFfmpeg({ exit: { status: 1, signal: null, stderr: "nope" } });

  try {
    await assert.rejects(
      mergeClips(
        { clips: clipsOf(path.join(folder, "a.mov")), outputPath, reserved: false },
        realDeps(ffmpeg, fakeSignals()),
      ),
      MergeError,
    );

    assert.equal(await readFile(outputPath, "utf8"), "someone else's file");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

// --- The success path ------------------------------------------------------

test("a successful merge renames the temp file over the reserved name", async () => {
  const folder = await makeFolder(["a.mov", "b.mov"]);
  const sources = await Promise.all(
    ["a.mov", "b.mov"].map((name) => readFile(path.join(folder, name))),
  );
  const reservation = await reserveOutputPath(folder, "holiday");
  assert.ok(reservation.ok);

  const signals = fakeSignals();
  const progress: MergeProgress[] = [];
  let listContents = "";
  const ffmpeg = fakeFfmpeg({
    onSpawn: async (args) => {
      listContents = await readFile(String(args[args.indexOf("-i") + 1]), "utf8");
      await writeFile(String(args.at(-1)), "the merged movie");
    },
    stdout: ["out_time_us=2000000\nprogress=continue\n", "out_time_us=4000000\nprogress=end\n"],
    exit: { status: 0, signal: null, stderr: "" },
  });

  try {
    const outcome = await mergeClips(
      {
        clips: clipsOf(path.join(folder, "a.mov"), path.join(folder, "b.mov")),
        outputPath: reservation.path,
        reserved: true,
      },
      realDeps(ffmpeg, signals, progress),
    );

    assert.equal(outcome.outputPath, reservation.path);
    assert.equal(path.basename(reservation.path), "holiday.mov");

    // The finished file replaced the zero-byte placeholder.
    assert.equal(await readFile(reservation.path, "utf8"), "the merged movie");
    // No stray temp file, and nothing else appeared.
    assert.deepEqual((await readdir(folder)).sort(), ["a.mov", "b.mov", "holiday.mov"]);

    // The list ffmpeg was handed lived outside the source folder.
    const listPath = String(ffmpeg.calls[0]?.[(ffmpeg.calls[0]?.indexOf("-i") ?? 0) + 1]);
    assert.ok(!listPath.startsWith(folder), listPath);
    assert.equal(
      listContents,
      renderConcatList([path.join(folder, "a.mov"), path.join(folder, "b.mov")]),
    );

    // R14: progress was reported while it ran.
    assert.deepEqual(
      progress.map((update) => update.seconds),
      [2, 4],
    );
    assert.equal(progress.at(-1)?.done, true);

    // R16: the sources were only read.
    assert.deepEqual(
      await Promise.all(["a.mov", "b.mov"].map((name) => readFile(path.join(folder, name)))),
      sources,
    );
    assert.equal(signals.installed(), 0);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("every interrupt handler is detached after a merge that succeeded", async () => {
  // A leaked SIGINT handler suppresses node's own termination, so the next
  // ctrl-c the user presses — in this process or the next prompt — is swallowed.
  const folder = await makeFolder(["a.mov"]);
  const reservation = await reserveOutputPath(folder, "merged");
  assert.ok(reservation.ok);

  const signals = fakeSignals();
  const duringMerge: Record<string, number> = {};
  const watched: readonly InterruptSignal[] = ["SIGINT", "SIGTERM", "SIGHUP"];

  const ffmpeg = fakeFfmpeg({
    onSpawn: async (args) => {
      // Read after the first await: the handlers go on once `spawn` has
      // returned, which is after this callback first suspends.
      await writeFile(String(args.at(-1)), "the merged movie");
      for (const signal of watched) duringMerge[signal] = signals.installedFor(signal);
    },
    exit: { status: 0, signal: null, stderr: "" },
  });

  try {
    await mergeClips(
      {
        clips: clipsOf(path.join(folder, "a.mov")),
        outputPath: reservation.path,
        reserved: true,
      },
      realDeps(ffmpeg, signals),
    );

    // The premise: each one really was listening while ffmpeg ran.
    assert.deepEqual(duringMerge, { SIGINT: 1, SIGTERM: 1, SIGHUP: 1 });
    for (const signal of watched) {
      assert.equal(signals.installedFor(signal), 0, `${signal} handler was left behind`);
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("a rename that fails after ffmpeg succeeded still removes the finished temp file", async () => {
  // ffmpeg exited zero, so a complete file exists under the temp name. Cleanup
  // must still run: the alternative is a hidden full-size file and a name the
  // user can never reuse.
  const folder = await makeFolder(["a.mov"]);
  const reservation = await reserveOutputPath(folder, "merged");
  assert.ok(reservation.ok);

  const tempName = ".venera-merge-test.part";
  const ffmpeg = fakeFfmpeg({
    onSpawn: async (args) => {
      await writeFile(String(args.at(-1)), "a complete movie");
    },
    exit: { status: 0, signal: null, stderr: "" },
  });

  const deps: MergeDeps = {
    ...realDeps(ffmpeg, fakeSignals(), [], tempName),
    fs: {
      ...nodeMergeFs,
      rename: async () => {
        throw new Error("EXDEV: cross-device link not permitted");
      },
    },
  };

  try {
    await assert.rejects(
      mergeClips(
        {
          clips: clipsOf(path.join(folder, "a.mov")),
          outputPath: reservation.path,
          reserved: true,
        },
        deps,
      ),
      (error: unknown) => {
        assert.ok(error instanceof MergeError);
        assert.equal(error.interrupted, false);
        assert.match(error.message, /cross-device link/);
        return true;
      },
    );

    // The temp file is gone and the reserved name was handed back.
    assert.deepEqual(await readdir(folder), ["a.mov"]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("the concat list directory is removed whether the merge works or not", async () => {
  const folder = await makeFolder(["a.mov"]);
  const reservation = await reserveOutputPath(folder, "merged");
  assert.ok(reservation.ok);

  const listPaths: string[] = [];
  const ffmpeg = fakeFfmpeg({
    onSpawn: async (args) => {
      listPaths.push(String(args[args.indexOf("-i") + 1]));
      await writeFile(String(args.at(-1)), "done");
    },
    exit: { status: 0, signal: null, stderr: "" },
  });

  try {
    await mergeClips(
      {
        clips: clipsOf(path.join(folder, "a.mov")),
        outputPath: reservation.path,
        reserved: true,
      },
      realDeps(ffmpeg, fakeSignals()),
    );

    const [listPath] = listPaths;
    assert.ok(listPath !== undefined);
    await assert.rejects(readFile(listPath, "utf8"));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

// --- Integration: a real ffmpeg, real clips --------------------------------

/** Generates a short clip with ffmpeg's synthetic sources. */
async function generateClip(target: string, seconds: number): Promise<void> {
  await execFileAsync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `testsrc=size=320x240:rate=25:duration=${seconds}`,
    "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`,
    "-map", "0:v", "-map", "1:a",
    "-c:v", "libx264", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-ar", "48000", "-ac", "2", "-shortest",
    target,
  ]);
}

test("integration: two generated clips merge into one tagged, playable file", async (t) => {
  if (findMissingBinaries().length > 0) {
    t.skip("ffmpeg and ffprobe are not both on PATH");
    return;
  }

  const folder = await mkdtemp(path.join(tmpdir(), "venera-merge-live-"));
  // Spaces, a single quote and non-ASCII, all through the concat list.
  const first = path.join(folder, "l'été — a.mov");
  const second = path.join(folder, "naïve b.mov");

  try {
    await generateClip(first, 1);
    await generateClip(second, 1);

    const sources = await Promise.all([readFile(first), readFile(second)]);
    const scanned = await scanClips(folder);
    const readable = scanned.filter(
      (clip): clip is ReadableClip => clip.unreadable === false,
    );
    assert.equal(readable.length, 2);

    const [a, b] = readable;
    assert.ok(a !== undefined && b !== undefined);
    const ordered =
      a.path === first
        ? ([a, b] as const)
        : ([b, a] as const);

    const reservation = await reserveOutputPath(folder, "merged");
    assert.ok(reservation.ok);

    const progress: MergeProgress[] = [];
    const outcome = await mergeClips(
      { clips: [ordered[0], ordered[1]], outputPath: reservation.path, reserved: true },
      { ...nodeMergeDeps, onProgress: (update) => progress.push(update) },
    );

    const merged = await probeClip(outcome.outputPath);
    assert.ok(merged.unreadable === false, JSON.stringify(merged));
    assert.equal(merged.filename, "merged.mov");
    assert.equal(merged.width, 320);
    assert.equal(merged.height, 240);
    assert.equal(merged.videoCodec, "h264");
    assert.equal(merged.isVeneraOutput, true);

    const expected = (ordered[0].duration ?? 0) + (ordered[1].duration ?? 0);
    assert.ok(merged.duration !== undefined);
    assert.ok(
      Math.abs(merged.duration - expected) < 0.2,
      `merged ${merged.duration}s, expected about ${expected}s`,
    );

    // Nothing stray, and both sources untouched.
    assert.deepEqual(
      (await readdir(folder)).sort(),
      [path.basename(first), "merged.mov", path.basename(second)].sort(),
    );
    assert.deepEqual(await Promise.all([readFile(first), readFile(second)]), sources);
    assert.ok(progress.length > 0, "no progress was reported");
    // eslint-disable-next-line no-console
    console.log(
      `[integration] merged ${expected.toFixed(2)}s of input into ` +
        `${merged.duration.toFixed(2)}s, ${VENERA_OUTPUT_TAG}=${String(merged.isVeneraOutput)}`,
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("integration: a single clip is copied under the confirmed name, tagged", async (t) => {
  if (findMissingBinaries().length > 0) {
    t.skip("ffmpeg and ffprobe are not both on PATH");
    return;
  }

  const folder = await mkdtemp(path.join(tmpdir(), "venera-merge-one-"));
  const only = path.join(folder, "single.mov");

  try {
    await generateClip(only, 1);
    const before = await readFile(only);

    const probed = await probeClip(only);
    assert.ok(probed.unreadable === false);
    assert.equal(probed.isVeneraOutput, false);

    const reservation = await reserveOutputPath(folder, "copy");
    assert.ok(reservation.ok);

    const outcome = await mergeClips({
      clips: [probed],
      outputPath: reservation.path,
      reserved: true,
    });

    const merged = await probeClip(outcome.outputPath);
    assert.ok(merged.unreadable === false);
    assert.equal(merged.width, probed.width);
    assert.equal(merged.height, probed.height);
    assert.equal(merged.videoCodec, probed.videoCodec);
    assert.equal(merged.isVeneraOutput, true);
    assert.ok(merged.duration !== undefined && probed.duration !== undefined);
    assert.ok(Math.abs(merged.duration - probed.duration) < 0.2);

    assert.deepEqual(await readFile(only), before);
    assert.deepEqual((await readdir(folder)).sort(), ["copy.mov", "single.mov"]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
