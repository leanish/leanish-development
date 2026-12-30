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

interface TabSet {
  readonly panels: ReadonlyArray<Element>;
  /** Whether no other list could be theirs. */
  readonly alone: boolean;
  /** Whether a tab and a panel in the same place go together, as its generator writes them. */
  readonly ordered: boolean;
}

const NO_SET: TabSet = { panels: [], alone: false, ordered: false };

/**
 * Writes above each panel in `content` its tab's label. False when one of several panels of a set is left without its
 * own, so nobody could tell what it's for.
 */
export function labelTabs(content: Element): boolean {
  const labels = new Map<Element, string>();
  const groups: ReadonlyArray<Element>[] = [];
  // All of them are paired before any is written: a panel's new text could be read as part of another's label.
  const transferred: Element[] = [];
  for (const shape of SHAPES) {
    for (const list of all(content, shape.list)) {
      const tabs = all(list, shape.tab).filter((tab) => tab.closest(shape.list) === list);
      const set = setOf(list, shape, content);
      // Inside a code block, a label would read as part of the code: those are left without one.
      const pairs = new Map([...paired(tabs, set)].filter(([panel]) => panel.parentElement!.closest("pre") === null));
      for (const [panel, tab] of pairs) labels.set(panel, labelOf(tab));
      if (set.alone) groups.push(set.panels);
      if (tabs.length > 0 && new Set(pairs.values()).size === tabs.length && tabs.every((tab) => labelOf(tab) !== "")) transferred.push(list);
    }
    for (const parent of new Set(all(content, shape.panel).map((panel) => panel.parentElement!))) {
      groups.push(Array.from(parent.children).filter((element) => element.matches(shape.panel)));
    }
  }
  const told = groups.every((panels) => {
    const filled = panels.filter((panel) => panel.textContent!.trim() !== "" || panel.querySelector("img[src]") !== null);
    return filled.length < 2 || filled.every((panel) => (labels.get(panel) ?? "") !== "");
  });
  for (const list of transferred) list.remove();
  for (const [panel, label] of labels) if (label !== "") panel.parentElement!.insertBefore(paragraph(label, panel.ownerDocument), panel);
  return told;
}

/** The panels that `list` can be for: in its set or, if the markup names none, in the nearest container that has any. */
function setOf(list: Element, { set, list: lists, panel }: Shape, content: Element): TabSet {
  // A set inside another's panel ends there.
  const around = (element: Element) => element.parentElement!.closest(panel);
  const limit = around(list) ?? content;
  let container = set === undefined ? list.parentElement! : list.closest(set);
  while (set === undefined && container !== limit && container!.querySelector(panel) === null) container = container!.parentElement!;
  if (container === null) return NO_SET;
  const own = (selector: string) => all(container, selector).filter((element) => (around(element) ?? content) === limit);
  const alone = own(lists).length === 1;
  return { panels: own(panel), alone, ordered: alone && set !== undefined };
}

/** Each panel's tab: the one the page names and, only where it contradicts nothing it names, the one in its place. */
function paired(tabs: ReadonlyArray<Element>, { panels, ordered }: TabSet): ReadonlyMap<Element, Element> {
  const inOrder = ordered && tabs.length === panels.length
    && panels.every((panel, i) => tabs.every((tab, j) => i === j || !(names(panel, "aria-labelledby", tab) || names(tab, "aria-controls", panel))));
  return new Map(panels.flatMap((panel, i) => {
    const labelling = tabs.filter((tab) => names(panel, "aria-labelledby", tab));
    const named = labelling.length > 0 ? labelling : tabs.filter((tab) => names(tab, "aria-controls", panel));
    const tab = named.length === 1 ? named[0] : inOrder ? tabs[i] : undefined;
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
