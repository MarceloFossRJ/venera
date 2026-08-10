---
title: Merge Selected .mov Clips - Plan
type: feat
date: 2026-08-10
deepened: 2026-08-10
topic: merge-mov-clips
artifact_contract: ce-unified-plan/v1
artifact_readiness: implementation-ready
product_contract_source: ce-brainstorm
execution: code
---

# Merge Selected .mov Clips - Plan

## Goal Capsule

- **Objective:** Ship `venera merge` — pick `.mov` clips from the current folder in the terminal, in the order they should join, and get one merged `.mov` back in the same folder at the source resolution. This is the repository's first executable code, so it also establishes the TypeScript CLI scaffold.
- **Authority:** Requirements win on product behavior. Key Technical Decisions win on implementation mechanism within those requirements. `STRATEGY.md` owns the milestone ladder; the milestones after this one are not active scope.
- **Execution profile:** Greenfield — no existing code to preserve or migrate. The tool is built and installed locally; it is not published to a registry. `ffmpeg` and `ffprobe` are external system dependencies, invoked rather than bundled.
- **Stop conditions:** Stop and ask before changing any product behavior fixed by a requirement. Stop if a unit cannot be completed without contradicting a Key Technical Decision.
- **Tail ownership:** The executor owns branch and commit. No pull request is expected for this single-maintainer repository.
- **Open blockers:** None.

---

## Product Contract

### Summary

`venera merge`, run inside a folder of clips, lists the `.mov` files with the detail needed to tell them apart, and lets the user tick them in the order they should join. Before writing anything it verifies the selected clips can be joined without re-encoding, and refuses the merge if they cannot. The result is a single stream-copied `.mov` in the same folder, under a name the user confirms.

### Problem Frame

Every week or two a folder of camera clips needs a subset joined into one file. Today that means renaming clips by hand so they can be told apart, concatenating them in QuickTime, then re-saving through VLC. Ten or eleven files with long camera-generated names makes the naming step unavoidable — there is no way to keep track of which clip is which otherwise.

The cost is not the minutes. The chore is dull enough to postpone, and while it is postponed the unmerged source clips sit on disk consuming space. The problem is the deferral, not the work.

This is also the first executable command in a repository that currently has no source code, so it establishes the project's shape as well as this behavior.

### Key Decisions

- **Selection and ordering of input clips stay with the human on every run** (session-settled: user-directed — chosen over remembering input selection or watching the folder unattended: the tool never decides which clips belong together). Governs R1, R4.
- **Every run confirms before writing** (session-settled: user-directed — chosen over fire-and-forget execution: nothing lands on disk without an explicit yes). Governs R13.
- **Tick order carries the merge sequence.** Chosen over a separate reorder step and over always sorting by filename — selection stays on one screen, and camera filenames rarely match the intended order. Governs R4, R5.
- **A mismatched selection is blocked, not merged.** With stream copy the output would be broken rather than degraded, so proceeding buys nothing. Governs R7, R8.
- **The compatibility check covers the full stream-copy property set, not pixel dimensions alone.** One `ffprobe` call returns all of it, and clips matching on width and height can still fail to concatenate. Governs R6.
- **Prior venera outputs stay visible in the picker, labelled rather than hidden.** Filtering the list would let the tool decide what can be selected, against the decision above that input stays with the human. Governs R3.
- **The output name is confirmed inline, not prompted as its own step.** Chosen over a standalone naming prompt and over auto-naming with no override — the file arrives identifiable without an extra screen to skip past. Governs R11, R13.
- **Stream copy only; no re-encoding anywhere in this iteration.** Keeps merges lossless and fast, and re-encoding is the mechanism a later milestone needs for choosing an output resolution. Governs R10.
- **Output resolution and destination are inherited, not chosen.** This iteration narrows the v0.1 milestone in `STRATEGY.md`, which also allowed a user-defined resolution and folder. Governs R10.

### Requirements

**Selection and ordering**

- R1. `venera merge`, run with no arguments, lists every `.mov` file in the current working directory; subdirectories are not scanned.
- R2. Each listed file shows its filename, pixel dimensions, and duration, so clips can be told apart without opening them.
- R3. Files venera produced on an earlier run appear in the list labelled as venera output, which requires venera to recognize its own outputs.
- R4. Files are toggled individually, and the sequence in which they are toggled on is the merge order.
- R5. The merge order is visible while it is being built, and untoggling a file renumbers the remaining selections without disturbing their relative sequence.

