import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createStorageKey } from "@/lib/storage";
import { createApiTokenValue } from "@/lib/tokens/token";
import { docx, pdf, pptx, xlsx } from "@/reader/test-files";
import { baseUrl, psqlSession, waitFor } from "./stack";
import {
  accounts,
  addFile,
  addTask,
  find,
  literal,
  places,
  setUp,
  sql,
  tearDown,
  titles,
  tokens,
  ws,
  type Name,
} from "./suche-daten";

vi.mock("@/lib/db", async () => import("./psql-db"));

// Files in the search by their text. What the worker derives is stored with SQL here, except for the
// last part, which uploads through the API and waits for the worker.

beforeAll(setUp);
afterAll(tearDown);

/** Stores what the reader tells about a version, as the worker does. */
function setText(
  file: string,
  result: "read" | "empty" | "unreadable",
  content: string | null = null,
  sections: [start: number, id: string][] = [],
  version = 1,
) {
  const list = <T>(values: T[], type: string) =>
    values.length === 0
      ? "NULL"
      : `ARRAY[${values.map((v) => literal(String(v))).join(",")}]::${type}[]`;
  sql(`SELECT app.record_file_text('${file}', ${version}, '${result}', ${literal(content)}, false,
    ${result === "unreadable" ? "'password'" : "NULL"},
    ${list(
      sections.map(([start]) => start),
      "integer",
    )}, ${list(
      sections.map(([, id]) => id),
      "text",
    )});`);
}

function addText(name: string, content: string, place: "a" | "b" | "t" = "a") {
  const id = addFile(name, place);
  setText(id, "read", content);
  return id;
}

/** A new released version, not read yet. */
const addVersion = (file: string) =>
  sql(`BEGIN;
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, created_by)
  SELECT file_id, workspace_id, 2, name, content_type, 0, sha256, '${createStorageKey()}', created_by
    FROM app.file_version WHERE file_id = '${file}' AND number = 1;
UPDATE app.file SET version = 2 WHERE id = '${file}';
COMMIT;`);

const block = (file: string, version: number) =>
  sql(
    `SELECT app.record_file_scan('${file}', ${version}, 'blocked', 'Test.Signature');`,
  );

const only = async (q: string, who: Name = "editor") => {
  const { items } = await find(q, who);
  expect(items, q).toHaveLength(1);
  return items[0]!;
};
const remove = (...files: string[]) =>
  sql(`DELETE FROM app.file WHERE id IN (${files.map(literal).join(",")});`);

