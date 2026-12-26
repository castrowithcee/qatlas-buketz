/**
 * HTML of other programs in the form that the schema reads. It is only rearranged here, in a document that loads and
 * runs nothing. What may come into the page is decided by the schema alone.
 */

import { MAX_BLOCKS } from "@/lib/pages/format/limits";
import { isAllowedUrl } from "@/lib/pages/format/url";

export type PasteNote =
  /** A picture became a link or its description. */
  | "images"
  /** A block of a type that this page does not know. */
  | "unknown"
  /** Points to something that the author does not see. */
  | "hidden";

const DROPPED =
  "script, style, meta, link, title, template, noscript, object, svg, math, button, select, textarea, colgroup";
const BLOCKS =
  /^(address|article|aside|blockquote|dd|details|div|dl|dt|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|tbody|tfoot|thead|tr|ul)$/;

/** Puts others in the place of an element. */
const unwrap = (element: Element) => element.replaceWith(...element.childNodes);

function wrapContent(element: Element, tag: string): HTMLElement {
  const inside = element.ownerDocument.createElement(tag);
  inside.append(...element.childNodes);
  element.append(inside);
  return inside;
}

function giveType(element: HTMLElement, type: string, attrs: object = {}) {
  element.dataset.type = type;
  element.dataset.attrs = JSON.stringify(attrs);
}

/** Lists of Word are paragraphs that say their level in a style, with the bullet as text. */
function readWordLists(body: HTMLElement) {
  const open: { level: number; list: HTMLElement }[] = [];
  let last: Element | null = null;
  for (const line of body.querySelectorAll<HTMLElement>(
    'p[style*="mso-list"]',
  )) {
    const level = Number(
      /mso-list:[^;]*\blevel(\d+)/i.exec(line.getAttribute("style")!)?.[1],
    );
    if (!level) continue;
    // Anything between two lines ends the list.
    if (line.previousElementSibling !== last) open.length = 0;
    const marker = line.querySelector('[style*="mso-list:Ignore" i]');
    const number = /^\(?(\w{1,5})[.)]/.exec(marker?.textContent.trim() ?? "");
    marker?.remove();
    const tag = number ? "ol" : "ul";
    while (open.length > 0 && open.at(-1)!.level > level) open.pop();
    if (open.at(-1)?.level === level && open.at(-1)!.list.localName !== tag) {
      open.pop();
    }
    if (open.at(-1)?.level !== level) {
      const list = body.ownerDocument.createElement(tag);
      if (Number(number?.[1]) >= 0) list.setAttribute("start", number![1]!);
      const item = open.at(-1)?.list.lastElementChild;
      if (item) item.append(list);
      else line.before(list);
      open.push({ level, list });
    }
    const { list } = open.at(-1)!;
    const item = list.appendChild(body.ownerDocument.createElement("li"));
    item.append(line);
    last = open[0]!.list;
  }
}

const STYLES: [tag: string, style: RegExp][] = [
  ["strong", /font-weight\s*:\s*(bold|[6-9]00)/i],
  ["em", /font-style\s*:\s*(italic|oblique)/i],
  ["s", /text-decoration[^;:]*:[^;]*line-through/i],
  ["u", /text-decoration[^;:]*:[^;]*underline/i],
];

/** Of a foreign look only what the format has marks for is kept, and only on text. */
function readStyles(body: HTMLElement) {
  // Google Docs wraps everything in bold that is not bold.
  for (const element of body.querySelectorAll("b[style], strong[style]")) {
    const style = element.getAttribute("style")!;
    if (/font-weight\s*:\s*(normal|[1-4]00)/i.test(style)) unwrap(element);
  }
  for (const element of body.querySelectorAll("span[style], font[style]")) {
    const style = element.getAttribute("style")!;
    for (const [tag, pattern] of STYLES) {
      if (!pattern.test(style)) continue;
      if (tag === "u" && element.closest("a")) continue;
      wrapContent(element, tag);
    }
  }
}

