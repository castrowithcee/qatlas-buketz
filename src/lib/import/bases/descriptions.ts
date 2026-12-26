import type { Definition, Nodes, Parents } from "mdast";
import { parseAnyAddress, parseOwnAddress } from "@/lib/links/address";
import { findDescriptionLinks } from "@/lib/links/derive";
import { readMarkdownText } from "@/lib/pages/collab/read-text";
import { listTargets } from "@/lib/pages/collab/targets";
import { parseMarkdown } from "@/lib/pages/format/parser";
import { LimitError } from "@/lib/pages/format/parser-limits";
import { HIDDEN_TARGET } from "@/lib/pages/format/types";
import { isAllowedUrl } from "@/lib/pages/format/url";
import { longestMatch } from "@/lib/pages/format/write-inline";
import type { ResolvedFile } from "./files";

/**
 * The description of an entry as it is here. An id in it is one of the source: the reference or mention keeps its
 * words and names nothing, unless it is a file that came along. An address without its host leads into the instance
 * of the source, one with it leads where it says, but never to an object of this instance. Everything else stays
 * character by character. Without database access.
 */

/** Of no instance, only to read an address without one. */
const NOWHERE = new URL("https://source.invalid");
const ID = /(?:[0-9a-f]{4}-?){8}/i;
/** Whether the text can name any object at all: Markdown can write an id with escapes and references. */
const mayName = (text: string) =>
  text.includes("&#") || ID.test(text.replaceAll("\\", ""));
/** Of an address of any instance. */
const APP_PATH = /[/\\](?:workspaces|api)[/\\]/i;
/** What is left of a text can mean something else than before, so it is read again, this often at most. */
const MAX_ROUNDS = 4;

type Edit = { start: number; end: number; text: string };
type Places = {
  instance: URL;
  /** The file here for the id of one of the source, null when it did not come along. */
  fileHere: (id: string) => string | null;
};

/** The names of the attributes with which a directive names an object, see read-inline.ts. */
const NAMING = [
  ...["page", "task", "project", "teamspace", "file"],
  ...["account", "base", "app", "board"],
];
const isId = (value: unknown): value is string =>
  typeof value === "string" && value.replace(ID, "") === "" && value !== "";

/** In the order of the document. */
function* nodesOf(tree: Nodes): Generator<Nodes> {
  // A stack instead of recursion, because marks may be nested thousands of times.
  const stack = [tree];
  while (stack.length > 0) {
    const node = stack.pop()!;
    yield node;
    if ("children" in node) stack.push(...node.children.toReversed());
  }
}