describe("the text of a file", () => {
  it("is found, with an excerpt that stays within its page, slide or sheet", async () => {
    const first = "Vorwort \u{1F600}";
    const second = "Die Kündigungsfrist beträgt drei Monate";
    const starts = (...parts: string[]) =>
      parts.map(
        (_, i) => [...parts.slice(0, i).join("\n")].length + (i ? 2 : 1),
      );
    const paged = addFile("Vertrag.pdf");
    const [a, b, c] = starts(first, second, "Unterschrift");
    setText(paged, "read", `${first}\n${second}\nUnterschrift`, [
      [a!, "page:1"],
      [b!, "page:2"],
      [c!, "page:3"],
    ]);
    const hit = await only("Kündigungsfrist");
    expect(hit).toMatchObject({
      kind: "file",
      id: paged,
      title: "Vertrag.pdf",
      contentState: "read",
      section: { id: "page:2", text: "Seite 2" },
    });
    expect(hit.excerpt!.text).toBe(second);
    const { text, matches } = hit.excerpt!;
    expect(text.slice(...matches[0]!)).toBe("Kündigungsfrist");

    const slides = addFile("Folien.pptx");
    setText(slides, "read", "Start\nQuartalsziel", [
      [1, "slide:1"],
      [7, "slide:2"],
    ]);
    expect((await only("Quartalsziel")).section).toEqual({
      id: "slide:2",
      text: "Folie 2",
    });
    const sheets = addFile("Mappe.xlsx");
    setText(sheets, "read", "Einnahmen\n1\nAusgaben\nMietzins", [
      [1, "sheet:1"],
      [13, "sheet:2"],
    ]);
    expect((await only("Mietzins")).section).toEqual({
      id: "sheet:2",
      text: "Ausgaben",
    });
    remove(paged, slides, sheets);
  });

  it("has no section without any, and none for a match of the name", async () => {
    const id = addText("Protokollname.pdf", "Inhaltswort");
    expect((await only("Inhaltswort")).section).toBeNull();
    const named = await only("Protokollname");
    expect(named.section).toBeNull();
    // Not the content type behind the text.
    expect(named.excerpt!.text).toBe("Inhaltswort");
    expect(await titles("contains:haltswo")).toEqual(["Protokollname.pdf"]);
    expect((await only('"application pdf"')).id).toBe(id);
    remove(id);
  });

  it("states whether it is read and stays found by name", async () => {
    const id = addFile("Zustand.pdf");
    const state = async () => (await only("Zustand")).contentState;
    expect(await state()).toBe("pending");
    setText(id, "unreadable");
    expect(await state()).toBe("unreadable");
    setText(id, "empty");
    expect(await state()).toBe("read");
    expect((await only("Zustand")).excerpt!.text).toBe("application/pdf");
    const task = addTask({ title: "Zustand Aufgabe" });
    expect(
      (await find("Zustand")).items.find((hit) => hit.id === task)!
        .contentState,
    ).toBeNull();
    sql(`DELETE FROM app.task WHERE id = '${task}';`);
    remove(id);
  });

  it("ranks the name first and takes no rank from its length", async () => {
    const at = (file: string, day: string) =>
      sql(
        `UPDATE app.file_version SET created_at = '${day}' WHERE file_id = '${file}';`,
      );
    const long = addText("lang.pdf", "Rangwort und mehr. ".repeat(2000));
    const short = addText("kurz.pdf", "Rangwort");
    const named = addText("Rangwort.pdf", "nichts");
    at(long, "2026-01-01T00:00:00Z");
    at(short, "2026-02-01T00:00:00Z");
    at(named, "2025-01-01T00:00:00Z");
    expect((await find("Rangwort")).items.map((hit) => hit.id)).toEqual([
      named,
      short,
      long,
    ]);
    expect(await titles("Rangwort", "editor", { titleOnly: true })).toEqual([
      "Rangwort.pdf",
    ]);
    remove(long, short, named);
  });

  it("is that of the current version only, also before the new one is read", async () => {
    const id = addText("Fassung.pdf", "Altwort");
    addVersion(id);
    expect(await titles("=Altwort")).toEqual([]);
    expect(await titles("contains:ltwor")).toEqual([]);
    expect((await only("Fassung")).contentState).toBe("pending");
    // A result that comes late for the old version changes nothing.
    setText(id, "read", "Altwort", [], 1);
    expect(await titles("=Altwort")).toEqual([]);
    setText(id, "read", "Neuwort", [], 2);
    expect(await titles("=Neuwort")).toEqual(["Fassung.pdf"]);
    expect(await titles("=Altwort")).toEqual([]);
    remove(id);
  });

  it("goes with a later finding of the virus scan", async () => {
    const id = addText("Befund.pdf", "Altinhalt");
    addVersion(id);
    setText(id, "read", "Schadinhalt", [], 2);
    block(id, 2);
    // The released version before it is current again.
    expect(await titles("=Schadinhalt")).toEqual([]);
    expect(await titles("contains:hadinhal")).toEqual([]);
    expect(await titles("=Altinhalt")).toEqual(["Befund.pdf"]);
    block(id, 1);
    for (const q of ["=Altinhalt", "=Schadinhalt", "Befund"]) {
      expect(await titles(q), q).toEqual([]);
    }
    expect(
      sql(
        `SELECT count(*) FROM app.search_plain WHERE object_id = '${id}' AND plain LIKE '%inhalt%';`,
      ),
    ).toBe("0");
    remove(id);
  });

  it("is what a rebuild makes, also of files that were read before", async () => {
    const id = addFile("Bestand.pdf");
    setText(id, "read", "Bestandswort\nzwei", [
      [1, "page:1"],
      [14, "page:2"],
    ]);
    const state = () =>
      sql(`SELECT md5(e::text || s::text || p::text) FROM app.search_entry e
  JOIN app.search_section s USING (kind, object_id) JOIN app.search_plain p USING (kind, object_id)
 WHERE e.object_id = '${id}';`);
    const before = state();
    sql(`DELETE FROM app.search_entry WHERE object_id = '${id}';
SELECT app.search_index('file', NULL);`);
    expect(state()).toBe(before);
    expect(await titles("=Bestandswort")).toEqual(["Bestand.pdf"]);
    remove(id);
    expect(await titles("=Bestandswort")).toEqual([]);
  });
});

