#!/usr/bin/env node
import { gatherWebsite } from "./website.ts";
import { exportCommand } from "./write-export.ts";

process.exitCode = await exportCommand("document-it-export-site <https://docs.example.com/guide/> <directory>", gatherWebsite());
