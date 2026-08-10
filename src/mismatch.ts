/**
 * What venera says when a selection cannot be merged, and the offer it makes
 * instead: keep the largest group of clips that do match, or stop.
 *
 * The report is rendered by a pure function and the question is asked through
 * an injected prompt — `./prompt.ts` owns the terminal — so both answers, and
 * the mismatch text itself, are testable without one.
 *
 * Every word about a compared property comes from `./compat.ts`, so the report
 * says the same thing the comparison checked.
 */

import { ABSENT_VALUE_LABEL, PROPERTY_LABELS, formatProperty } from "./compat.ts";
import { displayName } from "./picker-render.ts";
import { createConfirmPrompt } from "./prompt.ts";

import type { ClipDifference, FrameRateWarning, IncompatibleReport } from "./compat.ts";
import type { ConfirmPrompt } from "./prompt.ts";
import type { ReadableClip } from "./types.ts";

/** The words a mismatch is reported with, so every caller says the same ones. */
export const MISMATCH_TITLE = "These clips do not all match, so they cannot be merged as one.";
export const NO_SUBSET_MESSAGE = "No two of these clips match, so there is nothing to merge.";
export const OUTLIERS_HEADING = "Leaving out:";
export const OFFER_HEADING = "Would merge, in the order you ticked them:";
export const WARNINGS_HEADING = "Uneven frame rates — these may not merge smoothly:";

/** Indents a clip line under its heading. */
export const INDENT = "  ";
/** Separates the properties one clip differs on. */
const PROPERTY_SEPARATOR = "; ";

/** Where the mismatch is reported, and how the offer is put. */
export interface MismatchIo {
  readonly write: (text: string) => void;
  readonly confirm: ConfirmPrompt;
}

/**
 * What the caller does next. `continue` carries the clips to go on with — in
 * tick order, all mutually compatible; `stop` means the run ends here, having
 * written nothing.
 */
export type MismatchResult =
  | {
      readonly outcome: "continue";
      /** In tick order, never empty. */
      readonly clips: readonly [ReadableClip, ...ReadableClip[]];
    }
  | { readonly outcome: "stop" };

/**
 * Reports the mismatch and, when a group of two or more clips matches, offers
 * it. Accepting continues with that group; declining — like a mismatch with no
 * group worth offering — ends the run.
 *
 * The report is written whichever way the answer goes: the user is told why
 * their selection could not be merged even when they decline the alternative.
 */
export async function resolveMismatch(
  report: IncompatibleReport,
  io: MismatchIo = terminalIo,
): Promise<MismatchResult> {
  io.write(`${renderMismatch(report)}\n`);

  if (report.kind === "no-subset") return { outcome: "stop" };

  const accepted = await io.confirm({
    message: offerMessage(report),
    // Enter must never silently drop a clip the user ticked on purpose.
    initialValue: false,
  });

  return accepted ? { outcome: "continue", clips: report.largestGroup.clips } : { outcome: "stop" };
}

/**
 * The whole mismatch as text: which clips fall outside the largest group, what
 * they differ on, and what would be merged instead. Values are shown in pairs —
 * the outlier's, then the group's — because "differs on frame rate" alone
 * leaves the reader guessing.
 */
export function renderMismatch(report: IncompatibleReport): string {
  const [baseline] = report.largestGroup.clips;
  const differenceLines = report.differences.map((difference) =>
    renderDifference(difference, baseline),
  );

  const sections: string[][] =
    report.kind === "subset"
      ? [
          [MISMATCH_TITLE],
          [OUTLIERS_HEADING, ...differenceLines],
          [OFFER_HEADING, ...report.largestGroup.clips.map(renderOfferedClip)],
        ]
      : [
          [NO_SUBSET_MESSAGE],
          [`Compared with ${displayName(baseline.filename)}:`, ...differenceLines],
        ];

  if (report.warnings.length > 0) sections.push([renderWarnings(report.warnings)]);

  return sections.map((lines) => lines.join("\n")).join("\n\n");
}

/**
 * The frame-rate warnings on their own, for the verdict that has no report to
 * carry them: a selection where every clip matches but one is variable-rate.
 * Both callers render through here, so the advice is worded the same whether
 * the merge went ahead or not. Empty when there is nothing to warn about.
 */
export function renderWarnings(warnings: readonly FrameRateWarning[]): string {
  if (warnings.length === 0) return "";
  return [WARNINGS_HEADING, ...warnings.map(renderWarning)].join("\n");
}

const terminalIo: MismatchIo = {
  write: (text) => {
    process.stdout.write(text);
  },
  confirm: createConfirmPrompt(),
};

/** `b.mov — frame rate 60/1, not 30/1`. */
function renderDifference(difference: ClipDifference, baseline: ReadableClip): string {
  const properties = difference.properties.map(
    (property) =>
      `${PROPERTY_LABELS[property]} ${formatProperty(difference.clip, property)}` +
      `, not ${formatProperty(baseline, property)}`,
  );

  return `${INDENT}${displayName(difference.clip.filename)} — ${properties.join(PROPERTY_SEPARATOR)}`;
}

/** `  1. a.mov`, numbered the way the picker numbered the ticks. */
function renderOfferedClip(clip: ReadableClip, index: number): string {
  return `${INDENT}${index + 1}. ${displayName(clip.filename)}`;
}

function renderWarning(warning: FrameRateWarning): string {
  const declared = warning.declared ?? ABSENT_VALUE_LABEL;
  const computed = warning.computed ?? ABSENT_VALUE_LABEL;
  return (
    `${INDENT}${displayName(warning.clip.filename)} — ${PROPERTY_LABELS.frameRate} ` +
    `${declared} declared, ${computed} measured`
  );
}

/**
 * The offer itself. Both counts are stated: how many clips survive matters as
 * much as how many are dropped, and a group is only ever offered when it holds
 * two or more.
 */
function offerMessage(report: IncompatibleReport): string {
  const kept = report.largestGroup.clips.length;
  return `Merge the ${kept} clips that match and leave ${report.differences.length} out?`;
}
