import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MAX_CALENDAR_BYTES } from "@/lib/link-previews/protocol";
import {
  listArchive,
  readArchiveEntries,
  readCalendar,
  readText,
} from "@/lib/reader/client";
import type { Hint, ListOutcome } from "@/lib/reader/protocol";
import { docx, pdf, pptx, slowPdf, xlsx, zip } from "./test-files";
import { buildReader } from "../../scripts/build-reader.mjs";
import { createReaderServer, type ReaderOptions } from "./server";

// Every read starts a process, which takes seconds on a loaded machine.
vi.setConfig({ testTimeout: 60_000 });

let directory: string;
let script: string;
const servers: Server[] = [];

async function start(options: Partial<ReaderOptions> = {}): Promise<string> {
  const server = createReaderServer({ childScript: script, ...options });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

let baseUrl: string;
const read = (data: Buffer, hint?: Hint, url = baseUrl) =>
  readText(data, { baseUrl: url, hint });
const unreadable = (reason: string) => ({ status: "unreadable", reason });

async function expectNormalRead(url = baseUrl) {
  expect(await read(Buffer.from("Grüße"), "text", url)).toEqual({
    status: "text",
    text: "Grüße",
    truncated: false,
  });
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "qatlas-one-reader-"));
  script = join(directory, "reader.mjs");
  await buildReader(script);
  baseUrl = await start();
}, 60_000);

afterAll(async () => {
  for (const server of servers) server.close();
  await rm(directory, { recursive: true, force: true });
});

const text = async (data: Buffer, hint?: Hint) => {
  const outcome = await read(data, hint);
  if (outcome.status !== "text") throw new Error(outcome.status);
  return outcome.text;
};

describe("formats", () => {
  it("reads PDF and DOCX", async () => {
    expect(await text(pdf("Äpfel für Öl"))).toBe("Äpfel für Öl");
    expect(await text(docx(["Übersicht", "Maße"]))).toBe("Übersicht\nMaße");
  });

  it("reads every sheet of a workbook", async () => {
    const out = await text(
      xlsx([
        { name: "Erstes", shared: "Gemüse", inline: "Nüsse" },
        { name: "Zweites", shared: "Käse", inline: "Süßes" },
      ]),
    );
    expect(out).toBe("Erstes\nGemüse\tNüsse\t42\nZweites\nKäse\tSüßes\t42");
  });

  it("reads slides with their notes in presentation order", async () => {
    const out = await text(
      pptx([
        { text: "Eröffnung", notes: "Begrüßung" },
        { text: "Schluss", notes: "Fragen" },
      ]),
    );
    expect(out).toBe("Eröffnung\nBegrüßung\nSchluss\nFragen");
  });

  it("tells where pages, slides and sheets begin, counted in code points", async () => {
    const sheets = await read(
      xlsx([
        { name: "Erstes", shared: "\u{1F600}", inline: "eins" },
        { name: "Zweites", shared: "zwei", inline: "drei" },
      ]),
    );
    expect(sheets).toMatchObject({
      text: "Erstes\n\u{1F600}\teins\t42\nZweites\nzwei\tdrei\t42",
      sections: { starts: [1, 18], ids: ["sheet:1", "sheet:2"] },
    });
    expect(
      await read(
        pptx([
          { text: "a", notes: "b" },
          { text: "c", notes: "d" },
        ]),
      ),
    ).toMatchObject({
      sections: { starts: [1, 5], ids: ["slide:1", "slide:2"] },
    });
    expect(await read(pdf("Ein Satz"))).toMatchObject({
      sections: { starts: [1], ids: ["page:1"] },
    });
  });

  it("keeps only the visible text of HTML", async () => {
    const out = await text(
      Buffer.from(
        "<!doctype html><head><title>T</title></head><body><style>a{}</style><script>x()</script>" +
          "<template>t</template><div hidden>h</div><p>Sichtbar ü</p></body>",
      ),
    );
    expect(out).toBe("Sichtbar ü");
  });

  it("decodes markdown, UTF-16 and old encodings", async () => {
    expect(await text(Buffer.from("# Über <b>"), "markdown")).toBe(
      "# Über <b>",
    );
    expect(await text(Buffer.from("\ufeffÄrger", "utf16le"))).toBe("Ärger");
    expect(await text(Buffer.from("Ärger", "latin1"))).toBe("Ärger");
  });

  it("tells files without text from unreadable ones", async () => {
    expect(await read(pdf(""))).toEqual({ status: "empty" });
    expect(await read(Buffer.from([0x89, 0x50, 0, 1, 2]))).toEqual({
      status: "empty",
    });
    expect(await read(pdf("x", { password: true }))).toEqual(
      unreadable("password"),
    );
    expect(await read(Buffer.from("%PDF-1.7\nkaputt"))).toEqual(
      unreadable("damaged"),
    );
    const ole = Buffer.from("d0cf11e0a1b11ae100000000", "hex");
    expect(await read(ole)).toEqual(unreadable("unsupported"));
  });

  it("truncates long text", async () => {
    const url = await start({ limits: { textChars: 4 } });
    expect(await read(Buffer.from("abcdefgh"), "text", url)).toEqual({
      status: "text",
      text: "abcd",
      truncated: true,
    });
  });
});

