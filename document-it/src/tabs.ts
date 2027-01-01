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
  { set: ".theme-tabs-container, .tabs-container", list: ":is(.theme-tabs-container, .tabs-container) > ul[role=tablist]", tab: "li[role=tab]", panel: "[role=tabpanel]" },
  { list: "[role=tablist]", tab: "[role=tab]", panel: "[role=tabpanel]" },
  { set: ".tabbed-set", list: ".tabbed-labels", tab: "label", panel: ".tabbed-block" },
  { set: ".vp-code-group", list: ".vp-code-group > .tabs", tab: "label", panel: ".vp-code-group > .blocks > *" },
];

const ANY_PANEL = SHAPES.map(({ panel }) => panel).join(", ");

/**
 * Quotes each panel in `content` under its tab's label, so that where it ends can be told too. False when a panel
 * that could be one of several is left without its own, so nobody could tell what it's for.
 */
export function labelTabs(content: Element): boolean {
  const found = SHAPES.flatMap((shape) =>
    all(content, shape.list).map((list) => ({ shape, list, tabs: all(list, shape.tab).filter((tab) => tab.closest(shape.list) === list) })));
  // A page can mix kinds: a tab of one may name a panel of another.
  const everyPanel = new Set(SHAPES.flatMap((shape) => all(content, shape.panel)));
  // An id that several elements have tells none of them apart.
  const ids = new Map<string, number>();
  for (const { id } of all(content, "[id]:not([id=''])")) ids.set(id, (ids.get(id) ?? 0) + 1);
  const names = (element: Element, attribute: string, other: Element): boolean =>
    ids.get(other.id) === 1 && (element.getAttribute(attribute) ?? "").split(/\s+/).includes(other.id);
  const claims = new Map<Element, Set<Element>>();
  const claim = (panel: Element, tab: Element) => void claims.set(panel, (claims.get(panel) ?? new Set()).add(tab));
  for (const { tabs } of found) {
    for (const panel of everyPanel) for (const tab of tabs) if (names(panel, "aria-labelledby", tab) || names(tab, "aria-controls", panel)) claim(panel, tab);
  }
  // By their place only where the page names nothing of theirs, which could say otherwise.
  const named = new Set([...claims].flatMap(([panel, tabs]) => [panel, ...tabs]));
  for (const { shape, list, tabs } of found) {
    const panels = panelsOfSet(list, shape, content);
    const says = (element: Element) => named.has(element) || element.hasAttribute("aria-controls") || element.hasAttribute("aria-labelledby");
    if (tabs.length > 0 && panels.length === tabs.length && ![...panels, ...tabs].some(says) && radiosAgree(list, shape, tabs, content)) panels.forEach((panel, i) => claim(panel, tabs[i]!));
  }
  const labelsOfTabs = new Map(found.flatMap(({ tabs }) => tabs.map((tab) => [tab, labelOf(tab)] as const)));
  const repeated = new Set(found.flatMap(({ tabs }) => tabs.filter((tab) => tabs.some((other) => other !== tab && labelsOfTabs.get(other) === labelsOfTabs.get(tab)))));
  // All of them are paired before any is written: a panel's new text could be read as part of another's label.
  const labels = new Map<Element, string>();
  const written = new Set<Element>();
  for (const [panel, [tab, ...others]] of claims) {
    const label = labelsOfTabs.get(tab!)!;
    // A code block would show the label as code, and a table cell is written in one line, where nothing can be quoted.
    if (others.length > 0 || label === "" || tab!.querySelector(ANY_PANEL) !== null || repeated.has(tab!) || panel.parentElement!.closest("pre") !== null || panel.closest("td, th") !== null) continue;
    labels.set(panel, label);
    written.add(tab!);
  }
  const filled = [...everyPanel].filter((panel) => panel.textContent!.trim() !== "" || panel.querySelector("img[src]") !== null);
  const alternatives = filled.length > 1 || found.some(({ tabs }) => tabs.length > 1);
  // Not their list, which can hold other text.
  for (const tab of written) tab.remove();
  for (const [panel, label] of labels) quote(panel, label);
  return !alternatives || filled.every((panel) => labels.has(panel));
}

/** The panels in the set that `list`'s generator writes, if it's one that does and no other list is in it. */
function panelsOfSet(list: Element, { set, list: lists, panel }: Shape, content: Element): ReadonlyArray<Element> {
  const container = set === undefined ? null : list.closest(set);
  if (container === null) return [];
  return ownOf(container, lists, list, panel, content).length === 1 ? ownOf(container, panel, list, panel, content) : [];
}

/** Whether tabs that are a radio button's label come in the order of those buttons, which is the one their panels follow. */
function radiosAgree(list: Element, { set, tab, panel }: Shape, tabs: ReadonlyArray<Element>, content: Element): boolean {
  if (tab !== "label") return true;
  const radios = ownOf(list.closest(set!)!, "input[type=radio]", list, panel, content);
  return radios.length === tabs.length && tabs.every((label, i) => radios[i]!.id !== "" && label.getAttribute("for") === radios[i]!.id);
}

/** What `selector` finds in `container` beside `list`: a set inside another's panel ends there. */
function ownOf(container: Element, selector: string, list: Element, panel: string, content: Element): ReadonlyArray<Element> {
  const around = (element: Element) => element.parentElement!.closest(panel) ?? content;
  return all(container, selector).filter((element) => around(element) === around(list));
}

/** An explicit `aria-label` when there is one, then the tab's text, without what's only decoration or hidden. None for a tab that takes its name from another element, which isn't read. */
function labelOf(tab: Element): string {
  if ((tab.getAttribute("aria-labelledby") ?? "").trim() !== "") return "";
  const shown = tab.cloneNode(true) as Element;
  for (const element of all(shown, "[aria-hidden=true], [hidden]")) element.remove();
  return (tab.getAttribute("aria-label")?.trim() || shown.textContent!).replace(/\s+/g, " ").trim();
}

function quote(panel: Element, label: string): void {
  const document = panel.ownerDocument;
  const strong = document.createElement("strong");
  strong.textContent = label;
  const title = document.createElement("p");
  title.appendChild(strong);
  const block = document.createElement("blockquote");
  panel.parentElement!.replaceChild(block, panel);
  block.appendChild(title);
  block.appendChild(panel);
}

/** An array, because domino answers a lone class or tag with a collection that can't be iterated. */
function all(element: Element, selector: string): ReadonlyArray<Element> {
  return Array.from(element.querySelectorAll(selector));
}
