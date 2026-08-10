import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  EMPTY_NAME_MESSAGE,
  OUTPUT_EXTENSION,
  SEPARATOR_MESSAGE,
  nodeNamingFs,
  proposeOutputName,
  releaseOutputPath,
  reserveOutputPath,
  takenMessage,
  withOutputExtension,
  type NamingFs,
} from "../src/naming.ts";
import type { ReadableClip } from "../src/types.ts";

const FOLDER = "/clips";

function makeClip(filename: string): ReadableClip {
  return {
    unreadable: false,
    path: path.join(FOLDER, filename),
    filename,
    width: 1920,
    height: 1080,
    rotation: 0,
    displayWidth: 1920,
    displayHeight: 1080,
    videoCodec: "h264",
    pixelFormat: "yuv420p",
    frameRate: "30/1",
    averageFrameRate: "30/1",
    audioCodec: "aac",
    sampleRate: 48000,
    channelLayout: "stereo",
    duration: 5,
    isVeneraOutput: false,
  };
}

function clips(...filenames: [string, ...string[]]): readonly [ReadableClip, ...ReadableClip[]] {
  const [first, ...rest] = filenames;
  return [makeClip(first), ...rest.map(makeClip)];
}

/**
 * A filesystem in a Map: paths to contents. `createExclusive` refuses a path
 * that is already there, which is the whole point of the reservation, and a
 * test can read the contents back to prove an existing file was not touched.
 */
interface FakeFs {
  readonly fs: NamingFs;
  readonly files: Map<string, string>;
  readonly created: string[];
}

function fakeFs(existing: Readonly<Record<string, string>> = {}): FakeFs {
  const files = new Map(Object.entries(existing));
  const created: string[] = [];

  return {
    files,
    created,
    fs: {
      createExclusive: async (target) => {
        if (files.has(target)) return false;
        files.set(target, "");
        created.push(target);
        return true;
      },
      remove: async (target) => {
        files.delete(target);
      },
    },
  };
}

/** An fs that fails every write the way a read-only folder would. */
function unwritableFs(): NamingFs {
  return {
    createExclusive: async () => {
      throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    },
    remove: async () => {},
  };
}

test("the proposed name is built from the first clip and the clip count", () => {
  const proposal = proposeOutputName(clips("IMG_0042.mov", "IMG_0043.mov", "IMG_0044.mov"));

  assert.ok(proposal.includes("IMG_0042"), proposal);
  assert.ok(proposal.includes("3"), proposal);
  assert.ok(proposal.endsWith(OUTPUT_EXTENSION), proposal);
});

test("a two-clip and a three-clip merge from the same folder propose different names", () => {
  const two = proposeOutputName(clips("IMG_0042.mov", "IMG_0043.mov"));
  const three = proposeOutputName(clips("IMG_0042.mov", "IMG_0043.mov", "IMG_0044.mov"));

  assert.notEqual(two, three);
  assert.ok(two.includes("2"), two);
});

test("the proposal never carries the first clip's extension into the middle of the name", () => {
  const proposal = proposeOutputName(clips("holiday.MOV", "holiday-2.mov"));

  assert.ok(!proposal.toLowerCase().includes(".mov-"), proposal);
  assert.equal(path.basename(proposal), proposal, proposal);
});

test("a name without an extension gains .mov, and one that has it is unchanged", () => {
  assert.equal(withOutputExtension("holiday"), "holiday.mov");
  assert.equal(withOutputExtension("holiday.mov"), "holiday.mov");
});

test("the .mov check is case-insensitive, and leaves the name as typed", () => {
  assert.equal(withOutputExtension("holiday.MOV"), "holiday.MOV");
  assert.equal(withOutputExtension("holiday.MoV"), "holiday.MoV");
});

test("a name ending in some other extension still gains .mov", () => {
  assert.equal(withOutputExtension("holiday.mp4"), "holiday.mp4.mov");
});

test("surrounding whitespace is not part of the name", () => {
  assert.equal(withOutputExtension("  holiday  "), "holiday.mov");
});

test("a free name is reserved and its path resolves inside the folder", async () => {
  const fake = fakeFs();

  const check = await reserveOutputPath(FOLDER, "holiday", fake.fs);

  assert.ok(check.ok, JSON.stringify(check));
  assert.equal(check.name, "holiday.mov");
  assert.equal(check.path, path.join(FOLDER, "holiday.mov"));
  assert.equal(path.dirname(check.path), FOLDER);
  // The reservation is the point: the path is held before anyone merges into it.
  assert.deepEqual(fake.created, [check.path]);
  assert.equal(fake.files.get(check.path), "");
});

