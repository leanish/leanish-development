#!/usr/bin/env node
import { gatherWiki } from "./wiki.ts";
import { exportCommand } from "./write-export.ts";

process.exitCode = await exportCommand("document-it-export-wiki <https://github.com/owner/repo/wiki> <directory>", gatherWiki);