/** What has to change so that the text names nothing but files that came along. In its order. */
function findEdits(text: string, { instance, fileHere }: Places): Edit[] {
  let tree: Nodes;
  try {
    tree = parseMarkdown(text);
  } catch (error) {
    // The app shows such a text as code, in which nothing is named.
    if (error instanceof LimitError) return [];
    throw error;
  }
  const edits: Edit[] = [];
  const placeOf = ({ position }: Nodes) => ({
    start: position!.start.offset!,
    end: position!.end.offset!,
  });
  /** Leaves the words alone. What stands in them has edits of its own. */
  const unwrap = (node: Nodes & Parents) => {
    const { start, end } = placeOf(node);
    const [first, last] = [node.children[0], node.children.at(-1)];
    if (!first || !last) return void edits.push({ start, end, text: "" });
    edits.push({ start, end: placeOf(first).start, text: "" });
    edits.push({ start: placeOf(last).end, end, text: "" });
  };
  const unwrapImage = (node: Nodes, alt: string | null | undefined) => {
    const { start, end } = placeOf(node);
    const label = /^!\[([^[\]\\]*)\]/.exec(text.slice(start, end))?.[1];
    const escaped = (alt ?? "").replace(/[\\`*_[\]<&:|~]/g, "\\$&");
    edits.push({ start, end, text: label ?? escaped });
  };
  /** The id in the source of the file that an address without a host leads to, "lost" for any other object. */
  const leadsTo = (url: string): { file: string } | "lost" | null => {
    if (!ID.test(url)) return null;
    // The app shows only the words of such a link.
    if (!isAllowedUrl(url)) return APP_PATH.test(url) ? "lost" : null;
    if (!url.startsWith("/")) {
      return parseAnyAddress(url, instance) ? "lost" : null;
    }
    const own = parseOwnAddress(url, NOWHERE);
    return own?.kind === "file" && url.startsWith("/api/")
      ? { file: own.id }
      : "lost";
  };
  /** Puts the file here into the address behind the label. False when the node has to lose it. */
  const readdress = (node: Nodes, url: string, from: number): boolean => {
    const to = leadsTo(url);
    if (to === null) return true;
    const here = to === "lost" ? null : fileHere(to.file);
    if (to === "lost" || !here) return false;
    const rest = text.slice(from, placeOf(node).end);
    const front = /\](?:\(|:)\s*<?\/api\/v1\/files\//.exec(rest);
    const start = front ? from + front.index + front[0].length : from;
    const end = start + to.file.length;
    // Not written in the usual way.
    if (text.slice(start, end).toLowerCase() !== to.file) return false;
    edits.push({ start, end, text: here });
    return true;
  };

  /** The first one of a label counts. */
  const definitions = new Map<string, Definition>();
  for (const node of nodesOf(tree)) {
    if (node.type !== "definition") continue;
    if (!definitions.has(node.identifier)) {
      definitions.set(node.identifier, node);
    }
  }
  for (const node of nodesOf(tree)) {
    const { start, end } = placeOf(node);
    switch (node.type) {
      case "textDirective":
      case "leafDirective":
      case "containerDirective": {
        const attributes = node.attributes ?? {};
        const { file, href } = attributes;
        const named = NAMING.filter((name) => isId(attributes[name]));
        const isFile = named.length === 1 && named[0] === "file";
        const here =
          isFile && node.name === "ref" && fileHere(file!.toLowerCase());
        if (here) {
          const last = node.children.at(-1);
          const label = last ? placeOf(last).end : start;
          const front = last ? "" : ":ref[";
          edits.push({
            ...{ start: label, end },
            text: `${front}]{file="${here}"}`,
          });
        } else if (named.length > 0 || (href && leadsTo(href) !== null)) {
          unwrap(node);
        }
        break;
      }
      case "link": {
        const last = node.children.at(-1);
        if (readdress(node, node.url, last ? placeOf(last).end : start)) break;
        if (text[start] === "[") unwrap(node);
        // An address by itself is a link again without its brackets, but not as code.
        else {
          const address = text.slice(start, end).replace(/^<|>$/g, "");
          edits.push({ start, end, text: `\`${address}\`` });
        }
        break;
      }
      case "image":
        if (!readdress(node, node.url, start)) unwrapImage(node, node.alt);
        break;
      case "definition":
        if (!readdress(node, node.url, start)) {
          edits.push({ start, end, text: "" });
        }
        break;
      case "linkReference":
      case "imageReference": {
        const to = leadsTo(definitions.get(node.identifier)?.url ?? "");
        if (to === null || (to !== "lost" && fileHere(to.file))) break;
        if (node.type === "linkReference") unwrap(node);
        else unwrapImage(node, node.alt);
      }
    }
  }
  return edits.sort((a, b) => a.start - b.start);
}

function applyEdits(text: string, edits: Edit[]): string {
  const parts: string[] = [];
  let at = 0;
  for (const { start, end, text: replacement } of edits) {
    parts.push(text.slice(at, start), replacement);
    at = end;
  }
  return parts.join("") + text.slice(at);
}

/** Whether the app finds nothing in the text that it names, but these files. */
function isClosed(
  text: string,
  instance: URL,
  files: ReadonlySet<string>,
): boolean {
  if (findDescriptionLinks(text, instance).length > 0) return false;
  const { content = [] } = readMarkdownText(text, "text").page;
  const isOpen = ({ kind, id }: { kind: string; id: string }) =>
    kind === "file" ? !files.has(id.toLowerCase()) : id !== HIDDEN_TARGET;
  if (listTargets(content).some(isOpen)) return false;
  const addresses = JSON.stringify(content).matchAll(
    /"href":("(?:[^"\\]|\\.)*")/g,
  );
  return addresses.every(([, address]) => {
    const target = parseAnyAddress(JSON.parse(address!) as string, instance);
    return target === null || !isOpen(target);
  });
}

/** Shown as it was written, and nothing in it means anything. */
function asCode(text: string): string {
  const fence = "`".repeat(Math.max(3, longestMatch(text, /`+/g) + 1));
  return `${fence}\n${text}\n${fence}`;
}

const readable = (text: string) =>
  text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

export function filesInDescription(text: string): string[] {
  const found: string[] = [];
  if (!mayName(text)) return found;
  findEdits(readable(text), {
    instance: NOWHERE,
    fileHere(id) {
      found.push(id);
      return null;
    },
  });
  return found;
}

export function descriptionHere(
  text: string,
  /** By their id in the source. */
  files: ReadonlyMap<string, Pick<ResolvedFile, "fileId">>,
  /** The public address of this instance. */
  instance: URL,
): string {
  if (!mayName(text)) return text;
  /** The files here that the text names by now. */
  const here = new Set<string>();
  let now = readable(text);
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const edits = findEdits(now, {
      instance,
      fileHere(id) {
        if (round > 0 && here.has(id)) return id;
        const fileId = files.get(id)?.fileId ?? null;
        if (fileId) here.add(fileId);
        return fileId;
      },
    });
    const next = applyEdits(now, edits);
    if (next === now) {
      if (!isClosed(now, instance, here)) break;
      return round === 0 ? text : now;
    }
    now = next;
  }
  return asCode(now);
}