describe("archives", () => {
  const options = () => ({ baseUrl });

  it("gives several entries in one request, in the order asked for", async () => {
    const archive = zip({ "a.md": "Äpfel", leer: "", "b/c.md": "zwei" });
    const listed = await listArchive(archive, options());
    if (listed.status !== "entries") throw new Error(listed.status);
    expect(listed.entries.map(({ path, size }) => [path, size])).toEqual([
      ["a.md", 6],
      ["leer", 0],
      ["b/c.md", 4],
    ]);
    const read = async (indexes: number[]) => {
      const outcome = await readArchiveEntries(
        archive,
        indexes.map((index) => ({ index, size: listed.entries[index]!.size })),
        options(),
      );
      if (outcome.status !== "contents") return outcome.reason;
      return outcome.contents.map((content) => Buffer.from(content).toString());
    };
    expect(await read([2, 0, 1])).toEqual(["zwei", "Äpfel", ""]);
    expect(await read([1])).toEqual([""]);
    await expect(
      readArchiveEntries(archive, [{ index: 0, size: 5 }], options()),
    ).rejects.toThrow("another size");
  });

  it("counts the entries of a request together", async () => {
    const baseUrl = await start({ limits: { partBytes: 1_500 } });
    const archive = zip({ a: "a".repeat(1_000), b: "b".repeat(1_000) });
    const entry = (index: number) => ({ index, size: 1_000 });
    expect(
      await readArchiveEntries(archive, [entry(0), entry(1)], { baseUrl }),
    ).toEqual(unreadable("too-large"));
    expect(
      await readArchiveEntries(archive, [entry(1)], { baseUrl }),
    ).toMatchObject({ status: "contents" });
  });

  it("gives nothing of an entry that is larger than the archive says", async () => {
    const archive = zip({ a: "a".repeat(100_000) });
    // The size in the directory at the end, which is all that the list knows.
    archive.writeUInt32LE(10, archive.indexOf("PK\x01\x02", 0, "latin1") + 24);
    expect(await listArchive(archive, options())).toMatchObject({
      entries: [{ size: 10 }],
    });
    expect(
      await readArchiveEntries(archive, [{ index: 0, size: 10 }], options()),
    ).toEqual(unreadable("damaged"));
  });

  it("tells of a symbolic link", async () => {
    const archive = zip({ a: "/etc/passwd", b: "x" });
    // The mode is in the upper half of the attributes in the directory at the end.
    archive.writeUInt32LE(
      (0o120777 << 16) >>> 0,
      archive.indexOf("PK\x01\x02", 0, "latin1") + 38,
    );
    const listed = await listArchive(archive, options());
    expect(listed).toMatchObject({ entries: [{ link: true }, {}] });
    expect(listed.status === "entries" && listed.entries[1]).not.toHaveProperty(
      "link",
    );
  });

  it("does not open what is encrypted or no archive", async () => {
    const archive = zip({ a: "geheim" }, { encrypted: true });
    expect(await listArchive(archive, options())).toMatchObject({
      entries: [{ encrypted: true }],
    });
    expect(
      await readArchiveEntries(archive, [{ index: 0, size: 6 }], options()),
    ).toEqual(unreadable("password"));
    expect(await listArchive(Buffer.from("kein ZIP"), options())).toEqual(
      unreadable("damaged"),
    );
  });
});

describe("calendars", () => {
  const calendar = (...events: string[]) =>
    Buffer.from(
      `BEGIN:VCALENDAR\r\n${events
        .map((it) => `BEGIN:VEVENT\r\n${it}\r\nEND:VEVENT\r\n`)
        .join("")}END:VCALENDAR\r\n`,
    );
  const months = ["2027-06"];
  const readIt = (data: Buffer, url = baseUrl) =>
    readCalendar(data, months, { baseUrl: url });

  it("reads one of 5 MB", async () => {
    const event = (at: number) =>
      `UID:${at}\r\nDTSTART:20270610T120000Z\r\nSUMMARY:Termin ${at}\r\nDESCRIPTION:${"x".repeat(400)}`;
    const large = calendar(
      ...Array.from({ length: Math.floor(MAX_CALENDAR_BYTES / 520) }, (_, at) =>
        event(at),
      ),
    );
    expect(large.length).toBeGreaterThan(0.9 * MAX_CALENDAR_BYTES);
    const read = await readIt(large);
    if (read.status !== "calendar") throw new Error(read.reason);
    expect(read.months[0]!.dates).toHaveLength(2000);
    expect(read.months[0]!.incomplete).toBe(true);
    expect(read.content.length).toBeLessThan(large.length / 2);
  });

  it("shows the good dates beside a rule that never has one", async () => {
    const read = await readIt(
      calendar(
        "UID:a\r\nDTSTART:19900101T000000Z\r\nRRULE:FREQ=SECONDLY;BYMONTH=2;BYMONTHDAY=30",
        "UID:b\r\nDTSTART:20270610T120000Z\r\nSUMMARY:Bleibt",
      ),
    );
    expect(read).toMatchObject({
      months: [
        { month: "2027-06", dates: [{ title: "Bleibt" }], incomplete: true },
      ],
    });
  });

  it("ends one that takes too long, and refuses what is none", async () => {
    const path = join(directory, "busy.mjs");
    await writeFile(path, "for (;;);");
    const url = await start({ childScript: path, timeoutMs: 1_000 });
    expect(await readIt(calendar(), url)).toEqual(unreadable("timeout"));
    expect(await readIt(Buffer.from("<html></html>"))).toEqual(
      unreadable("damaged"),
    );
    await expect(
      readCalendar(calendar(), ["2027-13"], { baseUrl }),
    ).rejects.toThrow("status 404");
  });
});

