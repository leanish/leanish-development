import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { main } from "../src/cli.ts";
import { type SecurityCandidates, type SecurityFix, securityCandidates } from "../src/security-candidates.ts";

vi.mock("../src/security-candidates.ts", async (original) => ({ ...await original<object>(), securityCandidates: vi.fn() }));

const FIX: SecurityFix = {
  ecosystem: "Maven", name: "g:lib", from: "1.0", locations: [], targets: ["GHSA-a"], unfixable: [], malicious: false, severity: undefined, to: undefined, problem: "no version fixes it",
};
let repo: string;

beforeEach(async () => { repo = await mkdtemp(join(tmpdir(), "cli-candidates-")); });
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(repo, { recursive: true, force: true });
});

describe("supply-chain candidates --rule security", () => {
  async function run(found: Partial<SecurityCandidates>) {
    vi.mocked(securityCandidates).mockResolvedValue({ fixes: [], incomplete: [], gaps: [], osvScannerVersion: "2.6.0", ...found });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    let written = "";
    vi.spyOn(process.stdout, "write").mockImplementation((text) => { written += String(text); return true; });
    const code = await main(["candidates", "--rule", "security", "--head", "worktree", "--repo", repo], {});
    return { code, fixes: (JSON.parse(written) as SecurityCandidates).fixes, errors: errors.mock.calls.flat() };
  }

  it("exits 2 when a failed check left a fix undecided, and still writes every fix", async () => {
    const undecided = { ...FIX, problem: "g:lib@1.0's fix can't be decided: HTTP 429", undecided: true as const };
    const other = { ...FIX, name: "g:other" };
    expect(await run({ fixes: [undecided, other] })).toEqual({ code: 2, fixes: JSON.parse(JSON.stringify([undecided, other])), errors: [`✗ undecided fix: ${undecided.problem}`] });
  });

  it("exits 0 when the rules refuse a fix: that's an answer", async () => {
    expect(await run({ fixes: [FIX] })).toMatchObject({ code: 0, errors: [] });
  });

  it("exits 2 when the inventory is incomplete", async () => {
    expect(await run({ incomplete: [":app:runtime"] })).toMatchObject({ code: 2, errors: ["✗ incomplete inventory: :app:runtime"] });
  });
});
