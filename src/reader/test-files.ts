/** Files for the reader tests, generated at run time. */
import { crc32, deflateRawSync, deflateSync } from "node:zlib";

export function zip(
  entries: Record<string, string | Buffer>,
  options: { encrypted?: boolean } = {},
): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [path, content] of Object.entries(entries)) {
    const name = Buffer.from(path, "utf8");
    const data = Buffer.from(content);
    const packed = deflateRawSync(data);
    // Version, flags (UTF-8, encrypted), method, time, date, CRC, sizes, name length, extra length.
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x800 | (options.encrypted ? 1 : 0), 2);
    common.writeUInt16LE(8, 4);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(name.length, 22);
    local.push(Buffer.from("PK\x03\x04", "latin1"), common, name, packed);
    // Comment length, disk, attributes, offset of the local header.
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    central.push(
      Buffer.from("PK\x01\x02\x14\x00", "latin1"),
      common,
      tail,
      name,
    );
    offset += 30 + name.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

const relationships = (targets: [string, string][]) =>
  `<Relationships>${targets
    .map(
      ([type, target], i) =>
        `<Relationship Id="rId${i + 1}" Type="http://example/${type}" Target="${target}"/>`,
    )
    .join("")}</Relationships>`;

export function docx(paragraphs: string[], prolog = ""): Buffer {
  return zip({
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?>${prolog}<w:document xmlns:w="w"><w:body>${paragraphs
      .map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`)
      .join("")}</w:body></w:document>`,
  });
}

/** The first cell of each sheet is a shared string, the second an inline string. */
export function xlsx(
  sheets: { name: string; shared: string; inline: string }[],
): Buffer {
  return zip({
    "xl/workbook.xml": `<workbook xmlns:r="r"><sheets>${sheets
      .map((s, i) => `<sheet name="${s.name}" r:id="rId${i + 1}"/>`)
      .join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": relationships(
      sheets.map((_, i) => ["worksheet", `worksheets/sheet${i + 1}.xml`]),
    ),
    "xl/sharedStrings.xml": `<sst>${sheets
      .map((s) => `<si><t>${s.shared}</t></si>`)
      .join("")}</sst>`,
    ...Object.fromEntries(
      sheets.map((s, i) => [
        `xl/worksheets/sheet${i + 1}.xml`,
        `<worksheet><sheetData><row><c t="s"><v>${i}</v></c><c t="inlineStr"><is><t>${s.inline}</t></is></c><c><v>42</v></c></row></sheetData></worksheet>`,
      ]),
    ),
  });
}

/** Slides are stored in reverse order, so only the list of the presentation gives the right one. */
export function pptx(slides: { text: string; notes: string }[]): Buffer {
  const count = slides.length;
  const slide = (text: string) =>
    `<p:sld xmlns:a="a" xmlns:p="p"><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:sld>`;
  const files: Record<string, string> = {
    "ppt/presentation.xml": `<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst>${slides
      .map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`)
      .join("")}</p:sldIdLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": relationships(
      slides.map((_, i) => ["slide", `slides/slide${count - i}.xml`]),
    ),
  };
  slides.forEach(({ text, notes }, i) => {
    const n = count - i;
    files[`ppt/slides/slide${n}.xml`] = slide(text);
    files[`ppt/slides/_rels/slide${n}.xml.rels`] = relationships([
      ["notesSlide", `../notesSlides/notesSlide${n}.xml`],
    ]);
    files[`ppt/notesSlides/notesSlide${n}.xml`] = slide(notes);
  });
  return zip(files);
}

/**
 * A one page PDF with Latin-1 text. "script" adds a document script, "password" an encryption
 * dictionary that no password opens.
 */
export function pdf(
  text: string,
  options: { script?: string; password?: boolean; content?: Buffer } = {},
): Buffer {
  const content =
    options.content?.toString("latin1") ??
    (text ? `BT /F1 12 Tf 20 100 Td (${text}) Tj ET` : "");
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R${options.script ? ` /OpenAction << /S /JavaScript /JS (${options.script}) >>` : ""} >>`,
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length}${options.content ? " /Filter /FlateDecode" : ""} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  ];
  if (options.password) {
    objects.push(
      `<< /Filter /Standard /V 1 /R 2 /P -4 /O <${"11".repeat(32)}> /U <${"22".repeat(32)}> >>`,
    );
  }
  let file = "%PDF-1.7\n";
  const offsets = objects.map((body, i) => {
    const offset = file.length;
    file += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = file.length;
  const id = "33".repeat(16);
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)
    .join("")}`;
  file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${options.password ? ` /Encrypt 6 0 R /ID [<${id}><${id}>]` : ""} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(file, "latin1");
}

/**
 * A small PDF with tens of millions of drawing operators: keeps the reader busy for a long time
 * without needing more memory as it goes.
 */
export const slowPdf = () =>
  pdf("", { content: deflateSync("q Q ".repeat(20_000_000)) });
