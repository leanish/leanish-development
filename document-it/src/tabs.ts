/** Keeps what tells a page's tabs apart: as text, their labels end up together above all the panels, or are lost. */

interface Shape {
  /** What holds a list and its panels, where the markup says so. */
  readonly set?: string;
  readonly list: string;
  readonly tab: string;
  readonly panel: string;
}

// Those with a set, Docusaurus, Material for MkDocs and VitePress, name no tab's panel: they write both in the same order.
const SHAPES: ReadonlyArray<Shape> = [
  { set: ".theme-tabs-container, .tabs-container", list: "[role=tablist]", tab: "[role=tab]", panel: "[role=tabpanel]" },
  { list: "[role=tablist]", tab: "[role=tab]", panel: "[role=tabpanel]" },
  { set: ".tabbed-set", list: ".tabbed-labels", tab: "label", panel: ".tabbed-block" },
  { set: ".vp-code-group", list: ".vp-code-group > .tabs", tab: "label", panel: ".vp-code-group > .blocks > *" },
];

/**
 * Writes above each panel in `content` its tab's label. False when a page with several panels leaves one without its
 * own, so nobody could tell what it's for.
 */
export function labelTabs(content: Element): boolean {
  const lists: Array<{ readonly list: Element; readonly tabs: ReadonlyArray<Element>; readonly pairs: ReadonlyMap<Element, Element> }> = [];
  const claims = new Map<Element, Set<Element>>();
  for (const shape of SHAPES) {
    const panels = all(content, shape.panel);
    for (const list of all(content, shape.list)) {
      const tabs = all(list, shape.tab).filter((tab) => tab.closest(shape.list) === list);
      const pairs = paired(tabs, panels, panelsInOrder(list, shape, content));
      for (const [panel, tab] of pairs) claims.set(panel, (claims.get(panel) ?? new Set()).add(tab));
      lists.push({ list, tabs, pairs });
    }
  }
  // All of them are paired before any is written: a panel's new text could be read as part of another's label.
  const labels = new Map<Element, string>();
  for (const [panel, tabs] of claims) {
    const [tab] = tabs;
    const label = labelOf(tab!);
    // Inside a code block, a label would read as part of the code: those are left without one.
    if (tabs.size === 1 && label !== "" && panel.parentElement!.closest("pre") === null) labels.set(panel, label);
  }
  const told = SHAPES.every((shape) => {
    const filled = all(content, shape.panel).filter((panel) => panel.textContent!.trim() !== "" || panel.querySelector("img[src]") !== null);
    return filled.length < 2 || filled.every((panel) => labels.has(panel));
  });
  for (const { list, tabs, pairs } of lists) {
    const written = new Set([...pairs].filter(([panel]) => labels.has(panel)).map(([, tab]) => tab));
    if (tabs.length > 0 && written.size === tabs.length) list.remove();
  }
  for (const [panel, label] of labels) panel.parentElement!.insertBefore(paragraph(label, panel.ownerDocument), panel);
  return told;
}

/** The panels that go with `list`'s tabs by their place: only where its generator writes a set, and no other list is in it. */
function panelsInOrder(list: Element, { set, list: lists, panel }: Shape, content: Element): ReadonlyArray<Element> {
  const container = set === undefined ? null : list.closest(set);
  if (container === null) return [];
  // A set inside another's panel ends there.
  const around = (element: Element) => element.parentElement!.closest(panel) ?? content;
  const own = (selector: string) => all(container, selector).filter((element) => around(element) === around(list));
  return own(lists).length === 1 ? own(panel) : [];
}

/** Each panel's tab: the one the page names and, only where it contradicts nothing it names, the one in its place. */
function paired(tabs: ReadonlyArray<Element>, panels: ReadonlyArray<Element>, ordered: ReadonlyArray<Element>): ReadonlyMap<Element, Element> {
  const inOrder = tabs.length === ordered.length
    && ordered.every((panel, i) => tabs.every((tab, j) => i === j || !(names(panel, "aria-labelledby", tab) || names(tab, "aria-controls", panel))));
  return new Map(panels.flatMap((panel) => {
    const labelling = tabs.filter((tab) => names(panel, "aria-labelledby", tab));
    const named = labelling.length > 0 ? labelling : tabs.filter((tab) => names(tab, "aria-controls", panel));
    const tab = named.length === 1 ? named[0] : inOrder ? tabs[ordered.indexOf(panel)] : undefined;
    return tab === undefined ? [] : [[panel, tab] as const];
  }));
}

function names(element: Element, attribute: string, other: Element): boolean {
  return other.id !== "" && (element.getAttribute(attribute) ?? "").split(/\s+/).includes(other.id);
}

function labelOf(tab: Element): string {
  return (tab.textContent!.trim() || tab.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
}

function paragraph(label: string, document: Document): Element {
  const element = document.createElement("p");
  const strong = document.createElement("strong");
  strong.textContent = label;
  element.appendChild(strong);
  return element;
}

/** An array, because domino answers a lone class or tag with a collection that can't be iterated. */
function all(element: Element, selector: string): ReadonlyArray<Element> {
  return Array.from(element.querySelectorAll(selector));
}
