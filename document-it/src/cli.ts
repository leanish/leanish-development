#!/usr/bin/env node
import { documentIt } from "./document-it.ts";

process.exitCode = await documentIt(process.argv.slice(2));
