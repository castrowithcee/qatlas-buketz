/** Text of DOCX, XLSX and PPTX. Targets inside the package are keys of a map, never file paths. */
import { posix } from "node:path";
import { SaxesParser } from "saxes";
import { Unreadable } from "./limits";
import { decodeText, type TextSink } from "./text";
import type { Archive } from "./zip";

type Attributes = Record<string, string>;
type Handlers = {
  open?: (name: string, attributes: Attributes) => void;
  text?: (text: string) => void;
  close?: (name: string) => void;
};

/** Element names come without prefix; attribute names keep it. */
function parseXml(xml: string, handlers: Handlers): void {
  const parser = new SaxesParser();
  const local = (name: string) => name.slice(name.indexOf(":") + 1);
  // saxes resolves no own entities, but a DOCTYPE has no business here at all.
  parser.on("doctype", () => {
    throw new Unreadable("damaged");
  });
  parser.on("error", () => {
    throw new Unreadable("damaged");
  });
  parser.on("opentag", (tag) =>
    handlers.open?.(local(tag.name), tag.attributes as Attributes),
  );
  parser.on("closetag", (tag) => handlers.close?.(local(tag.name)));
  parser.on("text", (text) => handlers.text?.(text));
  parser.on("cdata", (text) => handlers.text?.(text));
  parser.write(xml).close();
}

export type OfficeKind = "docx" | "xlsx" | "pptx";

export function officeKind(archive: Archive): OfficeKind | undefined {
  const has = (path: string) => archive.entries.some((e) => e.path === path);
  if (has("word/document.xml")) return "docx";
  if (has("xl/workbook.xml")) return "xlsx";
  if (has("ppt/presentation.xml")) return "pptx";
  return undefined;
}

export async function readOffice(
  kind: OfficeKind,
  archive: Archive,
  sink: TextSink,
): Promise<void> {
  const byPath = new Map(archive.entries.map((e) => [e.path, e]));
  const part = async (path: string): Promise<string | undefined> => {
    const entry = byPath.get(path);
    return entry && decodeText(await archive.inflate(entry));
  };
  /** Relationship id to type and path of the part it points to. */
  const relations = async (path: string) => {
    const xml = await part(
      posix.join(posix.dirname(path), "_rels", `${posix.basename(path)}.rels`),
    );
    const found = new Map<string, { type: string; path: string }>();
    if (xml) {
      parseXml(xml, {
        open(name, a) {
          if (name !== "Relationship" || a.TargetMode === "External") return;
          const target = a.Target ?? "";
          found.set(a.Id ?? "", {
            type: a.Type ?? "",
            path: target.startsWith("/")
              ? target.slice(1)
              : posix.join(posix.dirname(path), target),
          });
        },
      });
    }
    return found;
  };

  /** Word and PowerPoint share the shape: text in <t>, paragraphs in <p>. */
  const paragraphs = (xml: string) => {
    let inText = false;
    // Fallback repeats the content of Choice; a slide number field is not text of the notes.
    let skipped = 0;
    const skips: string[] = [];
    parseXml(xml, {
      open(name, a) {
        if (name === "Fallback" || (name === "fld" && a.type === "slidenum")) {
          skipped++;
          skips.push(name);
        } else if (name === "t") inText = true;
        else if (name === "tab") sink.add("\t");
        else if (name === "br" || name === "cr") sink.add("\n");
      },
      text(text) {
        if (inText && !skipped) sink.add(text);
      },
      close(name) {
        if (skipped && skips.at(-1) === name) {
          skips.pop();
          skipped--;
        } else if (name === "t") inText = false;
        else if (name === "p" && !skipped) sink.add("\n");
      },
    });
  };

  if (kind === "docx") {
    const others = [...byPath.keys()]
      .filter((p) =>
        /^word\/(header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(p),
      )
      .sort();
    for (const path of ["word/document.xml", ...others]) {
      if (sink.truncated) return;
      const xml = await part(path);
      if (xml) paragraphs(xml);
    }
    return;
  }

  const main = kind === "xlsx" ? "xl/workbook.xml" : "ppt/presentation.xml";
  const rels = await relations(main);
  const listed: { id: string; name: string }[] = [];
  parseXml((await part(main))!, {
    open(name, a) {
      if (name === "sheet" || name === "sldId") {
        listed.push({ id: a["r:id"] ?? "", name: a.name ?? "" });
      }
    },
  });

  if (kind === "pptx") {
    for (const [i, slide] of listed.entries()) {
      if (sink.truncated) return;
      const path = rels.get(slide.id)?.path;
      const xml = path && (await part(path));
      if (!path || !xml) throw new Unreadable("damaged");
      sink.section(`slide:${i + 1}`);
      paragraphs(xml);
      for (const relation of (await relations(path)).values()) {
        if (!relation.type.endsWith("/notesSlide")) continue;
        const notes = await part(relation.path);
        if (notes) paragraphs(notes);
      }
    }
    return;
  }

  const shared: string[] = [];
  const strings = await part("xl/sharedStrings.xml");
  if (strings) {
    let value = "";
    let inText = false;
    let phonetic = false;
    parseXml(strings, {
      open(name) {
        if (name === "si") value = "";
        else if (name === "rPh") phonetic = true;
        else if (name === "t") inText = true;
      },
      text(text) {
        if (inText && !phonetic) value += text;
      },
      close(name) {
        if (name === "si") shared.push(value);
        else if (name === "rPh") phonetic = false;
        else if (name === "t") inText = false;
      },
    });
  }

  for (const [i, sheet] of listed.entries()) {
    if (sink.truncated) return;
    const path = rels.get(sheet.id)?.path;
    const xml = path && (await part(path));
    if (!xml) continue;
    sink.section(`sheet:${i + 1}`);
    sink.add(`${sheet.name}\n`);
    let type = "";
    let value = "";
    let inValue = false;
    let cells: string[] = [];
    parseXml(xml, {
      open(name, a) {
        if (name === "c") {
          type = a.t ?? "";
          value = "";
        } else if (name === "v" || name === "t") inValue = true;
      },
      text(text) {
        if (inValue) value += text;
      },
      close(name) {
        if (name === "v" || name === "t") inValue = false;
        else if (name === "c") {
          const cell = type === "s" ? (shared[Number(value)] ?? "") : value;
          if (cell) cells.push(cell);
        } else if (name === "row") {
          if (cells.length) sink.add(`${cells.join("\t")}\n`);
          cells = [];
        }
      },
    });
  }
}
