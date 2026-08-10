import { runMerge } from "./commands/merge.ts";
import { findMissingBinaries, missingBinariesMessage } from "./preflight.ts";

export const USAGE = `venera — merge and convert video files

Usage:
  venera merge     Pick .mov clips in the current folder and merge them
  venera --help    Show this message
`;

export interface MainIo {
  out: (text: string) => void;
  err: (text: string) => void;
  cwd: () => string;
}

const defaultIo: MainIo = {
  out: (text) => void process.stdout.write(text),
  err: (text) => void process.stderr.write(text),
  cwd: () => process.cwd(),
};

/** Runs a venera invocation and resolves to its exit code. */
export async function main(
  argv: readonly string[],
  io: MainIo = defaultIo,
): Promise<number> {
  const [command] = argv;

  if (command === "--help" || command === "-h") {
    io.out(USAGE);
    return 0;
  }

  if (command === undefined) {
    io.err(USAGE);
    return 1;
  }

  if (command !== "merge") {
    io.err(`venera: unknown command '${command}'\n\n${USAGE}`);
    return 1;
  }

  const missing = findMissingBinaries();
  if (missing.length > 0) {
    io.err(`${missingBinariesMessage(missing)}\n`);
    return 1;
  }

  return await runMerge(io.cwd());
}
