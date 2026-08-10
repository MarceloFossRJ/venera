---
name: venera
last_updated: 2026-08-10
---

# venera Strategy

## Target problem

Every week or two, a folder of `.mov` clips needs a subset merged into a single file at a chosen
resolution and container, saved to a specific folder under a specific name. Today that means
renaming clips by hand to keep them straight, concatenating in QuickTime, then re-saving through
VLC — tedious enough that it gets postponed, and the unprocessed sources pile up eating disk space.

## Our approach

venera remembers output conventions — resolution, container, codec, destination — across runs and
confirms them before acting, while selection and ordering of input clips stays with the human every
time. The machine remembers; the person decides.

## Who it's for

**Primary:** Me — someone with a folder of `.mov` clips and a terminal open. Hiring venera to turn
the last couple of weeks of footage into one finished file without opening two GUI apps or
re-deciding settings that never change. Others are welcome to use it as-is, but the product is not
shaped around them.

## Key metrics

- **Unprocessed source bytes** — disk held by clips still awaiting a merge; checked with `du` on the working folders.
- **Time-to-done per run** — invocation to finished output file, prompts included; recorded in venera's run log.
- **Redo rate** — share of merges run a second time because the order or settings came out wrong; run log.
- **Zero-config runs** — share of runs where the remembered conventions were accepted unchanged; run log.

## Tracks

### Merge & convert pipeline

Orchestrating ffmpeg: concatenation, resolution and container targets, progress feedback, and
failure handling.

_Why it serves the approach:_ The load-bearing capability — remembered conventions are worthless if
the merge itself is unreliable.

### Selection & ordering

How clips get picked and sequenced in the terminal, in place of renaming files by hand to keep them
identifiable.

_Why it serves the approach:_ This is the half deliberately reserved for human judgment; it has to
be fast enough that keeping it manual isn't a tax.

### Convention memory & run log

Persisting output conventions, the confirm-before-acting step, and the run record behind three of
the four metrics.

_Why it serves the approach:_ The "machine remembers" half, and the only thing that makes the
approach measurable rather than assumed.

### Disk reclamation

Verifying the output against its sources — duration and stream integrity — then offering to remove
the originals.

_Why it serves the approach:_ Closes the loop on the actual pain. Deletion is only safe because
verification precedes it.

## Milestones

- **v0.1** — merge `.mov` clips into a single `.mov` at a user-defined resolution, output folder, and filename
- **v0.2** — delete the original clips after a verified merge
- **v0.3** — accept any input video format
- **v0.4** — output to mkv, with the same verified reclamation of sources

## Not working on

- **Fully unattended / watch mode** — every run confirms before acting
- **Input selection memory** — venera never decides which clips belong together
- **A GUI** — the point is escaping QuickTime and VLC, not rebuilding them
- **Editing** — no trimming, transitions, or audio mixing; venera merges and converts
