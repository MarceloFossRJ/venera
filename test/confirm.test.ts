import assert from "node:assert/strict";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";

import {
  CONFIRM_HEADING,
  NAME_QUESTION,
  confirmOutput,
  renderPlan,
  unwritableFolderMessage,
  type ConfirmIo,
} from "../src/confirm.ts";
import { proposeOutputName, type NamingFs } from "../src/naming.ts";
import { createConfirmPrompt, createTextPrompt } from "../src/prompt.ts";
import type { ConfirmQuestion, TextQuestion } from "../src/prompt.ts";
import { CLIP_FOLDER, clips } from "./fixtures.ts";

const FOLDER = CLIP_FOLDER;

interface Recorded {
  readonly io: ConfirmIo;
  readonly written: string[];
  readonly names: TextQuestion[];
  readonly questions: ConfirmQuestion[];
  readonly files: Map<string, string>;
}

/**
 * Drives `confirmOutput` with a scripted list of typed names — `undefined`
 * standing for ctrl-c — and one answer to the confirmation, over a filesystem
 * that lives in a Map.
 */
function recording(options: {
  readonly typed: readonly (string | undefined)[];
  readonly accept: boolean;
  readonly existing?: Readonly<Record<string, string>>;
}): Recorded {
  const written: string[] = [];
  const names: TextQuestion[] = [];
  const questions: ConfirmQuestion[] = [];
  const files = new Map(Object.entries(options.existing ?? {}));
  const typed = [...options.typed];

  const fs: NamingFs = {
    createExclusive: async (target) => {
      if (files.has(target)) return false;
      files.set(target, "");
      return true;
    },
    remove: async (target) => {
      files.delete(target);
    },
  };

  return {
    written,
    names,
    questions,
    files,
    io: {
      write: (text) => {
        written.push(text);
      },
      text: async (question) => {
        names.push(question);
        assert.ok(names.length <= typed.length + 2, "the name prompt is looping");
        const [next] = typed.splice(0, 1);
        return next;
      },
      confirm: async (question) => {
        questions.push(question);
        return options.accept;
      },
      fs,
    },
  };
}

function writtenLines(recorded: Recorded): string[] {
  return recorded.written.join("").split("\n");
}

test("accepting the proposed name proceeds with a path inside the source folder", async () => {
  const selected = clips("IMG_0042.mov", "IMG_0043.mov");
  const proposal = proposeOutputName(selected);
  const recorded = recording({ typed: [proposal], accept: true });

  const result = await confirmOutput(selected, FOLDER, recorded.io);

  assert.ok(result.outcome === "proceed", JSON.stringify(result));
  assert.equal(result.outputPath, path.join(FOLDER, proposal));
  assert.deepEqual(result.clips, selected);
  assert.equal(result.reserved, true);
  // The path is held, so a second run cannot claim the same name.
  assert.equal(recorded.files.has(result.outputPath), true);
});

test("the plan shows the ordered clips, the folder, and the name to be used", async () => {
  const selected = clips("z.mov", "a.mov", "m.mov");
  const recorded = recording({ typed: ["holiday"], accept: true });

  await confirmOutput(selected, FOLDER, recorded.io);

  const lines = writtenLines(recorded);
  assert.ok(lines.includes(CONFIRM_HEADING), lines.join("\n"));
  // Tick order, numbered, never re-sorted by name.
  const heading = lines.indexOf(CONFIRM_HEADING);
  assert.deepEqual(lines.slice(heading + 1, heading + 4), ["  1. z.mov", "  2. a.mov", "  3. m.mov"]);
  assert.ok(lines.some((line) => line.includes(FOLDER)), lines.join("\n"));

  const [question] = recorded.questions;
  assert.ok(question !== undefined);
  assert.ok(question.message.includes(path.join(FOLDER, "holiday.mov")), question.message);
});

test("the name prompt starts from the proposal", async () => {
  const selected = clips("IMG_0042.mov", "IMG_0043.mov");
  const recorded = recording({ typed: ["holiday"], accept: true });

  await confirmOutput(selected, FOLDER, recorded.io);

  const [asked] = recorded.names;
  assert.ok(asked !== undefined);
  assert.equal(asked.message, NAME_QUESTION);
  assert.equal(asked.initialValue, proposeOutputName(selected));
  assert.equal(asked.error, undefined, "nothing has gone wrong yet");
});

test("declining the confirmation ends the run and writes nothing", async () => {
  const selected = clips("a.mov", "b.mov");
  const recorded = recording({ typed: ["holiday"], accept: false });

  const result = await confirmOutput(selected, FOLDER, recorded.io);

  assert.deepEqual(result, { outcome: "stop" });
  // The reservation is given back: declining leaves the folder as it was.
  assert.deepEqual([...recorded.files.keys()], []);
});

