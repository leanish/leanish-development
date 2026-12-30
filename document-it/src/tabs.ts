/** Keeps what tells a page's tabs apart: as text, their labels end up together above all the panels, or are lost. */

interface Shape {
  readonly list: string;
  readonly tab: string;
  readonly panel: string;
}

// The last two, Material for MkDocs and VitePress, use no roles.
const SHAPES: ReadonlyArray<Shape> = [
  { list: "[role=tablist]", tab: "[role=tab]", panel: "[role=tabpanel]" },
  { list: ".tabbed-labels", tab: "label", panel: ".tabbed-block" },
  { list: ".vp-code-group > .tabs", tab: "label", panel: ".vp-code-group > .blocks > *" },
];

/** How far above its list a set's panels are looked for: a list further away is more likely another set's. */
const MAX_LEVELS = 5;

/**
 * Starts each panel in `content` with its tab's label. False when several panels side by side are left without one, so
 * nobody could tell which is for what.
 */
export function labelTabs(content: Element): boolean {
  const labels = new Map<Element, string>();
  // All of them are paired before any is written: a panel's new text could be read as part of another's label.
  const transferred: Element[] = [];
  for (const shape of SHAPES) {
    for (const list of all(content, shape.list)) {
      const tabs = all(list, shape.tab).filter((tab) => tab.closest(shape.list) === list);
      const pairs = paired(tabs, panelsOf(list, shape, content));
      for (const [panel, tab] of pairs) labels.set(panel, labelOf(tab));
      if (pairs.size > 0 && pairs.size === tabs.length) transferred.push(list);
    }
  }
  const panels = SHAPES.flatMap(({ panel }) => all(content, panel));
  const unlabelled = panels.filter((panel) => (labels.get(panel) ?? "") === "" && panel.textContent!.trim() !== "");
  for (const list of transferred) list.remove();
  for (const [panel, label] of labels) if (label !== "") panel.insertBefore(paragraph(label, panel.ownerDocument), panel.firstChild);
  return new Set(unlabelled.map((panel) => panel.parentElement)).size === unlabelled.length;
}

/** The panels of the set that `list` is for: side by side, in the nearest container that has any. */
function panelsOf(list: Element, { list: lists, panel }: Shape, content: Element): ReadonlyArray<Element> {
  // A set inside another's panel ends there.
  const limit = list.parentElement!.closest(panel) ?? content;
  let container = list;
  for (let level = 0; level < MAX_LEVELS && container !== limit; level++) {
    container = container.parentElement!;
    const first = container.querySelector(panel);
    if (first === null) continue;
    // With another list beside it, the panels could be either's.
    const others = all(container, lists).filter((other) => other !== list && (other.parentElement!.closest(panel) ?? content) === limit);
    return others.length > 0 ? [] : Array.from(first.parentElement!.children).filter((element) => element.matches(panel));
  }
  return [];
}

/** Each panel's tab: the one the page names, and otherwise the one in its place, if the page names none in another. */
function paired(tabs: ReadonlyArray<Element>, panels: ReadonlyArray<Element>): ReadonlyMap<Element, Element> {
  const named = panels.map((panel) => tabs.find((tab) => names(panel, "aria-labelledby", tab) || names(tab, "aria-controls", panel)));
  const inOrder = tabs.length === panels.length && named.every((tab, i) => tab === undefined || tab === tabs[i]);
  return new Map(panels.flatMap((panel, i) => {
    const tab = named[i] ?? (inOrder ? tabs[i] : undefined);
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