**Compatibility check**

- R6. Before merging, venera compares across the selected clips every property that must match for a stream copy: coded pixel dimensions, recorded orientation, video codec, pixel format, frame rate, audio codec, sample rate, and channel layout.
- R7. When the selected clips do not all match, venera writes nothing and reports which clips differ and on which properties.
- R8. After reporting a mismatch, venera offers to continue with the largest group of mutually compatible clips, preserving their relative tick order; declining ends the run without writing.
- R9. When two groups of compatible clips are the same size, the group containing the earliest-ticked selected clip is the one offered.

**Output**

- R10. The merged file is written to the folder the command ran in, as `.mov`, with resolution and encoding inherited from the sources.
- R11. venera proposes an output filename that the user can accept or edit during confirmation.
- R12. venera never overwrites an existing file; if the chosen name is taken it asks for a different one.

**Confirmation and execution**

- R13. Before writing, venera shows the ordered clips together with the output name and location and waits for explicit confirmation; declining ends the run without writing.
- R14. Merge progress is visible while the merge runs.
- R15. A failed merge leaves no partial output file behind, and the error names what failed.
- R16. Source clips are never modified, moved, or deleted.

### Key Flows

```mermaid
flowchart TB
  A[venera merge, run in a folder] --> B[List .mov files with dimensions and duration]
  B --> C[User ticks clips in merge order]
  C --> D{Selected clips stream-copy compatible?}
  D -->|yes| E[Confirm ordered clips and output name]
  D -->|no| F[Report which clips differ and how]
  F --> G{Continue with the largest matching group?}
  G -->|no| H[End - nothing written]
  G -->|yes| E
  E -->|declined| H
  E -->|confirmed| I[Stream-copy merge with visible progress]
  I --> J[Merged .mov in the same folder]
```

- F1. Merge a compatible selection
  - **Trigger:** The user runs `venera merge` in a folder containing `.mov` clips.
  - **Steps:** venera lists the clips with their dimensions and duration; the user ticks clips in the order they should join; venera inspects the selection and finds every property matches; venera shows the ordered clips and a proposed output name; the user accepts or edits the name and confirms; venera stream-copies the clips into the new file with progress shown.
  - **Outcome:** One merged `.mov` in the same folder; every source clip untouched.
  - **Covered by:** R1, R2, R4, R5, R6, R10, R11, R13, R14, R16

- F2. Resolve a mismatched selection
  - **Trigger:** The compatibility check in F1 finds that the selected clips do not all match.
  - **Steps:** venera reports which clips differ and on which properties; venera offers the largest mutually compatible group, resolving a tie in favor of the group holding the earliest-ticked clip; the user accepts and continues into confirmation, or declines.
  - **Outcome:** Either a merge of the compatible subset, or a run that ends having written nothing.
  - **Covered by:** R7, R8, R9, R13

### Acceptance Examples

- AE1. Straight merge
  - **Covers R4, R6, R10, R13.**
  - **Given** a folder of clips that share every stream property, **when** three are ticked and the confirmation accepted, **then** a single `.mov` at the source resolution appears in that folder containing the clips in tick order.

- AE2. One clip differs
  - **Covers R7, R8.**
  - **Given** three ticked clips where one has different pixel dimensions, **when** the compatibility check runs, **then** venera reports the differing clip and its properties, writes nothing, and offers to merge the two that match.

- AE3. Mismatch offer declined
  - **Covers R8.**
  - **Given** the offer from AE2, **when** the user declines, **then** the run ends and no file is written.

- AE4. Two equal groups
  - **Covers R9.**
  - **Given** four ticked clips forming two compatible pairs, **when** the mismatch is reported, **then** the pair containing the earliest-ticked clip is the one offered.

- AE5. Name already taken
  - **Covers R12.**
  - **Given** a confirmed output name matching a file already in the folder, **when** the user confirms, **then** venera asks for a different name and the existing file is left intact.

- AE6. Merge fails partway
  - **Covers R15, R16.**
  - **Given** a merge that fails after it has begun writing, **when** the failure surfaces, **then** no partial output file remains and every source clip is unchanged.

### Success Criteria