test("a name that is taken is rejected, re-prompted, and the existing file is untouched", async () => {
  const taken = path.join(FOLDER, "holiday.mov");
  const selected = clips("a.mov", "b.mov");
  const recorded = recording({
    typed: ["holiday", "holiday-2"],
    accept: true,
    existing: { [taken]: "an earlier merge" },
  });

  const result = await confirmOutput(selected, FOLDER, recorded.io);

  assert.ok(result.outcome === "proceed", JSON.stringify(result));
  assert.equal(result.outputPath, path.join(FOLDER, "holiday-2.mov"));
  assert.equal(recorded.files.get(taken), "an earlier merge");

  assert.equal(recorded.names.length, 2, "the name is asked for again");
  const second = recorded.names[1];
  assert.ok(second !== undefined);
  assert.ok(second.error !== undefined, "the second ask says what was wrong");
  assert.ok(second.error.includes("holiday.mov"), second.error);
  assert.equal(recorded.questions.length, 1, "the confirmation is only reached once");
});

test("a name containing a path separator is rejected and re-prompted", async () => {
  const selected = clips("a.mov", "b.mov");
  const recorded = recording({ typed: ["../elsewhere/holiday", "holiday"], accept: true });

  const result = await confirmOutput(selected, FOLDER, recorded.io);

  assert.ok(result.outcome === "proceed", JSON.stringify(result));
  assert.equal(result.outputPath, path.join(FOLDER, "holiday.mov"));
  assert.equal(path.dirname(result.outputPath), FOLDER);
  assert.deepEqual([...recorded.files.keys()], [result.outputPath], "nothing outside was created");
  assert.equal(recorded.names.length, 2);
});

test("an empty name is rejected and re-prompted rather than silently defaulted", async () => {
  const selected = clips("a.mov", "b.mov");
  const recorded = recording({ typed: ["", "   ", "holiday"], accept: true });

  const result = await confirmOutput(selected, FOLDER, recorded.io);

  assert.ok(result.outcome === "proceed", JSON.stringify(result));
  assert.equal(recorded.names.length, 3);
  assert.equal(result.outputPath, path.join(FOLDER, "holiday.mov"));
});

test("a name typed without an extension gains .mov", async () => {
  const selected = clips("a.mov", "b.mov");
  const recorded = recording({ typed: ["holiday"], accept: true });

  const result = await confirmOutput(selected, FOLDER, recorded.io);

  assert.ok(result.outcome === "proceed");
  assert.ok(result.outputPath.endsWith("holiday.mov"), result.outputPath);
});

test("cancelling the name prompt ends the run without asking to confirm", async () => {
  const selected = clips("a.mov", "b.mov");
  const recorded = recording({ typed: [undefined], accept: true });

  const result = await confirmOutput(selected, FOLDER, recorded.io);

  assert.deepEqual(result, { outcome: "stop" });
  assert.deepEqual(recorded.questions, [], "there is nothing to confirm");
  assert.deepEqual([...recorded.files.keys()], []);
});

test("a name carrying an escape sequence cannot redraw the confirmation plan", () => {
  // The plan is the order the user approves. A name holding ESC [ 2 A moves the
  // cursor up two lines, so the line after it overwrites the line before it:
  // the numbering on screen stops being the numbering that reaches ffmpeg.
  const escape = "\u001b";
  const selected = clips("first.mov", `second${escape}[2A.mov`, "third.mov");

  const rendered = renderPlan(selected, FOLDER);
  const lines = rendered.split("\n");

  assert.equal(rendered.includes(escape), false, JSON.stringify(rendered));

  // The ordinals still line up, one per clip, in order.
  const heading = lines.indexOf(CONFIRM_HEADING);
  assert.deepEqual(
    lines.slice(heading + 1, heading + 4).map((line) => line.trim().slice(0, 2)),
    ["1.", "2.", "3."],
  );
  const second = lines[heading + 2] ?? "";
  assert.ok(second.includes("\u{FFFD}"), second);
});

test("the plan renders the same way twice and touches nothing", () => {
  const selected = clips("a.mov", "b.mov");

  assert.equal(renderPlan(selected, FOLDER), renderPlan(selected, FOLDER));
  assert.ok(renderPlan(selected, FOLDER).includes("a.mov"));
});

