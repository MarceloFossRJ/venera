import assert from "node:assert/strict";
import { test } from "node:test";

import { main, type MainIo } from "../src/main.ts";
import { findMissingBinaries, missingBinariesMessage } from "../src/preflight.ts";

function captureIo(): MainIo & { stdout: string; stderr: string } {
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
      return process.cwd();
    },
  };
  return io;
}

test("merge runs to completion and exits zero", async () => {
  const io = captureIo();
  const code = await main(["merge"], io);
  assert.equal(code, 0);
  assert.equal(io.stderr, "");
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
