![License](https://img.shields.io/badge/license-AGPL--3.0-663366)

# Venera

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