test("ctrl-c at the confirmation is a decline, and the reservation is released", async () => {
  const selected = clips("a.mov", "b.mov");
  const input = new PassThrough();
  const output = new PassThrough();
  output.resume();

  const files = new Map<string, string>();
  const fs: NamingFs = {
    createExclusive: async (target) => {
      if (files.has(target)) return false;
      files.set(target, "");
      return true;
    },
    remove: async (target) => {
      files.delete(target);
    },
  };

  const pending = confirmOutput(selected, FOLDER, {
    write: () => {},
    text: async () => "holiday",
    confirm: createConfirmPrompt({ input, output }),
    fs,
  });

  // The real prompt, driven through streams instead of a terminal: \x03 is the
  // ctrl-c clack answers with its cancellation symbol.
  setTimeout(() => input.write("\x03"), 20);

  assert.deepEqual(await pending, { outcome: "stop" });
  assert.deepEqual([...files.keys()], [], "a cancelled run leaves no placeholder behind");
});

test("an unwritable folder ends the run instead of re-prompting forever", async () => {
  const selected = clips("a.mov", "b.mov");
  const asked: TextQuestion[] = [];

  await assert.rejects(
    confirmOutput(selected, FOLDER, {
      write: () => {},
      text: async (question) => {
        asked.push(question);
        assert.ok(asked.length < 5, "the name prompt is looping on an unfixable problem");
        return `attempt-${asked.length}`;
      },
      confirm: async () => {
        throw new Error("nothing can be confirmed when nothing can be written");
      },
      fs: {
        createExclusive: async () => {
          throw new Error("EACCES: permission denied");
        },
        remove: async () => {},
      },
    }),
    (error: unknown) =>
      error instanceof Error &&
      error.message === unwritableFolderMessage(FOLDER, "EACCES: permission denied"),
  );

  assert.equal(asked.length, 1, "a different name cannot fix a read-only folder");
});

test("a taken name still goes round the loop, because a different name fixes it", async () => {
  const taken = path.join(FOLDER, "holiday.mov");
  const selected = clips("a.mov", "b.mov");
  const recorded = recording({
    typed: ["holiday", "holiday-2"],
    accept: true,
    existing: { [taken]: "an earlier merge" },
  });

  const result = await confirmOutput(selected, FOLDER, recorded.io);

  assert.ok(result.outcome === "proceed", JSON.stringify(result));
  assert.equal(recorded.names.length, 2);
});

test("a confirmation that throws gives the reserved name back before rethrowing", async () => {
  const selected = clips("a.mov", "b.mov");
  const recorded = recording({ typed: ["holiday"], accept: true });
  const boom = new Error("the terminal went away");

  await assert.rejects(
    confirmOutput(selected, FOLDER, {
      ...recorded.io,
      confirm: async () => {
        // The reservation exists at this point; the throw must not strand it.
        assert.deepEqual([...recorded.files.keys()], [path.join(FOLDER, "holiday.mov")]);
        throw boom;
      },
    }),
    (error: unknown) => error === boom,
  );

  assert.deepEqual(
    [...recorded.files.keys()],
    [],
    "a placeholder left behind would block that filename for good",
  );
});

test("a release that fails while abandoning does not mask the original failure", async () => {
  const selected = clips("a.mov", "b.mov");
  const boom = new Error("the terminal went away");

  await assert.rejects(
    confirmOutput(selected, FOLDER, {
      write: () => {},
      text: async () => "holiday",
      confirm: async () => {
        throw boom;
      },
      fs: {
        createExclusive: async () => true,
        remove: async () => {
          throw new Error("and the disk went away too");
        },
      },
    }),
    (error: unknown) => error === boom,
  );
});

test("the real text prompt supplies the name the user types", async () => {
  const selected = clips("a.mov", "b.mov");
  const input = new PassThrough();
  const output = new PassThrough();
  output.resume();

  const files = new Map<string, string>();
  const fs: NamingFs = {
    createExclusive: async (target) => {
      if (files.has(target)) return false;
      files.set(target, "");
      return true;
    },
    remove: async (target) => {
      files.delete(target);
    },
  };

  const pending = confirmOutput(selected, FOLDER, {
    write: () => {},
    text: createTextPrompt({ input, output }),
    confirm: async () => true,
    fs,
  });

  setTimeout(() => input.write("holiday"), 20);
  setTimeout(() => input.write("\r"), 40);

  const result = await pending;
  assert.ok(result.outcome === "proceed", JSON.stringify(result));
  assert.ok(result.outputPath.endsWith("holiday.mov"), result.outputPath);
});

test("cancelling the real text prompt ends the run", async () => {
  const selected = clips("a.mov", "b.mov");
  const input = new PassThrough();
  const output = new PassThrough();
  output.resume();

  const pending = confirmOutput(selected, FOLDER, {
    write: () => {},
    text: createTextPrompt({ input, output }),
    confirm: async () => {
      throw new Error("a cancelled name must never reach the confirmation");
    },
    fs: {
      createExclusive: async () => true,
      remove: async () => {},
    },
  });

  setTimeout(() => input.write("\x03"), 20);

  assert.deepEqual(await pending, { outcome: "stop" });
});
