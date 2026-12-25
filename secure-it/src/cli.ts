#!/usr/bin/env node
/**
 * secure-it run|review <owner/repo> [--config <agent.yaml>]: `run` fixes what
 * the supply-chain gate's full scan finds (all malware first and together; otherwise a
 * routine batch and one PR per major), and keeps the issues; `review` goes over secure-it's open
 * PRs (see core/tool-runtime). Usually started by `core/tool-runtime/run.sh`.
 */
import { runToolCommand } from "@leanish/tool-runtime/command";

import { secureIt } from "./secure-it.ts";

process.exitCode = await runToolCommand(secureIt(), process.argv.slice(2));
