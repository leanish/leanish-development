import { describe, expect, it } from "vitest";

import { defaultConfigPath, parseExternalDocs } from "../src/config.ts";

const SOURCE = { name: "widget-docs", type: "github-wiki", url: "https://github.com/leanish/widget/wiki", covers: ["/dev/widget"] };
const parse = (config: unknown) => parseExternalDocs(JSON.stringify(config), "agent.yaml", "/home/me");

it("is read from the user's configuration directory", () => {
  expect(defaultConfigPath("/home/me")).toBe("/home/me/.config/leanish/document-it/agent.yaml");
});

describe("a website", () => {
  const site = (url: string) => parse({ externalDocs: [{ ...SOURCE, type: "website", url }] });

  it.each(["https://widget.example", "https://widget.example/docs/", "https://widget.example:8443/docs"])("can be at %s", (url) => {
    expect(site(url)).toEqual([{ ...SOURCE, type: "website", url }]);
  });

  it.each(["http://widget.example/", "https://me:token@widget.example/", "https://widget.example/?v=1", "https://widget.example/#a", "https://127.0.0.1/", "https://0x7f.1/", "https://[::1]/", "widget.example"])("can't be at %s", (url) => {
    expect(() => site(url)).toThrow("url must be like https://docs.example.com/guide/");
  });
});

describe("parseExternalDocs", () => {
  it("reads each source, with its checkouts as absolute paths", () => {
    const text = `
externalDocs:
  - name: widget-docs
    type: github-wiki
    url: https://github.com/leanish/widget/wiki
    covers:
      - ~/dev/widget-server
      - /srv/widget-client/
`;
    expect(parseExternalDocs(text, "agent.yaml", "/home/me")).toEqual([{ ...SOURCE, covers: ["/home/me/dev/widget-server", "/srv/widget-client"] }]);
  });

  it.each([
    ["isn't YAML", "a: [", "isn't YAML"],
    ["is empty", "", "must have externalDocs"],
  ])("fails when the file %s", (_, text, error) => {
    expect(() => parseExternalDocs(text, "agent.yaml")).toThrow(error);
  });

  it.each([
    [{ externalDocs: [] }, "externalDocs must be a list with at least one entry"],
    [{ externalDocs: [SOURCE], model: "m" }, "unknown field(s): model"],
    [{ externalDocs: [SOURCE, SOURCE] }, "'widget-docs' twice"],
  ])("rejects %j", (config, error) => {
    expect(() => parse(config)).toThrow(error);
  });

  it.each([
    [{ type: "gitlab-wiki" }, 'type must be github-wiki or website; got "gitlab-wiki"'],
    [{ branch: "main" }, "unknown field(s): branch"],
    [{ name: undefined }, "name must be a non-empty string"],
    [{ name: " " }, "name must be a non-empty string"],
    [{ url: "http://github.com/leanish/widget/wiki" }, "url must be like"],
    [{ url: "https://github.com/leanish/widget" }, "url must be like"],
    [{ url: "https://example.com/leanish/widget/wiki" }, "url must be like"],
    [{ url: "https://me:token@github.com/leanish/widget/wiki" }, "url must be like"],
    [{ covers: undefined }, "covers must be a list"],
    [{ covers: [] }, "covers must be a list"],
    [{ covers: ["dev/widget"] }, "covers[0] must be an absolute path"],
    [{ covers: [1] }, "covers[0] must be a non-empty string"],
  ])("rejects a source with %j", (fields, error) => {
    expect(() => parse({ externalDocs: [{ ...SOURCE, ...fields }] })).toThrow(error);
  });
});
