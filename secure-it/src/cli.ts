#!/usr/bin/env node
/**
 * secure-it run|review <owner/repo> [--config <agent.yaml>]: `run` updates its
 * issues with what the supply-chain gate's full scan finds, and opens or updates PRs for the fixes it can
 * make. Malware is grouped and takes priority. Otherwise, routine fixes are batched and major fixes get separate PRs,
 * with coupled moves kept together; `review` goes over secure-it's open
 * PRs (see core/tool-runtime). Usually started by `core/tool-runtime/run.sh`.
 */
import { runToolCommand } from "@leanish/tool-runtime/command";

import { secureIt } from "./secure-it.ts";

process.exitCode = await runToolCommand(secureIt(), process.argv.slice(2));
