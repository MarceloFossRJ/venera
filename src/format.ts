/**
 * Shared display formatting.
 *
 * The clock layout is shared; the guards around it are not. A probed duration
 * can be missing and reads as unknown; a live progress counter is always a
 * number and only needs flooring. Each caller keeps its own guard and hands a
 * whole, non-negative count of seconds to the renderer below.
 */

/** Whole seconds as `m:ss`, or `h:mm:ss` once there is an hour to show. */
export function formatClock(wholeSeconds: number): string {
  const hours = Math.floor(wholeSeconds / 3600);
  const minutes = Math.floor((wholeSeconds % 3600) / 60);
  const rest = String(wholeSeconds % 60).padStart(2, "0");

  if (hours === 0) return `${minutes}:${rest}`;
  return `${hours}:${String(minutes).padStart(2, "0")}:${rest}`;
}
