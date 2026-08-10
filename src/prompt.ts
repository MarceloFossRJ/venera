/**
 * The terminal-facing prompt seam: the shape of a question, the function that
 * answers one, and the real implementation backed by `@clack/prompts`.
 *
 * Every module that needs an answer takes a prompt rather than reaching for a
 * terminal, so callers — and tests — can answer without one. This is the module
 * allowed to import the prompt library; the pure render modules never do.
 */

import { confirm, isCancel, text } from "@clack/prompts";

import type { Readable, Writable } from "node:stream";

/** A yes-or-no question, and the answer pressing enter gives. */
export interface ConfirmQuestion {
  readonly message: string;
  readonly initialValue: boolean;
}

/**
 * Asks a yes-or-no question. Injected so a caller — or a test — can answer
 * without a terminal. A cancelled prompt is a `false`, never a `true`.
 */
export type ConfirmPrompt = (question: ConfirmQuestion) => Promise<boolean>;

/** A question answered with a line of text, and the line it starts from. */
export interface TextQuestion {
  readonly message: string;
  /** Pre-filled and editable; pressing enter accepts it as written. */
  readonly initialValue: string;
  /** Why the previous answer could not be used, shown above the field. */
  readonly error?: string;
}

/**
 * Asks for a line of text. `undefined` means cancelled, never "typed nothing":
 * an empty answer is something a caller may want to reject out loud, and a
 * cancellation is something it must never mistake for one.
 */
export type TextPrompt = (question: TextQuestion) => Promise<string | undefined>;

/** The streams a real prompt draws on. Defaults to the process's own. */
export interface PromptIo {
  readonly input: Readable;
  readonly output: Writable;
}

export const processIo: PromptIo = { input: process.stdin, output: process.stdout };

/** The real yes-or-no prompt, over `io`'s streams. */
export function createConfirmPrompt(io: PromptIo = processIo): ConfirmPrompt {
  return async (question) => {
    const answer = await confirm({
      message: question.message,
      initialValue: question.initialValue,
      input: io.input,
      output: io.output,
    });

    // Clack answers with its cancellation symbol when the user presses ctrl-c.
    // Only an explicit yes is a yes: a cancelled offer is a decline.
    return answer === true;
  };
}

/**
 * The real text prompt, over `io`'s streams. A previous attempt's error is
 * carried in the message rather than handed to clack's own `validate`, so that
 * one place — the caller — decides what a usable answer is.
 */
export function createTextPrompt(io: PromptIo = processIo): TextPrompt {
  return async (question) => {
    const answer = await text({
      message:
        question.error === undefined
          ? question.message
          : `${question.error}\n${question.message}`,
      initialValue: question.initialValue,
      input: io.input,
      output: io.output,
    });

    // The cancellation symbol is the one answer that is not a name.
    if (isCancel(answer)) return undefined;
    return answer;
  };
}