- A merge that previously required renaming clips, QuickTime, and VLC completes in one command without leaving the terminal.
- No run produces a corrupted output file — an incompatible selection is refused rather than merged.
- Source clips survive every run, including failed ones.

### Scope Boundaries

Deferred to later milestones in `STRATEGY.md`:

- Deleting source clips after a verified merge (v0.2).
- Accepting input formats other than `.mov` (v0.3).
- Producing mkv output, and format conversion generally (v0.4).
- Choosing an output resolution or destination folder rather than inheriting both.

Outside this iteration for other reasons:

- Re-encoding to reconcile clips that do not match — it is the same mechanism the resolution-choice milestone needs, and building it here would pull that milestone forward.
- Remembered output conventions, which have nothing to remember while resolution and destination are inherited.
- Run-log instrumentation, and therefore the three `STRATEGY.md` metrics that depend on it.
- Pre-selecting every compatible clip so the user unticks rather than ticks — worth revisiting once there is evidence about how much of a folder typically belongs in one output.
- Any editing capability: trimming, transitions, audio mixing.

### Dependencies / Assumptions

- `ffmpeg` and `ffprobe` must be available on `PATH`. Both are present on the development machine at version 8.1.2, as are Node 26.1.0 and npm 12.0.1.
- The repository has no `package.json`, `tsconfig.json`, or source files, so this work also stands up the TypeScript project scaffold.
- Joining clips without re-encoding requires their codec parameters to match, which is the constraint behind blocking mismatched selections and checking the full property set. Mismatched clips copied anyway produce a file that plays the first clip and garbles the rest, with no error at merge time.
- Assumed: clips in a given folder generally come off one camera and so match or mismatch on all properties together, making the strict check pass in the ordinary case.
- Assumed: every `.mov` in the folder is readable by `ffprobe`; a file that is not is a failure case planning should handle, not a supported selection.

### Sources / Research

- `STRATEGY.md` — target problem, the machine-remembers/person-decides approach, the metric set, and the milestone ladder this iteration narrows.
- ffmpeg concat demuxer semantics — the stream-copy matching constraint behind the compatibility check.
- Repository state at `a7c4afe`: `.gitignore`, `LICENSE`, `README.md` only; no source, no build configuration.

---

## Planning Contract

**Product Contract preservation:** changed — R6 gained `recorded orientation` in its compared property set. Research showed camera `.mov` files carry a display matrix that a stream copy cannot reconcile, so two clips at the same pixel size but different orientations must not be treated as compatible. Every other requirement, flow, and acceptance example is unchanged.

### Key Technical Decisions

- KTD1. **Spawn the system `ffmpeg` and `ffprobe` binaries directly; add no wrapper dependency.** `fluent-ffmpeg` is archived read-only and no longer tracks current ffmpeg releases. Governs R6, R10, R14.
- KTD2. **Build the picker on a custom-rendered prompt rather than an off-the-shelf multi-select component.** Ready-made components either return selections in list order or cannot display the running order while it is built (session-settled: user-approved — chosen over an off-the-shelf multi-select without a live order display: the visible running order is what prevents a wrong-order redo). Governs R4, R5.
- KTD3. **Compare coded dimensions and rotation as two separate properties.** Concatenation applies the first clip's display matrix to the whole output, so clips recorded in different orientations play sideways after the first (session-settled: user-approved — chosen over comparing raw width and height alone: same-size clips in different orientations would otherwise merge into a partly sideways file). Rotation-applied display dimensions are shown in the picker but are never the comparison key: a half-turn leaves them unchanged, and a quarter-turn can make clips with different coded dimensions look identical. Governs R6.
- KTD4. **Compare the container-declared frame rate, and warn when it diverges from the computed average.** Divergence signals a variable-rate source, which concatenates unevenly even when the declared rates match. Governs R6.
- KTD5. **Recognize venera's own outputs from a metadata tag written into the output container, read back by the same probe call that reads dimensions.** (session-settled: user-approved — chosen over a filename convention or a sidecar record file: the tag survives renaming and forces no naming scheme on the user.) The mov muxer discards non-standard metadata keys unless `-movflags use_metadata_tags` is set, so that flag is part of the mechanism, not an optimization. Governs R3, R10.
- KTD6. **Write the merge to a temporary file in the destination folder and rename it into place only on success.** Chosen over writing to the final path and deleting on failure: a rename within one filesystem is atomic, so no partial output can survive a crash that never reaches cleanup. Governs R12, R15.
- KTD7. **Read merge progress from ffmpeg's dedicated progress stream rather than scraping its stderr.** The stderr format is not a stable contract; the progress stream emits parseable key-value lines. Governs R14.
- KTD8. **Run TypeScript directly in development and ship a bundled executable for installation.** Chosen over a plain compiler emit: Node 26 strips erasable types natively, but an installable command still needs a shebang and a single file, and a shebang is invalid in TypeScript source. Constrains the codebase to erasable syntax only — no enums, no namespaces-as-values, no experimental decorators.
- KTD9. **Use the Node built-in test runner and assertion library.** A small CLI does not need a test framework dependency for watch UX, mocking, or snapshots.
- KTD10. **Install locally rather than publishing to a registry.** The tool has one user; publishing would add release work with no consumer.
- KTD11. **Keep the picker's render a pure function of picker state.** It makes the ordering display — the highest-risk piece of UI in this plan — testable without driving a terminal. Governs R5.