/** Nothing is loaded from elsewhere, so a picture can only be a link, or the text that describes it. */
function readImages(body: HTMLElement): boolean {
  let hasImages = false;
  for (const image of body.querySelectorAll<HTMLElement>(
    "img, iframe, video, audio, embed",
  )) {
    const isPixel = ["width", "height"].some((it) =>
      /^[01]$/.test(image.getAttribute(it) ?? ""),
    );
    const alt = image.getAttribute("alt")?.trim() ?? "";
    if (/^\p{Extended_Pictographic}/u.test(alt) || isPixel) {
      image.replaceWith(alt);
      continue;
    }
    const src =
      image.getAttribute("src") ??
      image.querySelector("source")?.getAttribute("src");
    const isImage = image.localName === "img";
    const text = alt || (isImage ? "Bild" : "Medien");
    if (/^https?:/i.test(src ?? "") && isAllowedUrl(src)) {
      const link = body.ownerDocument.createElement("a");
      link.setAttribute("href", src);
      link.textContent = text;
      image.replaceWith(image.closest("a") ? text : link);
    } else image.replaceWith(text);
    hasImages = true;
  }
  return hasImages;
}

function readTasks(body: HTMLElement) {
  for (const box of body.querySelectorAll<HTMLElement>("input")) {
    const item = box.closest("li");
    const list = item?.parentElement;
    const isTask = box.getAttribute("type")?.toLowerCase() === "checkbox";
    box.remove();
    if (!item || !list || !isTask) continue;
    giveType(list, "taskList");
    for (const each of list.children) {
      if (each.localName !== "li" || each.querySelector("[data-content]")) {
        continue;
      }
      giveType(each as HTMLElement, "taskItem");
      wrapContent(each, "div").dataset.content = "";
    }
    if (box.hasAttribute("checked")) {
      giveType(item, "taskItem", { checked: true });
    }
  }
}

function readDetails(body: HTMLElement) {
  for (const element of body.querySelectorAll("details")) {
    const { ownerDocument } = body;
    const title = [...element.children].find(
      ({ localName }) => localName === "summary",
    );
    title?.remove();
    const content = ownerDocument.createElement("div");
    giveType(content, "detailsContent");
    content.append(...element.childNodes);
    const summary = ownerDocument.createElement("div");
    giveType(summary, "detailsSummary");
    if (title) summary.append(...linesOf(title, " "));
    const block = ownerDocument.createElement("div");
    giveType(block, "details");
    block.append(summary, content);
    element.replaceWith(block);
  }
}

