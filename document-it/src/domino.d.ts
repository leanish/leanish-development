/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// domino's own types name another module: https://github.com/mixmark-io/domino/blob/v2.3.0/lib/index.d.ts
declare module "@mixmark-io/domino" {
  export function createDocument(html: string): Document;
}