### High-Level Technical Design

Modules and the data that flows between them. The run-time decision path, including the mismatch branch, is the flow diagram in the Product Contract; this one is the static shape.

```mermaid
flowchart TB
  CLI[cli entry, merge command] -->|cwd| SCAN[folder scan]
  SCAN -->|.mov paths| PROBE[probe]
  PROBE -->|ClipInfo per file| PICKER[ordered picker]
  PICKER -->|clips in tick order| COMPAT[compatibility grouping]
  COMPAT -->|compatible set, or groups| MISMATCH[mismatch report and subset offer]
  MISMATCH -->|accepted set| CONFIRM[confirmation and output naming]
  COMPAT -->|all match| CONFIRM
  CONFIRM -->|ordered paths, output name| MERGE[merge runner]
  MERGE -->|tagged .mov| OUT[(destination folder)]
```

`ClipInfo` is the record every downstream module reads. Each field maps to one probe output:

| Field | Probe source | Used by |
|---|---|---|
| `path`, `filename` | filesystem scan | picker, merge |
| `width`, `height` | video stream dimensions | compatibility |
| `rotation` | video stream display-matrix side data | compatibility (KTD3) |
| `displayWidth`, `displayHeight` | dimensions with rotation applied | picker only — never the compatibility key (KTD3) |
| `videoCodec`, `pixelFormat` | video stream | compatibility |
| `frameRate`, `averageFrameRate` | video stream declared and computed rates | compatibility (KTD4) |
| `audioCodec`, `sampleRate`, `channelLayout` | audio stream, absent when the clip has no audio | compatibility |
| `duration` | stream duration, falling back to container duration | picker |
| `isVeneraOutput` | container metadata tag | picker (R3) |
| `unreadable` | non-zero probe exit | picker, selection guard |

### Sequencing

U1 first — nothing runs without the scaffold. U2 then U3: U3's compatibility logic and its tests consume the `ClipInfo` record shape U2 defines. U4 needs U2's records to display. U5 needs both U3 and U4. U6 depends only on U4. U7 is last: it needs the confirmed set and name from U6.

### Sources & Research

- Toggle-order behavior of terminal multi-select components was verified against library source, not documentation. The widely-used checkbox prompt computes its answer by filtering the original choice list, which yields list order and would silently break R4; the component selected for KTD2 appends to its value array on toggle, which yields tick order.
- `fluent-ffmpeg` is archived and read-only, which is why KTD1 takes the direct-spawn path.
- Node's type stripping is stable in Node 26 for erasable syntax only — no enums, no namespaces-as-values, no experimental decorators. KTD8 depends on staying inside that subset for the development path.
- Probe field pitfalls behind KTD3 and KTD4: rotation lives in video-stream display-matrix side data while `width`/`height` stay unrotated; the declared and computed frame rates diverge on variable-rate sources; stream duration and container duration can differ, and stream duration can be absent.
- No open-source CLI combining interactive ordered selection with ffmpeg concatenation was found. The ordering interaction has no prior art to copy, which is the reason for KTD11.

---

## Implementation Units

### U1. Project scaffold and command entry point

