# venera

![Node](https://img.shields.io/badge/node-%3E%3D26-5FA04E)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6)
![License](https://img.shields.io/badge/license-AGPL--3.0-663366)

> A TypeScript CLI that merges a folder of `.mov` clips into a single file, losslessly.

A camera fills a folder with clips. Turning them into one watchable file means renaming them by
hand to keep them straight, concatenating in QuickTime, then re-saving through VLC — tedious
enough that it gets postponed while the footage piles up.

venera replaces that with one command. You tick the clips in the order you want them joined, it
tells you whether they can actually be joined, you confirm the name, and it copies them into one
file without re-encoding a single frame.

## Features

- **Tick order is merge order.** Clips are joined in the sequence you select them, not the order
  they happen to sit in the folder. No renaming files to control the outcome.
- **Lossless.** A stream copy, never a re-encode — the output carries the sources' exact
  resolution, codec, and quality.
- **Checks before it starts.** Eight stream properties are compared up front. If the clips can't be
  joined as one, venera says which clips differ on what and offers the largest group that matches.
- **Live progress.** A percentage and elapsed/total clock while ffmpeg runs.
- **Never overwrites.** The output name is claimed atomically; an existing file is never touched.
- **Safe to interrupt.** Ctrl-C, a killed terminal, or a failed merge leaves nothing behind.
- **No configuration.** No config file, no environment variables, no flags.

## Requirements

- **Node.js ≥ 26** — venera runs TypeScript directly via Node's built-in type stripping.
- **ffmpeg and ffprobe** on your `PATH`. Both are checked before a run starts:

  ```sh
  brew install ffmpeg          # macOS
  sudo apt install ffmpeg      # Debian/Ubuntu
  ```

- **An interactive terminal.** The picker needs a real TTY; it exits with an explanation rather
  than hanging when run through a pipe or a script.

## Install

venera isn't published to npm yet. Install it from source:

```sh
git clone git@github.com:MarceloFossRJ/venera.git
cd venera
npm install
npm run build
npm link          # puts `venera` on your PATH
```

To run it without building:

```sh
npm run dev -- merge
```

## Usage

```
venera — merge and convert video files

Usage:
  venera merge     Pick .mov clips in the current folder and merge them
  venera --help    Show this message
```

`cd` into the folder holding your clips and run `venera merge`. There are no flags and no
arguments — the folder you're standing in is the folder it works on.

The run goes: venera lists every `.mov` file in the folder and reads each one, you tick the clips
you want in the order you want them, venera checks that they can be joined, you give the output a
name and confirm, and the merge runs. Nothing is written to disk until you've said yes.

### Picker keys

| Key          | Action                                       |
| ------------ | -------------------------------------------- |
| `↑` / `↓`    | Move the cursor                              |
| `space`      | Tick or untick the clip under the cursor     |
| `enter`      | Merge the ticked clips                       |
| `esc`        | Cancel — nothing is written                  |

Every `.mov` in the folder is listed, including files venera itself produced (marked
`(venera output)`) and files that couldn't be read (marked `unreadable`, with the reason). Nothing
is filtered out: which clips belong together is your call, not venera's.

## How it works

1. **Scan** — lists the `.mov` files directly in the current folder, never recursing, sorted the
   way you read them (`clip2` before `clip10`). Each file is read with `ffprobe`, four at a time.
   A file that fails to probe is shown with its reason instead of aborting the scan.
2. **Pick** — the interactive picker. The tick order is recorded and becomes the merge order.
3. **Check** — the selected clips are compared on dimensions, orientation, video codec, pixel
   format, frame rate, audio codec, sample rate, and channel layout. All eight must match for a
   stream copy to be valid. When they don't, venera reports the differences and offers the largest
   matching subset; you can take it or stop. Clips whose declared frame rate doesn't match their
   actual average get a warning, not a rejection.
4. **Confirm** — the numbered clip list, the destination folder, and a name prompt defaulting to
   `<first-clip>-merged-<count>.mov`. The output always lands in the source folder, so a name is a
   name — paths are rejected. Then a final yes/no.
5. **Merge** — ffmpeg concatenates the clips with `-c copy`, reporting progress as
   `Merging  38%  0:03 / 0:08`.

### Guarantees

- **Nothing is re-encoded.** The clips were verified to share every property a stream copy needs,
  so the output inherits their resolution and encoding exactly.
- **Nothing is overwritten.** The output path is *claimed* with an exclusive create rather than
  merely checked, so two runs can't race onto the same name.
- **Nothing partial survives.** The merge writes to a hidden `.part` file beside the output and
  renames it into place only after ffmpeg exits cleanly. A failure, a crash, or an interrupt
  (`SIGINT`, `SIGTERM`, `SIGHUP`) removes the temp file and releases the reserved name — so
  closing your terminal mid-merge can't strand a multi-gigabyte hidden file.
- **Sources are read-only.** venera never modifies or deletes your clips.
- **Nothing runs unconfirmed.** There is no flag to skip the confirmation.
- **Filenames can't forge the approval list.** Control and formatting characters in filenames are
  replaced before display, so a crafted name can't redraw the list you're agreeing to.

### The ffmpeg commands

```sh
# reading each clip
ffprobe -v error -print_format json -show_streams -show_format <file>

# the merge
ffmpeg -hide_banner -nostdin -loglevel error \
  -f concat -safe 0 -i <list> \
  -c copy -movflags use_metadata_tags -metadata venera_output=1 \
  -progress pipe:1 -f mov -y <temp>
```

The `venera_output=1` tag is how venera recognizes its own past output in a later scan.

For anything deeper, read [`src/`](src/) — every module opens with a doc comment explaining what it
owns and why it's shaped the way it is.

## Exit codes

| Code | Meaning                                                                    |
| ---- | -------------------------------------------------------------------------- |
| `0`  | The merge finished — **or you chose not to merge**                         |
| `1`  | Something went wrong (missing ffmpeg, unreadable folder, failed merge)      |
| `130`| Interrupted with Ctrl-C                                                    |

Backing out is not an error. Ticking nothing, cancelling the picker, declining the subset offer,
and declining the confirmation all exit `0` — scripts wrapping venera shouldn't treat a change of
mind as a failure.

## Limitations

- `.mov` in, `.mov` out. Other containers aren't read or written yet.
- The current folder only — no recursion, no path arguments.
- No re-encoding, so clips that don't match can't be forced together.
- No trimming, transitions, or audio mixing. venera merges; it doesn't edit.
- No GUI, and no watch or unattended mode — every run confirms before acting, by design.

## Roadmap

Not yet built. See [`STRATEGY.md`](STRATEGY.md) for the reasoning behind the order.

- **v0.2** — delete the original clips after verifying the merge against them
- **v0.3** — accept any input video format
- **v0.4** — output to mkv, with the same verified reclamation of sources

## Development

```sh
npm install
npm run dev -- merge     # run from source
npm test                 # 193 tests
npm run typecheck        # tsc --noEmit
npm run build            # bundle to dist/cli.js
```

Tests use `node:test` and `node:assert/strict` — no framework, no runner config. Every module takes
its ffmpeg, filesystem, and terminal dependencies by injection, so the bulk of the suite covers the
full pipeline without spawning anything. The integration tests that do run real binaries skip
themselves when ffmpeg is absent, though a couple of preflight tests assert the binaries *are*
present, so a full green run still expects ffmpeg installed. [`test/fixtures/`](test/fixtures/)
holds recorded `ffprobe` payloads for the awkward cases: rotated clips, missing audio, variable
frame rates, NTSC fractional rates.

There is no linter. `npm run typecheck` is the static gate, and `tsconfig.json` is strict enough
to carry the weight (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, and friends).

Code comments reference requirement and decision IDs (`R1`–`R16`, `KTD1`–`KTD11`) defined in
[`docs/plans/2026-08-10-001-feat-merge-mov-clips-plan.md`](docs/plans/2026-08-10-001-feat-merge-mov-clips-plan.md).

## Contributing

[`STRATEGY.md`](STRATEGY.md) defines what venera is and isn't — worth reading before proposing a
feature, since a good chunk of the obvious ones are deliberate non-goals. Run `npm test` and
`npm run typecheck` before opening a PR.

## License

[AGPL-3.0](LICENSE)
