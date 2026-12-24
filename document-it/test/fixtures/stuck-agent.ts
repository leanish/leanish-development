/** `stuck-agent.ts <wiki>`: copies the wiki, then runs an agent (`claude` on PATH), as an audit does. */
import { startRunReport } from "@leanish/agent-runtime/report/run-report";
import { spawnCapture } from "@leanish/agent-runtime/skill/spawn-capture";

import { withWiki } from "../../src/external-docs.ts";

const report = startRunReport({ stream: process.stderr });
try {
  await withWiki("docs", process.argv[2]!, ({ workingCopy: { path } }) =>
    spawnCapture({ bin: "claude", args: [], cwd: path, env: {}, timeoutMs: 60_000, captureCapBytes: 1024, label: "agent" }));
} catch (err) {
  await report.end({ status: "error", exitCode: 1, error: (err as Error).message });
}
