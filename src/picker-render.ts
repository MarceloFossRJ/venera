/**
 * The picker's pure core: its state, the transitions a keypress makes, and the
 * frame those produce. Nothing here touches a terminal, so the one thing that
 * has to be right — that the numbers on screen are the order the clips were
 * ticked in, and stay right as clips are unticked — is testable directly.
 *
 * `src/picker.ts` owns the wiring; this module owns what the screen says.
 */

import type { ClipInfo, ReadableClip } from "./types.ts";
import { formatClock } from "./format.ts";

/** The words the picker is rendered with, so every caller says the same ones. */
export const PICKER_TITLE = "Pick clips to merge — they merge in the order you tick them";
export const KEY_HINT = "up/down move | space tick | enter merge | esc cancel";
export const VENERA_OUTPUT_LABEL = "(venera output)";
export const UNREADABLE_LABEL = "unreadable";
export const UNKNOWN_DURATION = "--:--";
export const EMPTY_LIST_MESSAGE = "No .mov files in this folder.";

/** Marks the row the cursor is on; unmarked rows are indented to match. */
export const CURSOR_MARKER = "> ";
const NO_CURSOR = "  ";

/** Shown in the box of a row that cannot be ticked. */
const DISABLED_BOX = "-";
const ELLIPSIS = "…";
const GAP = "  ";

/** A filename never shrinks below this, however narrow the terminal is. */
const MIN_FILENAME_WIDTH = 12;
/** Title, position line and hint line, plus one row of breathing space. */
const CHROME_LINES = 4;
const MIN_VIEWPORT_HEIGHT = 3;

/** How much of the terminal the picker may use. */
export interface PickerLayout {
  readonly columns: number;
  readonly viewportHeight: number;
}

/**
 * Everything the picker knows. `selection` holds clip paths in the order they
 * were ticked — it is the merge order, and the only place that order lives.
 */
export interface PickerState {
  readonly clips: readonly ClipInfo[];
  /** Index into `clips`. It may rest on an unreadable clip, to read its reason. */
  readonly cursor: number;
  /** Ticked clip paths, earliest tick first. */
  readonly selection: readonly string[];
  /** Index of the first clip the viewport shows. */
  readonly viewportTop: number;
  readonly viewportHeight: number;
  readonly columns: number;
}

/** What the picker hands back. The three outcomes are mutually exclusive. */
export type PickerResult =
  | {
      readonly outcome: "selected";
      /** In tick order, never empty, never an unreadable clip. */
      readonly clips: readonly [ReadableClip, ...ReadableClip[]];
    }
  | { readonly outcome: "empty" }
  | { readonly outcome: "cancelled" };

export function createPickerState(
  clips: readonly ClipInfo[],
  layout: PickerLayout,
): PickerState {
  return {
    clips,
    cursor: 0,
    selection: [],
    viewportTop: 0,
    viewportHeight: Math.max(1, layout.viewportHeight),
    columns: layout.columns,
  };
}

/** Re-lays the picker out after a terminal resize, keeping cursor and ticks. */
export function withLayout(state: PickerState, layout: PickerLayout): PickerState {
  return scrollToCursor({
    ...state,
    viewportHeight: Math.max(1, layout.viewportHeight),
    columns: layout.columns,
  });
}

/** Moves the cursor by `delta` rows, wrapping at both ends. */
export function moveCursor(state: PickerState, delta: number): PickerState {
  const count = state.clips.length;
  if (count === 0) return state;

  const cursor = (((state.cursor + delta) % count) + count) % count;
  return scrollToCursor({ ...state, cursor });
}

/**
 * Ticks the clip under the cursor, or unticks it. A tick appends, so the
 * selection is always in tick order; an untick only removes, so the clips
 * either side of it keep their relative order and simply renumber.
 */