- **Goal:** A runnable `venera` command with a `merge` subcommand, plus build, typecheck, and test wiring.
- **Requirements:** Enables every requirement; implements none directly.
- **Dependencies:** None.
- **Files:** `package.json`, `tsconfig.json`, `tsup.config.ts`, `src/cli.ts`, `src/commands/merge.ts`, `test/cli.test.ts`, `.gitignore`, `README.md`
- **Approach:**
  1. ESM package (`"type": "module"`) with `"engines": {"node": ">=26"}` and a `bin` entry mapping `venera` to the built file.
  2. Build with `tsup`, injecting the shebang through its banner option — a shebang written in TypeScript source is invalid syntax (KTD8).
  3. Scripts: `build`, `test`, `typecheck`, and a `dev` script that runs the TypeScript entry point directly.
  4. Parse arguments without a dependency; `merge` takes none.
  5. Preflight: verify `ffmpeg` and `ffprobe` resolve on `PATH` before doing any work, and exit with an actionable message naming both when either is missing.
- **Patterns to follow:** None exist in-repo; this unit establishes them.
- **Test scenarios:**
  - Invoking `merge` in a directory prints something and exits without throwing.
  - An unknown subcommand exits non-zero with a usage message.
  - Preflight with a `PATH` lacking `ffprobe` exits non-zero and names the missing binary.
- **Verification:** `npm run build` emits an executable with a shebang; the built command runs from a linked install.

### U2. Folder scan and clip probing

- **Goal:** List `.mov` files in the working directory and read each one into a `ClipInfo` record.
- **Requirements:** R1, R2, R3; supplies the data R6 compares.
- **Dependencies:** U1
- **Files:** `src/scan.ts`, `src/probe.ts`, `src/types.ts`, `test/probe.test.ts`, `test/fixtures/probe-*.json`
- **Approach:**
  1. Scan the working directory only, no recursion (R1).
  2. Spawn `ffprobe` per file requesting JSON stream and format output; parse into the `ClipInfo` shape in the Planning Contract table.
  3. Derive `displayWidth`/`displayHeight` by applying the display-matrix rotation to the stream dimensions (KTD3).
  4. Read the venera metadata tag into `isVeneraOutput` (KTD5).
  5. A non-zero probe exit marks the file `unreadable` and never aborts the scan.
- **Test scenarios:** These run against captured probe-output fixtures, not real media.
  - A landscape clip parses to matching stream and display dimensions.
  - A clip with 90-degree rotation parses to swapped display dimensions while stream dimensions stay unrotated.
  - A clip with no audio stream parses with absent audio fields rather than throwing.
  - Missing stream duration falls back to container duration.
  - Declared and computed frame rates that diverge are both retained.
  - A clip carrying the venera tag parses with `isVeneraOutput` true; an untagged clip parses false.
  - A probe failure yields an `unreadable` record and the scan still returns the other files.
  - A directory containing subdirectories with `.mov` files returns only the top-level files.
  - A directory with no `.mov` files returns an empty list, and the command reports that and exits without prompting.
  - Integration, requires ffprobe: probing a generated clip returns a record matching the values the clip was generated with.
- **Verification:** Every fixture parses to the expected record; no scan aborts on a bad file.

### U3. Compatibility comparison and grouping

- **Goal:** Decide whether a set of clips can be stream-copied together, and when it cannot, find the group to offer.
- **Requirements:** R6, R8, R9
- **Dependencies:** U2
- **Files:** `src/compat.ts`, `test/compat.test.ts`
- **Approach:**
  1. A pure function over an ordered `ClipInfo[]`, returning either a compatible verdict or the groups with the differing properties named per clip.
  2. Compatibility key: coded dimensions, rotation, video codec, pixel format, declared frame rate, audio codec, sample rate, channel layout (R6, KTD3). Display dimensions never enter the key.
  3. Group by that key; the offered group is the largest; on a tie, the group containing the earliest-ticked clip wins (R9).
  4. Frame-rate divergence from the computed average produces a warning, not an incompatibility (KTD4).
- **Test scenarios:**
  - Covers AE1. A uniform set returns compatible.
  - Covers AE2. One clip differing on display dimensions returns incompatible and names that clip and that property.
  - A clip differing only on video codec returns incompatible.
  - A clip differing only on pixel format returns incompatible.
  - Two clips at identical coded dimensions rotated 0 and 180 degrees return incompatible, even though their display dimensions are identical.
  - Two clips whose display dimensions match but whose coded dimensions are swapped — one landscape unrotated, one portrait rotated a quarter turn — return incompatible.
  - A clip with audio among clips without it returns incompatible.
  - Covers AE4. Two equal-sized groups offer the group holding the earliest-ticked clip.
  - Three groups of sizes 3, 2 and 1 offer the group of 3.
  - A set where every clip differs from every other yields no offerable group.
  - A single-clip set returns compatible.
  - A clip whose declared rate diverges from its computed average stays compatible and carries a warning.
