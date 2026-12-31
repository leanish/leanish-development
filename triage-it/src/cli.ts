#!/usr/bin/env node
import { triageIt } from "./triage-it.ts";

process.exitCode = await triageIt(process.argv.slice(2));