export function toggleAtCursor(state: PickerState): PickerState {
  const clip = state.clips[state.cursor];
  if (clip === undefined || clip.unreadable) return state;

  const selection = state.selection.includes(clip.path)
    ? state.selection.filter((path) => path !== clip.path)
    : [...state.selection, clip.path];

  return { ...state, selection };
}

/** The ticked clips, in tick order. */
export function selectedClips(state: PickerState): ReadableClip[] {
  const byPath = new Map<string, ReadableClip>();
  for (const clip of state.clips) {
    if (!clip.unreadable) byPath.set(clip.path, clip);
  }

  return state.selection.flatMap((path) => {
    const clip = byPath.get(path);
    return clip === undefined ? [] : [clip];
  });
}

/** The outcome of pressing enter: the ticked clips, or nothing ticked. */
export function confirmSelection(state: PickerState): PickerResult {
  const clips = selectedClips(state);
  const [first, ...rest] = clips;
  if (first === undefined) return { outcome: "empty" };
  return { outcome: "selected", clips: [first, ...rest] };
}

/** The outcome of pressing escape. */
export function cancelSelection(): PickerResult {
  return { outcome: "cancelled" };
}

/**
 * How many clip rows fit in a terminal `rows` tall, leaving room for the
 * picker's own lines. Never smaller than a usable window, even on a tiny
 * terminal: the position line says what is off screen.
 */
export function viewportHeightFor(rows: number, clipCount: number): number {
  const available = Math.max(MIN_VIEWPORT_HEIGHT, rows - CHROME_LINES);
  return Math.max(MIN_VIEWPORT_HEIGHT, Math.min(available, clipCount));
}

/** The whole frame: title, the visible rows, where we are, and the keys. */
export function renderPicker(state: PickerState): string {
  if (state.clips.length === 0) {
    return [PICKER_TITLE, "", EMPTY_LIST_MESSAGE].map(clampLine(state.columns)).join("\n");
  }

  const nameWidth = filenameWidth(state);
  const [top, end] = visibleRange(state);
  const ordinalWidth = String(state.clips.length).length;

  const rows = state.clips
    .slice(top, end)
    .map((clip, offset) => renderRow(state, clip, top + offset, nameWidth, ordinalWidth));

  return [PICKER_TITLE, ...rows, positionLine(state), KEY_HINT]
    .map(clampLine(state.columns))
    .join("\n");
}

/**
 * `text` with every control and format character replaced by U+FFFD.
 *
 * Filenames reach the terminal verbatim, and a name carrying an ESC sequence
 * emits cursor movement of its own: printed in the confirmation plan, later
 * lines overwrite earlier ones, so the user approves a plausible numbered order
 * and a different one reaches ffmpeg. Bidi overrides and zero-width characters
 * reorder or hide text the same way without any escape at all.
 *
 * Replaced rather than refused — a cosmetic name must never block a merge — and
 * one character for one, so a column sized from the raw name still lines up.
 * The concat list keeps the real path untouched; this is display only.
 */
export function displayName(text: string): string {
  return text.replaceAll(CONTROL_CHARACTERS, REPLACEMENT_CHARACTER);
}

const CONTROL_CHARACTERS = /[\p{Cc}\p{Cf}]/gu;
const REPLACEMENT_CHARACTER = "\u{FFFD}";

/** Seconds as `m:ss`, or `h:mm:ss` past an hour. Absent reads as unknown. */
export function formatDuration(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return UNKNOWN_DURATION;
  }

  return formatClock(Math.round(seconds));
}

/**
 * `text` shortened to `width` from the middle. Camera filenames differ at both
 * ends — a shared prefix, then the counter that identifies the clip — so a tail
 * cut would leave a column of rows nobody can tell apart.
 */
export function truncateMiddle(text: string, width: number): string {
  if (text.length <= width) return text;
  if (width <= ELLIPSIS.length) return text.slice(0, Math.max(0, width));

  const keep = width - ELLIPSIS.length;
  const head = Math.ceil(keep / 2);
  const tail = keep - head;
  return `${text.slice(0, head)}${ELLIPSIS}${tail === 0 ? "" : text.slice(-tail)}`;
}