/** Everything in an element as text with its marks, for a place where no blocks can stand. */
function linesOf(root: Element, lineBreak?: string): Node[] {
  const lines: Node[][] = [[]];
  const breakLine = () => {
    if (lines.at(-1)!.length > 0) lines.push([]);
  };
  function visit(node: Node, wrap: (it: Node) => Node) {
    if (node.nodeType === 3) {
      const isFirst = lines.at(-1)!.length === 0;
      if (!isFirst || node.textContent!.trim()) {
        lines.at(-1)!.push(wrap(node.cloneNode()));
      }
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as HTMLElement;
    const { localName } = element;
    if (localName === "br") {
      lines.push([]);
      return;
    }
    if (element.dataset.type) {
      lines.at(-1)!.push(wrap(element.cloneNode(true)));
      return;
    }
    const isCell = localName === "td" || localName === "th";
    if (isCell && element.previousElementSibling) {
      lines.at(-1)!.push(root.ownerDocument.createTextNode(" | "));
    }
    const isBlock = BLOCKS.test(localName);
    if (isBlock) breakLine();
    for (const child of element.childNodes) {
      visit(child, (it) => {
        if (isBlock || isCell) return wrap(it);
        const copy = element.cloneNode() as Element;
        copy.append(it);
        return wrap(copy);
      });
    }
    if (isBlock) breakLine();
  }
  for (const child of root.childNodes) visit(child, (it) => it);
  while (lines.length > 1 && lines.at(-1)!.length === 0) lines.pop();
  return lines.flatMap((line, index) => [
    ...(index === 0
      ? []
      : [
          lineBreak === undefined
            ? root.ownerDocument.createElement("br")
            : root.ownerDocument.createTextNode(lineBreak),
        ]),
    ...line,
  ]);
}

const span = (cell: Element, name: string) => {
  const value = Number(cell.getAttribute(name) ?? 1);
  return Number.isInteger(value) && value > 0 ? value : 1;
};

/** Joined cells become single ones: the first has the text, the others are empty. */
function readTable(table: Element) {
  const { ownerDocument } = table;
  const rows = [...table.querySelectorAll("tr")].filter(
    (row) => row.closest("table") === table,
  );
  const cellsOf = (row: Element) =>
    [...row.children].filter((it) => /^t[dh]$/.test(it.localName));
  const caption = [...table.children].find(
    ({ localName }) => localName === "caption",
  );
  if (caption) {
    const line = ownerDocument.createElement("p");
    line.append(...linesOf(caption));
    caption.remove();
    table.before(line);
  }
  const cells = rows.flatMap(cellsOf);
  if (cells.length === 0) return unwrap(table);
  if (cells.length === 1) {
    // Only there to give a page its layout.
    return table.replaceWith(...cells[0]!.childNodes);
  }

  let count = 0;
  const grid: Element[][] = rows.map(() => []);
  rows.forEach((row, rowIndex) => {
    let column = 0;
    for (const cell of cellsOf(row)) {
      while (grid[rowIndex]![column]) column++;
      const width = span(cell, "colspan");
      const height = Math.min(span(cell, "rowspan"), rows.length - rowIndex);
      count += width * height;
      // More than a page takes. Without the empty cells it may still fit.
      const isTooLarge = count > MAX_BLOCKS;
      for (let down = 0; down < (isTooLarge ? 1 : height); down++) {
        for (let right = 0; right < (isTooLarge ? 1 : width); right++) {
          grid[rowIndex + down]![column + right] =
            down + right === 0
              ? cell
              : ownerDocument.createElement(cell.localName);
        }
      }
      column += isTooLarge ? 1 : width;
    }
  });
  const width = Math.max(...grid.map((row) => row.length));
  rows.forEach((row, rowIndex) => {
    if (cellsOf(row).length === 0 && grid[rowIndex]!.length === 0) {
      return row.remove();
    }
    const line = Array.from(
      { length: width },
      (_, column) =>
        grid[rowIndex]![column] ?? ownerDocument.createElement("td"),
    );
    for (const cell of line) {
      cell.removeAttribute("colspan");
      cell.removeAttribute("rowspan");
      cell.replaceChildren(...linesOf(cell));
    }
    row.replaceChildren(...line);
  });
}

/** What claims to come from an editor of pages must have the form this one writes, or the parser fails. */
function checkTypes(body: HTMLElement, isKnown: (type: string) => boolean) {
  let hasUnknown = false;
  for (const element of body.querySelectorAll<HTMLElement>("[data-type]")) {
    const type = element.dataset.type!;
    if (!isKnown(type)) {
      if (element.dataset.attrs !== undefined) hasUnknown = true;
      delete element.dataset.type;
    } else if (
      ["taskItem", "codeBlock", "table", "callout"].includes(type) &&
      !element.querySelector("[data-content]")
    ) {
      delete element.dataset.type;
    }
  }
  return hasUnknown;
}

export function cleanHtml(
  html: string,
  isKnown: (type: string) => boolean,
): { html: string; notes: PasteNote[] } {
  const { body } = new DOMParser().parseFromString(html, "text/html");
  const notes: PasteNote[] = [];
  for (const element of body.querySelectorAll(DROPPED)) element.remove();
  if (checkTypes(body, isKnown)) notes.push("unknown");
  readWordLists(body);
  if (/urn:schemas-microsoft-com|class="?Mso/i.test(html)) {
    // Word puts an empty paragraph where there is space between two.
    for (const line of body.querySelectorAll("p")) {
      if (!line.textContent.trim() && !line.querySelector("img")) line.remove();
    }
  }
  readStyles(body);
  if (readImages(body)) notes.push("images");
  readTasks(body);
  readDetails(body);
  // From the inside to the outside.
  for (const table of [...body.querySelectorAll("table")].reverse()) {
    const isOwn =
      table.closest('[data-type="table"]') ||
      table.querySelector('[data-type="tableRow"], [data-type="tableCell"]');
    if (!isOwn) readTable(table);
  }
  for (const list of body.querySelectorAll<HTMLElement>("ol[start]")) {
    const start = Number(list.getAttribute("start"));
    if (!list.dataset.type && Number.isInteger(start) && start !== 1) {
      giveType(list, "orderedList", { start });
    }
  }
  return { html: body.innerHTML, notes };
}