- **Verification:** The grouping function is exercised by the scenarios above with no reliance on real media or a terminal.

### U4. Ordered multi-select picker

- **Goal:** An interactive picker that lists clips, tags venera outputs, and tracks and displays tick order as it is built.
- **Requirements:** R2, R3, R4, R5
- **Dependencies:** U2
- **Files:** `src/picker.ts`, `src/picker-render.ts`, `test/picker-render.test.ts`
- **Approach:**
  1. Custom-rendered prompt over the low-level prompt primitive; the ready-made component cannot show the running order (KTD2).
  2. Toggling on appends to the ordered selection; toggling off removes it and renumbers the rest without disturbing their relative sequence (R4, R5).
  3. Each row shows filename, display dimensions, and duration; venera outputs carry a label (R2, R3); unreadable clips render disabled and cannot be toggled.
  4. Long lists scroll within a fixed viewport rather than paging.
  5. The render is a pure function of picker state, kept in its own module so it is testable without a terminal (KTD11).
- **Test scenarios:** These target the render function and the selection reducer, not a live TTY.
  - An empty selection renders every row unticked with no ordinals.
  - Ticking three rows renders ordinals 1, 2, 3 in tick order, not list order.
  - Unticking the middle of three selections renumbers the remaining two to 1 and 2 and preserves their relative order.
  - Re-ticking a previously unticked clip places it last in the order.
  - A venera-tagged clip renders with its output label.
  - An unreadable clip renders disabled, and a toggle attempt on it leaves the selection unchanged.
  - A list longer than the viewport renders a scrolled window containing the cursor row.
  - Confirming with nothing ticked ends the run with a message and reaches no compatibility check.
  - Cancelling the picker ends the run without writing.
- **Verification:** Selection order returned by the picker equals tick order for every scenario above.

### U5. Mismatch reporting and subset offer

- **Goal:** When a selection cannot be merged, explain what differs and offer the largest compatible subset.
- **Requirements:** R7, R8, R9
- **Dependencies:** U3, U4
- **Files:** `src/mismatch.ts`, `test/mismatch.test.ts`
- **Approach:**
  1. Render the differing clips with the properties that differ, per the grouping result from U3.
  2. Offer the group U3 selected, preserving its members' relative tick order (R8).
  3. Accepting continues to confirmation with the subset; declining ends the run having written nothing (R8).
  4. When no group of two or more exists, report that and end without offering (boundary case).
- **Test scenarios:**
  - Covers AE2. A one-outlier selection reports the outlier and its differing property, and offers the remaining clips.
  - The offered subset preserves tick order rather than list order.
  - Covers AE3. Declining the offer ends the run and writes nothing.
  - A selection with no compatible pair reports that no subset can be merged and offers nothing.
  - A selection differing on several properties at once names each differing property.
- **Verification:** No path through this unit reaches the merge runner without a compatible set.

### U6. Confirmation and output naming

- **Goal:** Show the ordered clips with a proposed output name, let the name be edited, and never target an existing file.
- **Requirements:** R11, R12, R13
- **Dependencies:** U4
- **Files:** `src/confirm.ts`, `src/naming.ts`, `test/naming.test.ts`
- **Approach:**
  1. Propose a default name derived from the first clip's base name plus the clip count, so repeated merges from one folder stay distinguishable (R11).
  2. Present the ordered clips, the resolved output path, and the editable name together; accepting proceeds, declining ends the run without writing (R13).
  3. Reject a name that already exists in the destination and re-prompt (R12).
  4. Reject a name containing a path separator; the output goes in the source folder, not elsewhere.
  5. Append the `.mov` extension when the entered name omits it.
- **Test scenarios:**
  - The default name derives from the first clip and the count, and differs for a two-clip and a three-clip merge from the same folder.
  - Covers AE5. A name matching an existing file is rejected and re-prompted, and the existing file is untouched.
  - A name containing a path separator is rejected.
  - A name without an extension gains `.mov`; a name already ending in `.mov` is unchanged.
  - Declining the confirmation returns a no-write outcome.