describe("sequences and parts of words in the text", () => {
  // Longer than what the index keeps at hand of a text.
  const filler = "Fülltext ohne Belang. ".repeat(1000);
  const near = "nah.pdf";
  const far = "fern.pdf";
  const many = "viele.pdf";
  const files: string[] = [];
  beforeAll(() => {
    files.push(
      addText(
        near,
        `${filler}Der rote Faden (reißt)\nam Abend. Ein roter Teppich.`,
      ),
      // Every two of the words stand next to each other here as well, but not all in a row.
      addText(
        far,
        "Faden am Abend: der rote Ball und ein Faden, rote Faden reißt, reißt am Abend",
      ),
      // More words with the same part than are looked up one by one.
      addText(
        many,
        filler + Array.from({ length: 250 }, (_, i) => `xzteil${i}`).join(" "),
      ),
    );
  });
  afterAll(() => remove(...files));

  it.each<[string, string[]]>([
    // Two words, with signs and lines between them.
    ['"rote Faden"', [far, near]],
    ['"Faden reißt"', [far, near]],
    ['"Abend ein"', [near]],
    ['"Faden rote"', [far]],
    // Both are there, but apart.
    ['"Ball Faden"', []],
    ['"Teppich Faden"', []],
    // More words.
    ['"rote Faden reißt"', [far, near]],
    ['"rote Faden reißt am Abend"', [near]],
    ['"der rote Faden"', [near]],
    // Exclusions, also alone.
    ['Abend !"Faden rote"', [near]],
    ['Abend !"rote Faden"', []],
    ['Abend !"rote Faden reißt am Abend"', [far]],
    ['Abend !"Ball Faden"', [far, near]],
    // One of several.
    ['"Faden rote" | "roter Teppich"', [far, near]],
    ['"Ball Faden" | "rote Faden reißt am Abend"', [near]],
    ['Abend !"Faden rote" | Teppich', [near]],
    ['Abend !"rote Faden reißt am Abend" | Teppich', [far, near]],
    // The name and the text are not in a row.
    ['"nah pdf"', [near]],
    ['"pdf Fülltext"', []],
    ['"pdf Faden"', []],
    // Parts, at the beginning of a text and only behind it.
    ["contains:xzteil", [many]],
    ["Fülltext !contains:xzteil", [near]],
    ["Teppich | contains:xzteil", [near, many]],
    ["Fülltext !contains:xzteil | Teppich", [near]],
    ['contains:"ülltext ohn"', [near, many]],
    ['contains:"aden reißt am Ab"', [near]],
    ['Abend !contains:"aden reißt am Ab"', [far]],
  ])("%s", async (query, expected) => {
    expect(await titles(query)).toEqual([...expected].sort());
  });

  it.each<[string, string[]]>([
    ['"nah pdf"', [near]],
    ['"rote Faden"', []],
    ['"rote Faden reißt"', []],
    ["contains:xzteil", []],
    ['contains:"ah pd"', [near]],
    ['pdf !"nah pdf"', [far, many]],
  ])("%s in names only", async (query, expected) => {
    expect(await titles(query, "editor", { titleOnly: true })).toEqual(
      [...expected].sort(),
    );
  });

  it("are not found without access to the file", async () => {
    for (const who of ["none", "stranger", "outsider", "onlyW2"] as const) {
      expect(await titles('"rote Faden"', who), who).toEqual([]);
      expect(await titles('"rote Faden reißt"', who), who).toEqual([]);
      expect(await titles("contains:xzteil", who), who).toEqual([]);
    }
  });
});