describe("hostile files", () => {
  const list = async (data: Buffer, url = baseUrl) =>
    (await (
      await fetch(`${url}/list`, { method: "POST", body: new Uint8Array(data) })
    ).json()) as ListOutcome;

  it("treats a path leading upwards as text only", async () => {
    const archive = zip({ "../../etc/passwd": "inhalt" });
    expect(await list(archive)).toMatchObject({
      status: "entries",
      entries: [{ path: "../../etc/passwd", size: 6 }],
    });
    const entry = await fetch(`${baseUrl}/entry?index=0`, {
      method: "POST",
      body: new Uint8Array(archive),
    });
    expect(await entry.text()).toBe("inhalt");
  });

  it("stops a highly compressed archive", async () => {
    const url = await start({ limits: { inflatedBytes: 1024 * 1024 } });
    const bomb = docx(["a".repeat(3 * 1024 * 1024)]);
    expect(bomb.length).toBeLessThan(20_000);
    expect(await read(bomb, undefined, url)).toEqual(unreadable("too-large"));
    expect(await list(bomb, url)).toEqual(unreadable("too-large"));
    await expectNormalRead(url);
  });

  it("limits the input and the number of entries", async () => {
    const url = await start({ limits: { inputBytes: 200, entries: 1 } });
    expect(await read(Buffer.alloc(5_000_000, "a"), "text", url)).toEqual(
      unreadable("too-large"),
    );
    expect(await list(zip({ a: "", b: "" }), url)).toEqual(
      unreadable("too-large"),
    );
    await expectNormalRead(url);
  });

  it("refuses external and nested entities", async () => {
    for (const prolog of [
      '<!DOCTYPE d [<!ENTITY x SYSTEM "file:///etc/passwd">]>',
      '<!DOCTYPE d [<!ENTITY a "aaaaaaaaaa"><!ENTITY x "&a;&a;&a;&a;&a;">]>',
    ]) {
      expect(await read(docx(["&x;"], prolog))).toEqual(unreadable("damaged"));
    }
    await expectNormalRead();
  });

  it("does not run the script of a PDF", async () => {
    expect(await text(pdf("Harmlos", { script: "while\\(true\\){}" }))).toBe(
      "Harmlos",
    );
  });

  it("ends a file that keeps the parser busy", async () => {
    const url = await start({ timeoutMs: 4_000 });
    expect(await read(slowPdf(), undefined, url)).toEqual(
      unreadable("timeout"),
    );
    await expectNormalRead(url);
  });

  it("survives a child that hangs, grows, dies or talks nonsense", async () => {
    const fake = async (name: string, code: string) => {
      const path = join(directory, `${name}.mjs`);
      await writeFile(path, code);
      return path;
    };
    for (const [name, code, reason] of [
      ["hang", "for (;;);", "timeout"],
      [
        "grow",
        "const a = []; setInterval(() => a.push(Buffer.alloc(3e7, 1)), 20);",
        "too-large",
      ],
      ["die", "process.kill(process.pid, 'SIGKILL');", "crashed"],
      [
        "lie",
        "(await import('node:fs')).writeSync(3, 'nonsense\\n');",
        "crashed",
      ],
    ] as const) {
      const url = await start({
        childScript: await fake(name, code),
        // Only the hanging child is meant to meet the time limit.
        timeoutMs: name === "hang" ? 2_000 : 30_000,
        maxResidentBytes: 200 * 1024 * 1024,
      });
      expect(await read(Buffer.from("x"), "text", url)).toEqual(
        unreadable(reason),
      );
    }
    await expectNormalRead();
  });

  it("turns away more files than it handles at once", async () => {
    const url = await start({ concurrency: 0 });
    await expect(read(Buffer.from("x"), "text", url)).rejects.toThrow(
      "status 503",
    );
  });
});
