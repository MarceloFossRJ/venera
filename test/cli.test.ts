import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { main, type MainIo } from "../src/main.ts";
import { findMissingBinaries, missingBinariesMessage } from "../src/preflight.ts";

/**
 * `cwd` defaults to the process's own for the argument-parsing tests, which
 * never reach the folder. Anything that does runs against a folder of its own:
 * the repo root happens to hold no `.mov` today, and a real `venera merge` there
 * would open the picker on whatever it found tomorrow.
 */
function captureIo(cwd: string = process.cwd()): MainIo & {
  stdout: string;
  stderr: string;
} {
  const io = {
    stdout: "",
    stderr: "",
    out(text: string) {
      io.stdout += text;
    },
    err(text: string) {
      io.stderr += text;
    },
    cwd() {
      return cwd;
    },
  };
  return io;
}

/** A folder of its own, so no test depends on what happens to be on disk. */
async function emptyFolder(): Promise<string> {
  return await mkdtemp(path.join(tmpdir(), "venera-cli-"));
}

test("merge runs to completion and exits zero", async (t) => {
  if (findMissingBinaries().length > 0) {
    t.skip("ffmpeg and ffprobe are not both on PATH");
    return;
  }

  const folder = await emptyFolder();
  try {
    const io = captureIo(folder);
    const code = await main(["merge"], io);

    assert.equal(code, 0);
    assert.equal(io.stderr, "");
    // An empty folder ends the run before the picker, having written nothing.
    assert.deepEqual(await readdir(folder), []);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("a missing binary blocks the merge before anything is scanned", async () => {
  // The one branch that decides whether venera runs at all. Exercised through a
  // real `main(["merge"])` with a PATH holding neither binary, because a stub
  // preflight would prove only that the stub was called.
  const folder = await emptyFolder();
  const emptyPath = await emptyFolder();
  const originalPath = process.env["PATH"];

  try {
    process.env["PATH"] = emptyPath;

    const io = captureIo(folder);
    const code = await main(["merge"], io);

    assert.equal(code, 1);
    assert.equal(io.stdout, "", "nothing ran, so nothing was reported");
    assert.match(io.stderr, /venera needs ffmpeg and ffprobe on your PATH/);
    assert.match(io.stderr, /brew install ffmpeg/);
  } finally {
    if (originalPath === undefined) delete process.env["PATH"];
    else process.env["PATH"] = originalPath;
    await rm(folder, { recursive: true, force: true });
    await rm(emptyPath, { recursive: true, force: true });
  }
});

test("an unknown subcommand exits non-zero and shows usage", async () => {
  const io = captureIo();
  const code = await main(["frobnicate"], io);
  assert.equal(code, 1);
  assert.match(io.stderr, /unknown command 'frobnicate'/);
  assert.match(io.stderr, /venera merge/);
});

test("no arguments exits non-zero and shows usage", async () => {
  const io = captureIo();
  const code = await main([], io);
  assert.equal(code, 1);
  assert.match(io.stderr, /Usage:/);
});

test("--help exits zero and writes usage to stdout", async () => {
  const io = captureIo();
  const code = await main(["--help"], io);
  assert.equal(code, 0);
  assert.match(io.stdout, /Usage:/);
  assert.equal(io.stderr, "");
});

test("preflight reports a binary that cannot be run", () => {
  const missing = findMissingBinaries(["ffprobe", "venera-not-a-real-binary"]);
  assert.deepEqual(missing, ["venera-not-a-real-binary"]);
});

test("preflight finds nothing missing when the binaries exist", () => {
  assert.deepEqual(findMissingBinaries(["ffmpeg", "ffprobe"]), []);
});

test("the missing-binary message names each missing binary", () => {
  const message = missingBinariesMessage(["ffmpeg", "ffprobe"]);
  assert.match(message, /ffmpeg and ffprobe/);
  assert.match(message, /brew install ffmpeg/);
});