- **Verification:** The naming function never returns a path that exists or escapes the source folder.

### U7. Merge execution

- **Goal:** Stream-copy the ordered clips into the confirmed output with visible progress, leaving no partial file and no modified source.
- **Requirements:** R10, R14, R15, R16
- **Dependencies:** U6
- **Files:** `src/merge.ts`, `test/merge.test.ts`
- **Approach:**
  1. Write a concat list file to a temporary directory, escaping each path for the list format.
  2. Spawn ffmpeg with `-f concat -safe 0` — the list file lives outside the source folder, so its entries are absolute, and the demuxer rejects absolute paths without that flag — plus stream copy, the venera metadata tag written with `-movflags use_metadata_tags` (KTD5), and the progress stream (KTD7).
  3. Write output to a temporary file in the destination folder, renaming it into place only on a zero exit (KTD6).
  4. Remove the temporary output on non-zero exit, on a thrown error, and on interrupt; restore no other state, since sources are only ever read (R15, R16).
  5. Surface progress from the parsed progress stream while the merge runs (R14).
- **Execution note:** The atomic-write and cleanup path is the part most likely to be wrong and least likely to be noticed. Write its failure and interrupt tests before the success path.
- **Test scenarios:**
  - Filenames containing spaces, single quotes, and non-ASCII characters are escaped correctly in the concat list.
  - Progress lines parse into a fraction of total duration; a malformed line is ignored rather than throwing.
  - Covers AE6. A non-zero ffmpeg exit removes the temporary file and leaves no output in the destination.
  - An interrupt during the merge removes the temporary file.
  - Covers AE1. A successful merge renames the temporary file to the confirmed name.
  - A single-clip selection produces a copy of that clip under the confirmed name, carrying the venera tag, with the source untouched.
  - Covers AE6. Source files are byte-identical after both a successful and a failed merge.
  - Integration, requires ffmpeg: merging two short generated clips produces a playable file whose duration is the sum of the inputs and which probes as a venera output.
- **Verification:** No test run leaves a stray temporary file in the destination folder.

---

## Verification Contract

| Gate | Command | Applies to |
|---|---|---|
| Unit and integration tests | `npm test` | All units |
| Type check | `npm run typecheck` | All units |
| Build | `npm run build` | U1, and any unit changing the entry point |
| Manual merge | Run the built command in a folder holding at least two real clips | U4, U6, U7 |

U1 creates these scripts; they do not exist yet. The integration scenario in U7 requires `ffmpeg` on `PATH` and generates its own short clips rather than depending on fixture media in the repository.

The manual merge is the only gate that exercises the interactive picker end to end. It passes when the ordering displayed while ticking matches the order in the finished file.

---

## Definition of Done

**Global**

- Every requirement R1 through R16 is satisfied, or explicitly deferred in Scope Boundaries.
- Every acceptance example AE1 through AE6 has at least one covering test.
- `npm test`, `npm run typecheck`, and `npm run build` all pass.
- A manual merge of at least two real clips produces a playable file, and the source clips are unchanged.
- A merge interrupted partway leaves no file in the destination folder.
- Code from approaches that were tried and abandoned is removed, not left in the diff.

**Per unit**

Each unit is done when its own Verification line holds and its test scenarios pass. A unit that cannot meet its verification without changing product behavior stops for a decision rather than adjusting the requirement.

---

## Risks & Dependencies

- **`ffmpeg` and `ffprobe` are external.** They are not bundled, so a machine without them cannot run venera. U1's preflight turns this into a clear message instead of a confusing failure mid-merge.
- **The metadata tag may not survive every writer or reader.** If the tag cannot be read back, outputs simply appear untagged in the picker. Degrade quietly rather than failing the merge — the tag serves a labeling nicety, not correctness.
- **The picker depends on a lower-level prompt API than the documented one.** Pin the dependency to an exact version; a minor release could move the primitive under it.
- **Variable-rate sources can pass the check and still concatenate unevenly.** KTD4's warning is the mitigation; it does not eliminate the case.
- **The rotation rule will reject merges that a naive tool would accept.** That is intended, but if it fires often in practice the resolution-choice milestone — which brings re-encoding — is the fix, not loosening the check.
