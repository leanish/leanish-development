import { spawnCapture } from "@leanish/agent-runtime/skill/spawn-capture";

const TIMEOUT_MS = 10 * 60 * 1000;
const MAX_OUTPUT_CHARS = 64 * 1024 * 1024;

/**
 * Runs a command without a shell, with `stdin` as its input, and resolves to what it printed. An undefined variable in `env` is removed. It never asks for a password: it fails instead. A signal
 * that ends this process ends the command first, so that it can't write in a directory that's being removed.
 */
export async function run(command: string, args: ReadonlyArray<string>, env: Readonly<Record<string, string | undefined>> = {}, stdin = ""): Promise<string> {
  const { responseText } = await spawnCapture({
    bin: command,
    args,
    stdin,
    cwd: process.cwd(),
    env: { GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", ...env },
    timeoutMs: TIMEOUT_MS,
    captureCapBytes: MAX_OUTPUT_CHARS,
    label: "triage-it",
  });
  // It keeps only the end of a longer output, without saying so.
  if (responseText.length >= MAX_OUTPUT_CHARS) throw new Error(`${command} printed too much to read`);
  return responseText;
}