test("a name that already exists is rejected and the existing file is untouched", async () => {
  const taken = path.join(FOLDER, "holiday.mov");
  const fake = fakeFs({ [taken]: "an earlier merge" });

  const check = await reserveOutputPath(FOLDER, "holiday.mov", fake.fs);

  assert.ok(!check.ok, JSON.stringify(check));
  assert.equal(check.problem, "taken");
  assert.ok(check.message.includes("holiday.mov"), check.message);
  assert.equal(fake.files.get(taken), "an earlier merge");
  assert.deepEqual(fake.created, []);
});

test("existence is checked against the name with .mov appended, not as typed", async () => {
  const taken = path.join(FOLDER, "holiday.mov");
  const fake = fakeFs({ [taken]: "an earlier merge" });

  const check = await reserveOutputPath(FOLDER, "holiday", fake.fs);

  assert.ok(!check.ok, JSON.stringify(check));
  assert.equal(check.problem, "taken");
  assert.equal(fake.files.get(taken), "an earlier merge");
});

test("a name containing a path separator is rejected", async () => {
  const fake = fakeFs();

  for (const name of ["sub/holiday", "../holiday", "/tmp/holiday", "sub\\holiday", "sub/"]) {
    const check = await reserveOutputPath(FOLDER, name, fake.fs);
    assert.ok(!check.ok, `${name} should be rejected`);
    assert.equal(check.problem, "separator", name);
    assert.equal(check.message, SEPARATOR_MESSAGE);
  }

  assert.deepEqual(fake.created, [], "a rejected name reserves nothing");
  assert.equal(fake.files.size, 0);
});

test("an empty or whitespace-only name is rejected rather than silently defaulted", async () => {
  const fake = fakeFs();

  for (const name of ["", "   ", "\t"]) {
    const check = await reserveOutputPath(FOLDER, name, fake.fs);
    assert.ok(!check.ok, `${JSON.stringify(name)} should be rejected`);
    assert.equal(check.problem, "empty");
    assert.equal(check.message, EMPTY_NAME_MESSAGE);
  }

  assert.deepEqual(fake.created, []);
});

test("the reserved path never escapes the folder, whatever the name is", async () => {
  const fake = fakeFs();

  for (const name of ["..", ".", "...", "  spaced name  ", "holiday..mov"]) {
    const check = await reserveOutputPath(FOLDER, name, fake.fs);
    if (!check.ok) continue;
    assert.equal(path.dirname(check.path), FOLDER, `${name} -> ${check.path}`);
    assert.equal(path.basename(check.path), check.name, `${name} -> ${check.path}`);
  }
});

test("a folder that cannot be written to is reported rather than thrown", async () => {
  const check = await reserveOutputPath(FOLDER, "holiday", unwritableFs());

  assert.ok(!check.ok, JSON.stringify(check));
  assert.equal(check.problem, "unwritable");
  assert.ok(check.message.includes("EACCES"), check.message);
});

test("releasing a reservation gives the path back", async () => {
  const fake = fakeFs();
  const check = await reserveOutputPath(FOLDER, "holiday", fake.fs);
  assert.ok(check.ok);

  await releaseOutputPath(check.path, fake.fs);
  assert.equal(fake.files.has(check.path), false);

  // And the name is free again, which is what the release is for.
  const again = await reserveOutputPath(FOLDER, "holiday", fake.fs);
  assert.ok(again.ok, JSON.stringify(again));
});

test("the taken message names the file the user has to work around", () => {
  assert.ok(takenMessage("holiday.mov").includes("holiday.mov"));
});

test("integration: a real reservation holds the path against a second run", async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), "venera-naming-"));
  t.after(() => rm(folder, { recursive: true, force: true }));

  const first = await reserveOutputPath(folder, "holiday", nodeNamingFs);
  assert.ok(first.ok, JSON.stringify(first));
  assert.equal(await readFile(first.path, "utf8"), "", "the placeholder is empty");

  // The second run is the whole reason the placeholder exists: it must not be
  // told the name is free just because the first run has not merged yet.
  const second = await reserveOutputPath(folder, "holiday", nodeNamingFs);
  assert.ok(!second.ok, JSON.stringify(second));
  assert.equal(second.problem, "taken");

  await releaseOutputPath(first.path, nodeNamingFs);
  const third = await reserveOutputPath(folder, "holiday", nodeNamingFs);
  assert.ok(third.ok, JSON.stringify(third));
});

test("integration: a real reservation never truncates a file that is already there", async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), "venera-naming-"));
  t.after(() => rm(folder, { recursive: true, force: true }));

  const existing = path.join(folder, "holiday.mov");
  await writeFile(existing, "an earlier merge");

  const check = await reserveOutputPath(folder, "holiday.mov", nodeNamingFs);

  assert.ok(!check.ok, JSON.stringify(check));
  assert.equal(await readFile(existing, "utf8"), "an earlier merge");
});

test("integration: releasing a path that is already gone is not an error", async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), "venera-naming-"));
  t.after(() => rm(folder, { recursive: true, force: true }));

  await releaseOutputPath(path.join(folder, "never-existed.mov"), nodeNamingFs);
});