/** `[top, end)` of the clips the viewport shows. */
function visibleRange(state: PickerState): [number, number] {
  const top = Math.max(0, Math.min(state.viewportTop, state.clips.length - state.viewportHeight));
  return [top, Math.min(state.clips.length, top + state.viewportHeight)];
}

/** Scrolls the smallest amount that brings the cursor back into view. */
function scrollToCursor(state: PickerState): PickerState {
  const maxTop = Math.max(0, state.clips.length - state.viewportHeight);
  const top = Math.min(state.viewportTop, maxTop);

  if (state.cursor < top) return { ...state, viewportTop: state.cursor };
  if (state.cursor >= top + state.viewportHeight) {
    return { ...state, viewportTop: state.cursor - state.viewportHeight + 1 };
  }
  return { ...state, viewportTop: top };
}

function renderRow(
  state: PickerState,
  clip: ClipInfo,
  index: number,
  nameWidth: number,
  ordinalWidth: number,
): string {
  const marker = index === state.cursor ? CURSOR_MARKER : NO_CURSOR;
  const box = `[${boxContent(state, clip, ordinalWidth)}]`;
  const name = displayName(truncateMiddle(clip.filename, nameWidth)).padEnd(nameWidth);

  return `${marker}${box} ${name}${GAP}${clipDetails(clip)}`.trimEnd();
}

/** The tick number, blank for an unticked clip, a dash for one that cannot tick. */
function boxContent(state: PickerState, clip: ClipInfo, ordinalWidth: number): string {
  if (clip.unreadable) return DISABLED_BOX.padStart(ordinalWidth);

  const position = state.selection.indexOf(clip.path);
  return (position === -1 ? "" : String(position + 1)).padStart(ordinalWidth);
}

/**
 * What a row says about its clip. Display dimensions, never the coded ones:
 * this is the picture the user recognizes, not the compatibility key.
 */
function clipDetails(clip: ClipInfo): string {
  // The reason quotes ffprobe's stderr, which quotes the filename back.
  if (clip.unreadable) return `${UNREADABLE_LABEL}: ${displayName(clip.reason)}`;

  const parts = [
    `${clip.displayWidth}x${clip.displayHeight}`,
    formatDuration(clip.duration),
  ];
  if (clip.isVeneraOutput) parts.push(VENERA_OUTPUT_LABEL);
  return parts.join(GAP);
}

/**
 * One filename column for every row, so the detail columns line up. It is
 * sized from the readable rows only: a single verbose failure reason must not
 * squeeze the names of every other clip.
 */
function filenameWidth(state: PickerState): number {
  const longestName = Math.max(...state.clips.map((clip) => clip.filename.length));
  const longestDetails = Math.max(
    0,
    ...state.clips.filter((clip) => !clip.unreadable).map((clip) => clipDetails(clip).length),
  );

  const ordinalWidth = String(state.clips.length).length;
  const fixed = CURSOR_MARKER.length + ordinalWidth + 3 + GAP.length + longestDetails;
  const available = state.columns - fixed;

  return Math.max(MIN_FILENAME_WIDTH, Math.min(longestName, available));
}

/** Where the viewport sits in the list, and how much is ticked. */
function positionLine(state: PickerState): string {
  const [top, end] = visibleRange(state);
  return `Showing ${top + 1}-${end} of ${state.clips.length} | ${state.selection.length} ticked`;
}

/**
 * Cuts a line to the terminal width. The prompt hard-wraps anything wider,
 * which would fold one clip across two rows and misalign every row under it.
 */
function clampLine(columns: number): (line: string) => string {
  return (line) => {
    if (line.length <= columns) return line;
    if (columns <= ELLIPSIS.length) return line.slice(0, Math.max(0, columns));
    return `${line.slice(0, columns - ELLIPSIS.length)}${ELLIPSIS}`;
  };
}
