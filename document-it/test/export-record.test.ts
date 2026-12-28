import { describe, expect, it } from "vitest";

import { parseRecord } from "../src/export-record.ts";

const RECORD = { source: "Widget's help center", readAt: "2026-12-25T10:00:00.000Z", commit: "abcdef1", pages: [{ file: "guide/setup.md", address: "https://widget.example/setup" }, { file: "index.md" }], skipped: [{ page: "old.md", reason: "gone" }] };
const parse = (fields: object) => parseRecord({ ...RECORD, ...fields }, "document-it.json");

describe("parseRecord", () => {
  it("reads every field, and doesn't need a commit", () => {
    expect(parse({})).toEqual(RECORD);
    const { commit: _, ...withoutCommit } = RECORD;
    expect(parseRecord(withoutCommit, "document-it.json")).toEqual(withoutCommit);
    expect(parse({ readAt: "2026-12-25" })).toMatchObject({ readAt: "2026-12-25" });
  });

  it("leaves nothing in an address that Markdown could take as a link", () => {
    const { pages } = parse({ pages: [{ file: "a.md", address: "https://widget.example/a)[b](https://evil.example/<c>?d=[e]" }] });
    expect(pages[0]!.address).toBe("https://widget.example/a%29%5Bb%5D%28https://evil.example/%3Cc%3E?d=%5Be%5D");
  });

  it("keeps an address that has brackets of its own", () => {
    expect(parse({ pages: [{ file: "a.md", address: "https://[2606:4700::1111]/a[1]" }] }).pages[0]!.address).toBe("https://[2606:4700::1111]/a%5B1%5D");
  });

  it.each<readonly [object, string]>([
    [{ version: 1 }, "unknown field(s): version"],
    [{ source: "" }, "source must be a non-empty string"],
    [{ readAt: undefined }, "readAt must be a non-empty string"],
    [{ readAt: "yesterday" }, "readAt must be a date"],
    [{ readAt: "2026-13-45" }, "readAt must be a date"],
    [{ readAt: "2026-02-31" }, "readAt must be a date"],
    [{ readAt: "2026-02-31T10:00:00Z" }, "readAt must be a date"],
    [{ commit: "main" }, "commit must be a commit's hash"],
    [{ pages: [] }, "pages must be a list with at least one entry"],
    [{ pages: ["index.md"] }, "pages[0] must have file, address"],
    [{ pages: [{ file: "a.md" }, { file: "a.md" }] }, "pages has 'a.md' twice"],
    [{ pages: [{ file: "a.md", title: "A" }] }, "pages[0]: unknown field(s): title"],
    ...["/etc/hosts", "../a.md", "a/../../b.md", "./a.md", "a//b.md", "a/"].map((file) => [{ pages: [{ file }] }, "must be a path inside the export"] as const),
    ...["http://widget.example/", "https://me:token@widget.example/", "javascript:alert(1)", "setup"].map((address) => [{ pages: [{ file: "a.md", address }] }, "must be an https address"] as const),
    [{ skipped: undefined }, "skipped must be a list"],
    [{ skipped: [{ page: "a.md" }] }, "skipped[0]: reason must be a non-empty string"],
  ])("rejects %j", (fields, error) => {
    expect(() => parse(fields)).toThrow(error);
  });
});
