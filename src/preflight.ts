import { spawnSync } from "node:child_process";

export const REQUIRED_BINARIES = ["ffmpeg", "ffprobe"] as const;

/** Names of the required binaries that are not runnable on PATH. */
export function findMissingBinaries(
  binaries: readonly string[] = REQUIRED_BINARIES,
): string[] {
  return binaries.filter((binary) => {
    const probe = spawnSync(binary, ["-version"], { stdio: "ignore" });
    return probe.error !== undefined || probe.status !== 0;
  });
}

export function missingBinariesMessage(missing: readonly string[]): string {
  const list = missing.join(" and ");
  const plural = missing.length > 1 ? "them" : "it";
  return [
    `venera needs ${list} on your PATH, but could not run ${plural}.`,
    "",
    "On macOS:  brew install ffmpeg",
    "On Debian: sudo apt install ffmpeg",
  ].join("\n");
}
