# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What venera is

A single-command TypeScript CLI: `venera merge` lists the `.mov` files in the current folder, lets
you tick them in merge order, checks they can be stream-copied together, and concatenates them with
ffmpeg `-c copy`. `README.md` documents the user-facing behavior; `STRATEGY.md` defines what venera
deliberately is *not* (no GUI, no watch mode, no editing, no input-selection memory) — read it
before adding a feature, because several obvious ones are stated non-goals.

## Commands

```sh
npm run dev -- merge     # run from source (needs a real TTY and .mov files in cwd)
npm test                 # 193 tests, node:test
npm run typecheck        # tsc --noEmit — the only static gate; there is no linter
npm run build            # tsup bundle to dist/cli.js
```

Single test file / single test:

```sh
node --test test/compat.test.ts
node --test --test-name-pattern "the largest group" test/compat.test.ts
```

Run `npm test` and `npm run typecheck` before any commit. A handful of integration tests spawn real
ffmpeg/ffprobe and `t.skip()` themselves when the binaries are absent — but the preflight tests
assert the binaries *are* present, so a fully green run expects ffmpeg installed.

## Language and module conventions

- **Node ≥26, TypeScript run directly** via Node's type stripping. There is no build step for dev or
  tests; `dist/` exists only for `npm link`.
- **Relative imports carry the `.ts` extension** (`./types.ts`) — `allowImportingTsExtensions` plus
  `rewriteRelativeImportExtensions`. Match this or the import will not resolve.
- **`erasableSyntaxOnly`**: no enums, no parameter properties, no namespaces. Union-of-literal types
  derived from a `const` array (`ROTATIONS`, `COMPARED_PROPERTIES`) are the idiom used instead.
- **`exactOptionalPropertyTypes` and `noUncheckedIndexedAccess` are load-bearing**, not incidental.
  Optional `ClipInfo` fields are genuinely *absent* when ffprobe did not report them — there are no
  sentinel values, because a missing codec must not compare equal to a real one.

## Architecture

`src/cli.ts` → `src/main.ts` (arg parsing, ffmpeg preflight) → `src/commands/merge.ts`, which owns
the order of the run and nothing else:

```
scan → pick → compat check → mismatch offer → confirm → merge
```

Each stage lives in its own module and is injected into `runMerge` through `MergeCommandIo`, so the
whole pipeline can be walked in tests without a terminal, a disk, or ffmpeg.

**Every module splits pure decision from impure wiring**, and this split is the main thing to
preserve when editing:

| Pure (no I/O, directly testable)                          | Impure wiring                       |
| --------------------------------------------------------- | ----------------------------------- |
| `picker-render.ts` — state, keypress transitions, the frame | `picker.ts` — `@clack/core` raw mode |
| `compat.ts` — the compatibility verdict and grouping        | `mismatch.ts` — reports and asks    |
| `naming.ts` — name validation and proposal                  | injected `NamingFs`                 |
| `merge.ts` arg/progress builders                            | injected `FfmpegSpawner`, `MergeFs` |

`prompt.ts` is the **only** module allowed to import `@clack/prompts`; everything needing an answer
takes a `ConfirmPrompt`/`TextPrompt`. Each injectable seam ships a real implementation beside its
interface (`nodeNamingFs`, `nodeMergeFs`, `nodeMergeDeps`, `processSignals`, `processIo`) so callers
default to the real thing and tests pass a fake.

**Every user-facing string is an exported constant** (`MISMATCH_TITLE`, `CANCELLED_MESSAGE`,
`PROPERTY_LABELS`, …). Tests assert against the constant, never a literal. Add new wording the same
way.

## Invariants that must survive any change

- **Tick order is merge order.** `PickerState.selection` is the only place that order lives. This is
  why the picker is hand-rendered rather than `MultiSelectPrompt` (whose `a`/`i` keys would rebuild
  the selection in list order) — see the doc comment in `picker.ts`.
- **Nothing is overwritten.** `reserveOutputPath` *takes* the name with an exclusive `wx` create
  rather than checking whether it is free; anything that stops early calls `releaseOutputPath`.
- **Nothing partial survives.** The merge writes a dot-prefixed `.part` file in the destination
  folder and renames it into place only on a clean ffmpeg exit; failure, throw, or SIGINT/SIGTERM/
  SIGHUP removes it and releases the name.
- **Backing out is not an error.** Ticking nothing, cancelling the picker, declining the subset
  offer, and declining the confirmation all exit `0`. `1` is a real failure, `130` is Ctrl-C.
- **Sources are read-only.** venera never modifies, moves, or deletes an input clip.
- **The compatibility key is coded dimensions + rotation**, never display dimensions — a half turn
  leaves display dims unchanged and a quarter turn makes differently coded clips look alike. All
  eight `COMPARED_PROPERTIES` must match for a stream copy to be valid.

## ffmpeg facts that silently break things

Documented at length in `src/merge.ts`'s header; the short version:

- `-safe 0` — the concat list lives outside the source folder, so entries are absolute paths.
- `-movflags use_metadata_tags` — without it the mov muxer drops the `venera_output=1` tag, and
  venera can no longer recognize its own past output. The tag constants are defined in `probe.ts`
  and imported by `merge.ts` so the read and write sides cannot drift.
- `out_time_ms` in `-progress` output is actually **microseconds**; only `out_time_us` is read.

## Tests

`node:test` + `node:assert/strict`, no framework or runner config. Build clip inputs with the shared
builders in `test/fixtures.ts` (`makeReadableClip`, etc.) rather than hand-rolling a `ClipInfo` — an
explicit `undefined` override removes a field, which is how "no audio" or "no duration" is
expressed. `test/fixtures/*.json` holds recorded ffprobe payloads for the awkward cases (rotated,
no audio, variable frame rate, NTSC fractional rates).

## Docs and comments

Every `src/` module opens with a doc comment saying what it owns and *why it is shaped that way* —
keep that up when adding modules. Comments cite requirement and decision IDs (`R1`–`R16`,
`KTD1`–`KTD11`) defined in `docs/plans/2026-08-10-001-feat-merge-mov-clips-plan.md`; check that file
before changing behavior a comment marks with an ID.

Commits follow Conventional Commits with a lowercase subject describing the value, not the
mechanics (e.g. `feat(compat): decide whether clips can be stream-copied together`).
