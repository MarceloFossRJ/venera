![License](https://img.shields.io/badge/license-AGPL--3.0-663366)

# Venera

> A terminal app that merges a folder of video clips into a single file with ffmpeg.

A camera fills a folder with clips. Turning them into one watchable file means renaming them by
hand to keep them straight, concatenating in QuickTime, then re-saving through VLC. It is tedious
enough that it gets postponed while the footage piles up.

Venera replaces that with one screen. You tick the clips in the order you want them joined, choose
a resolution, confirm the output name, and press Run.

## Features

- **Tick order is merge order.** Clips are joined in the sequence you select them, not the order
  they sit in the folder. The "Selected files" panel shows exactly what will be joined, and in
  which order.
- **Lossless when you want it.** The `source` option copies the streams without re-encoding, so
  the output keeps the original resolution, codec and quality.
- **Resizing when you need it.** `1080p` and `720p` re-encode to H.264 at that height, keeping
  the aspect ratio.
- **Live progress.** A progress bar follows ffmpeg while the merge runs, and the app stays
  responsive.
- **Never overwrites.** An existing output file is refused before the merge starts, and ffmpeg
  itself is told never to overwrite.
- **Safe to quit.** Quitting during a merge stops ffmpeg and removes the partial output file.
- **Optional clean-up.** Venera can move the merged source clips to the system Trash, only after
  a successful merge.

## Requirements

- Python 3.14 and [uv](https://docs.astral.sh/uv/)
- `ffmpeg` and `ffprobe` on your `PATH` (on macOS: `brew install ffmpeg`)

## Installation

```sh
git clone https://github.com/MarceloFossRJ/venera.git
cd venera
uv tool install .
```

This installs the `venera` command. To run it from the repository without installing, use
`uv run venera` instead.

## Usage

Open a terminal in the folder that holds your clips and run:

```sh
venera
```

1. Tick the clips you want to merge in the left panel, in the order they should play. The right
   panel shows the selection in merge order.
2. The output name is filled in from the first clip you ticked, for example
   `clip001_merged.mov`. Change it if you like. The file is written to the same folder.
3. Choose a resolution (see below).
4. Optionally tick **delete source?** to move the merged clips to the Trash afterwards.
5. Press **Run**, or `r`.

To work in another folder, press **Change Folder**, or `f`.

### Keyboard shortcuts

| Key | Action |
|-----|--------|
| `r` | Run the merge |
| `f` | Change folder |
| `q` | Quit |

`r` and `f` are disabled while a merge is running, and they type normally while the filename box
has focus.

### Resolution options

| Option | What happens |
|--------|--------------|
| `1080p` (default) | Re-encodes to H.264 (CRF 18) with AAC audio, scaled to 1080 pixels high |
| `720p` | The same, scaled to 720 pixels high |
| `source` | Copies the streams as they are: fast and lossless |

A lossless `source` merge only works when the clips share the same codec, resolution and frame
rate, which is usually the case for clips from one camera. If ffmpeg cannot join them, choose
`1080p` or `720p` instead.

### Deleting source clips

With **delete source?** ticked, Venera moves the clips it merged to the system Trash once the
merge has finished successfully. Nothing is deleted if the merge fails or is cancelled. The
notification tells you how many clips were moved, and warns you about any that could not be.
Clips go to the Trash, not straight to deletion, so you can restore them.

## Command-line merge

The merge engine can also be used on its own, without the interface:

```sh
uv run python -m venera.media_transform clips/ -o merged.mov
uv run python -m venera.media_transform a.mov b.mov -r 1080p --crf 20 -o merged_1080p.mov
```

A folder argument takes all of its `.mov` files in name order. `-r` accepts `source` (the
default), `1080p`, `720p` or `4K`. Run with `--help` for all options.

## Logs

Venera writes a log to `~/.local/state/venera/venera.log`. When a merge fails, the full ffmpeg
error is recorded there.

## Development

```sh
uv sync --dev
uv run pre-commit install    # ruff check and format on every commit
uv run pytest                # the test suite
uv run ruff check . && uv run ruff format --check .
```

Tests that call the real ffmpeg are skipped when it is not installed. Tests never touch the real
Trash. GitHub Actions runs the linters and the test suite on every pull request.

## Planned

- Check before merging whether the clips can be joined losslessly, and say which clips differ.

## License

[GNU Affero General Public License v3.0](LICENSE)