describe("rights", () => {
  const files: string[] = [];
  beforeAll(() => {
    files.push(
      addText("in-a.pdf", "Rechtewort"),
      addText("in-b.pdf", "Rechtewort", "b"),
    );
  });
  afterAll(() => remove(...files));

  it.each<[Name | keyof typeof tokens, string[]]>([
    ["editor", ["in-a.pdf", "in-b.pdf"]],
    ["viewer", ["in-a.pdf"]],
    ["admin", ["in-a.pdf"]],
    ["none", []],
    ["stranger", []],
    ["outsider", []],
    ["onlyA", ["in-a.pdf"]],
    ["onlyW2", []],
  ])("%s finds the text of what it sees", async (who, expected) => {
    expect(await titles("Rechtewort", who)).toEqual(expected);
    expect(await titles("contains:echtewor", who)).toEqual(expected);
    expect((await find("Rechtewort", who)).counts!.file.count).toBe(
      expected.length,
    );
  });

  it("counts for a file of a teamspace as well", async () => {
    const id = addText("in-t.pdf", "Teamspacewort", "t");
    for (const [who, expected] of [
      ["editor", ["in-t.pdf"]],
      ["viewer", ["in-t.pdf"]],
      ["admin", []],
      ["onlyA", []],
      ["outsider", []],
    ] as const) {
      expect(await titles("Teamspacewort", who), who).toEqual(expected);
    }
    remove(id);
  });

  it("an attachment to a visible task gives no access", async () => {
    // In both places, the file and with it the attachment only in b.
    const task = addTask({ title: "Träger", in: ["a", "b"] });
    sql(`BEGIN;
SELECT set_config('buketz.acting_account', '${accounts.editor}', true);
INSERT INTO app.task_attachment (task_id, file_id, project_id, workspace_id, created_by)
  VALUES ('${task}', '${files[1]}', '${places.b}', '${ws.w1}', '${accounts.editor}');
COMMIT;`);
    expect(await titles("Rechtewort", "viewer")).toEqual(["in-a.pdf"]);
    sql(`DELETE FROM app.task WHERE id = '${task}';`);
  });

  it("a withdrawn right counts at once", async () => {
    sql(
      `DELETE FROM app.place_member WHERE place_id = '${places.a}' AND user_id = '${accounts.viewer}';`,
    );
    expect(await titles("Rechtewort", "viewer")).toEqual([]);
    sql(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT '${places.a}', '${ws.w1}', 'project', '${accounts.viewer}', id FROM app.role
   WHERE workspace_id IS NULL AND key = 'project_viewer';`);
    expect(await titles("Rechtewort", "viewer")).toEqual(["in-a.pdf"]);
  });

  it("the database shows the sections only with the entries", () => {
    const count = (who: Name) =>
      psqlSession(
        "buketz_app",
        `BEGIN; SELECT set_config('buketz.acting_account', '${accounts[who]}', true) \\g /dev/null
SELECT count(*) FROM app.search_section WHERE object_id IN (${files.map(literal).join(",")});
COMMIT;`,
      );
    expect(count("editor")).toBe("2");
    expect(count("viewer")).toBe("1");
    expect(count("stranger")).toBe("0");
  });
});

describe("an uploaded file, over the API", () => {
  const run = randomBytes(4).toString("hex");
  const token = createApiTokenValue();
  const headers = () => ({
    Authorization: `Bearer ${token.token}`,
    "Idempotency-Key": randomUUID(),
  });
  type Hit = {
    id: string;
    title: string;
    contentState: string | null;
    section: { id: string; text: string } | null;
  };
  const hits = async (q: string) => {
    const response = await fetch(
      new URL(`/api/v1/search?q=${encodeURIComponent(q)}`, baseUrl),
      { headers: { Authorization: `Bearer ${token.token}` } },
    );
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    return body.data as Hit[];
  };
  async function upload(path: string, content: Buffer, more = {}) {
    const response = await fetch(new URL(`/api/v1/${path}`, baseUrl), {
      method: "POST",
      headers: { ...headers(), ...more },
      body: new Uint8Array(content),
    });
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(201);
    return body.id as string;
  }
  /** After the virus scan and the reading. */
  const followed = async (q: string) => {
    const data = await waitFor(
      () => hits(q),
      (list) => list.length > 0,
      90_000,
      500,
    );
    expect(data, q).toHaveLength(1);
    return data[0]!;
  };

  beforeAll(() => {
    sql(`INSERT INTO app.api_token (user_id, name, token_hash, prefix)
  VALUES ('${accounts.editor}', 'dateien ${run}', '${token.hash}', '${token.displayPrefix}');`);
  });
  afterAll(() => {
    sql(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE name = 'dateien ${run}');`);
  });

  it("is found by the content of PDF, Word, Excel and PowerPoint until a new version", async () => {
    const cases: [string, Buffer, string, Hit["section"]][] = [
      [
        "a.pdf",
        pdf("Pdfklausel"),
        "Pdfklausel",
        { id: "page:1", text: "Seite 1" },
      ],
      ["a.docx", docx(["Wordklausel"]), "Wordklausel", null],
      [
        "a.xlsx",
        xlsx([{ name: "Blattname", shared: "Excelklausel", inline: "x" }]),
        "Excelklausel",
        { id: "sheet:1", text: "Blattname" },
      ],
      [
        "a.pptx",
        pptx([{ text: "Folienklausel", notes: "x" }]),
        "Folienklausel",
        { id: "slide:1", text: "Folie 1" },
      ],
    ];
    let first = "";
    for (const [name, content, word, section] of cases) {
      const id = await upload(
        `projects/${places.a}/files?name=${name}`,
        content,
      );
      first ||= id;
      expect(await followed(word), name).toMatchObject({
        id,
        title: name,
        contentState: "read",
        section,
      });
    }
    await upload(`files/${first}/versions`, pdf("Ersatztext"), {
      "If-Match": "1",
    });
    expect((await followed("Ersatztext")).id).toBe(first);
    expect(await hits("Pdfklausel")).toEqual([]);
  }, 400_000);
});
