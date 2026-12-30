import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { z } from "zod";
import { workspaceExportSchema } from "@/lib/api/endpoints/workspace-export";
import { attachEntryFile, changeBase, getBase } from "@/lib/bases";
import { baseExportSchema } from "@/lib/import/bases/format";
import { readHeldPermissions } from "@/lib/permissions";
import { createOwnProject } from "@/lib/projects/own";
import { got } from "./bases-papierkorb-daten";
import {
  addEntry,
  addField,
  member,
  newOwnBase,
  newTable,
  newTeamBase,
  setUpBases,
  type OwnBases,
} from "./bases-persoenlich-daten";
import {
  actor,
  admin,
  call,
  ok,
  setUp,
  tearDown,
  team,
  tokens,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { filesScanned } from "./stack";
import { unpacked } from "./unpacked";

// The bases in the export of a workspace, as JSON and as an archive: those that the account sees, one that it does
// not see and the ones in personal areas, into which entries of the team lead. The operations that make them run
// against the runtime role through psql-db.ts, the export through the API.
vi.mock("@/lib/db", async () => import("./psql-db"));

const EXPORT = `/workspaces/${ws.own}/export`;
/** Of the files in personal areas, which the export must not even look for. */
const storage = mkdtempSync(join(tmpdir(), "bases-workspace-"));
const colleague = actor("colleague");
let own: OwnBases;
/** A base of the team that only the colleague and whoever sees all places see. */
let customers = "";
/** A base in the personal area of the colleague. */
let ofColleague = "";
const file = { base: "", project: "" };

type Exported = z.output<typeof workspaceExportSchema>;
type Document = z.output<typeof baseExportSchema>;
async function exported(who: Name) {
  const document = await ok<Exported>(call(who, "GET", EXPORT));
  // Nothing in it that the schema does not describe.
  expect(workspaceExportSchema.parse(document)).toEqual(document);
  return { document, text: JSON.stringify(document) };
}
async function archived(who: Name) {
  const response = await call(who, "GET", `${EXPORT}/archive`);
  expect(response.status).toBe(200);
  const entries = await unpacked(Buffer.from(await response.arrayBuffer()));
  const read = <T>(name: string): T =>
    JSON.parse(entries.get(name)!.toString());
  return { entries, read };
}
/** Words and ids of everything in the personal area of the member. */
const secrets = () => [
  ...["Lesestoff", "Nebensache", "Oboenbuch", "Oboenschule", "Fagottgeheimnis"],
  ...["Umschlag.txt", "Foto.txt", "Klarinettenwort", own.area],
  ...[own.bases.reading, own.bases.secrets, own.tables.books.id],
  ...[own.entries.first, own.entries.book, own.files.own, own.files.elsewhere],
];

beforeAll(async () => {
  vi.stubEnv("STORAGE_DRIVER", "filesystem");
  vi.stubEnv("STORAGE_PATH", storage);
  vi.stubEnv("VIRUS_SCAN", "0");
  setUp();
  own = await setUpBases();
  customers = await newTeamBase(colleague, "Kundenliste");
  const table = await newTable(colleague, customers, "Kunden");
  await addEntry(colleague, table, { [table.name]: "Hornkunde" });
  ofColleague = await newOwnBase(colleague, "Privatverkauf");

  const { shop } = own.bases;
  const upload = async (place: string, name: string) =>
    (
      await ok(
        call("member", "POST", `/${place}/files?name=${name}`, `In ${name}`),
        201,
      )
    ).id;
  file.base = await upload(`bases/${shop}`, "Beleg.txt");
  file.project = await upload(`projects/${team.project}`, "Vertrag.txt");
  await filesScanned(ws.own);
  const order = {
    ...{ baseId: shop, tableId: own.tables.orders.id },
    entryId: own.entries.order,
  };
  for (const one of [file.base, file.project]) {
    got(await attachEntryFile(member, order, one), "attached");
  }
  got(
    await changeBase(member, shop, {
      version: (await getBase(member, shop))!.version,
      description: "Alles",
    }),
    "changed",
  );
}, 240_000);
afterAll(() => {
  vi.unstubAllEnvs();
  tearDown();
  rmSync(storage, { recursive: true, force: true });
});
beforeEach(() => {
  admin(`DELETE FROM app.auth_rate_limit WHERE split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE token_hash IN (${Object.values(
    tokens,
  )
    .map(({ hash }) => `'${hash}'`)
    .join(",")}));`);
});

const names = (bases: { name: string }[]) => bases.map(({ name }) => name);

/** What an entry of the team tells of its links into a personal area: that something is hidden. */
function hidesPersonalAreas(document: Document) {
  const { toBooks, cost } = own.fields;
  const [table] = document.tables;
  const field = (id: string) => table!.fields.find((one) => one.id === id)!;
  expect(field(toBooks).link).toEqual({
    ...{ kind: "entry", multiple: true, table: null, otherSide: null },
  });
  expect(field(cost).lookup).toEqual({
    ...{ link: toBooks, aggregation: null, field: null },
  });
  const entry = table!.entries.find(({ id }) => id === own.entries.order)!;
  expect(entry.values).toEqual({ [own.tables.orders.name]: "Auftrag 1" });
  // Two links lead there, also for whoever would see how many in an own area.
  expect(entry.hidden![toBooks]).toBe(1);
}

describe("as JSON", () => {
  it("holds the bases that the account sees, and of a hidden one only the number", async () => {
    const { document, text } = await exported("member");
    expect(names(document.bases)).toEqual(["Bestellungen", "Lager"]);
    // The personal ones of both accounts are not counted.
    expect(document.notIncluded).toEqual({
      ...{ projects: 0, teamspaces: 0, bases: 1 },
      // It is exported with a token.
      ...{ chatChannels: null, directMessages: true },
    });
    const [shop, store] = document.bases;
    expect(shop).toMatchObject({ id: own.bases.shop });
    expect(shop).not.toHaveProperty("path");
    expect(shop!.document).toMatchObject({
      ...{ format: "qatlas-one-base", source: `qatlas-one:${own.bases.shop}` },
      ...{ exportedAt: document.asOf, base: { description: "Alles" } },
      tables: [{ id: own.tables.orders.id, name: "Bestellung" }],
    });
    expect(store).toMatchObject({ id: team.base, document: { tables: [] } });
    hidesPersonalAreas(shop!.document!);
    for (const word of [
      ...secrets(),
      ...["Kundenliste", "Hornkunde", customers, "Privatverkauf", ofColleague],
    ]) {
      expect(text).not.toContain(word);
    }
    // A file of a base is in the list of files as well, with the place where it lies.
    expect(document.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ...{ id: file.base, baseId: own.bases.shop, projectId: null },
        }),
        expect.objectContaining({
          ...{ id: file.project, baseId: null, projectId: team.project },
        }),
      ]),
    );
  });

  it("is for others what they see", async () => {
    const other = await exported("colleague");
    expect(names(other.document.bases)).toEqual(["Kundenliste", "Lager"]);
    expect(other.document.notIncluded.bases).toBe(1);
    for (const word of [...secrets(), "Bestellungen", file.base, ofColleague]) {
      expect(other.text).not.toContain(word);
    }
    // Sees every place of the team, but nothing of personal areas.
    const owner = await exported("owner");
    expect(names(owner.document.bases)).toEqual([
      ...["Bestellungen", "Kundenliste", "Lager"],
    ]);
    expect(owner.document.notIncluded.bases).toBe(0);
    hidesPersonalAreas(owner.document.bases[0]!.document!);
    for (const word of [...secrets(), "Privatverkauf"]) {
      expect(owner.text).not.toContain(word);
    }
    const guest = await exported("guest");
    expect(guest.document.bases).toEqual([]);
    expect(guest.document.notIncluded.bases).toBe(3);
    expect((await call("outsider", "GET", EXPORT)).status).toBe(404);
  });
});

describe("as an archive", () => {
  it("has a file and a folder per base, and every file once", async () => {
    const { entries, read } = await archived("member");
    expect([...entries.keys()].slice(0, 4)).toEqual([
      ...["bases/Bestellungen.json", "bases/Bestellungen/Bestellung.csv"],
      ...["bases/Lager.json", "export.json"],
    ]);
    const document = read<Exported>("export.json");
    expect(workspaceExportSchema.parse(document)).toEqual(document);
    expect(document.bases).toEqual([
      {
        ...{ id: own.bases.shop, name: "Bestellungen" },
        path: "bases/Bestellungen.json",
      },
      { id: team.base, name: "Lager", path: "bases/Lager.json" },
    ]);
    const shop = read<Document>("bases/Bestellungen.json");
    expect(baseExportSchema.parse(shop)).toEqual(shop);
    hidesPersonalAreas(shop);
    // The base names both files, the document of the workspace as well.
    for (const [id, name] of [
      [file.base, "Beleg.txt"],
      [file.project, "Vertrag.txt"],
    ] as const) {
      const path = `files/${id}/${name}`;
      expect(shop.files.find((one) => one.id === id)!.path).toBe(path);
      expect(entries.get(path)!.toString()).toBe(`In ${name}`);
      expect(
        [...entries.keys()].filter((one) => one.startsWith(`files/${id}/`)),
      ).toEqual([path]);
    }
    const csv = entries.get("bases/Bestellungen/Bestellung.csv")!.toString();
    expect(csv).toContain(`"${own.entries.order}";"Auftrag 1";"";""`);
    const text = [...entries].flat().join("\n");
    for (const word of [...secrets(), "Kundenliste", ofColleague]) {
      expect(text).not.toContain(word);
    }
  });
});

it("depends on the right in every base of the team, and on none in a personal area", async () => {
  const held = (await readHeldPermissions(member, ws.own))["project.view"]!;
  expect(held.toSorted()).toEqual(
    [team.project, team.teamspace, team.base, own.bases.shop].toSorted(),
  );
  const { "project.view": others } = await readHeldPermissions(
    actor("friend"),
    ws.own,
  );
  expect(others).toEqual([]);
});

it("tells of links to tasks in an own project only how many there are", async () => {
  const project = got(
    await createOwnProject(member, ws.own, "Eigenes Vorhaben"),
    "created",
  ).project.id;
  const task = async (title: string) =>
    (
      await ok(
        call("member", "POST", `/projects/${project}/tasks`, { title }),
        201,
      )
    ).id;
  const tasks = [await task("Fluegelhorn"), await task("Basstuba")];
  const base = await newTeamBase(member, "Zeitplan");
  const table = await newTable(member, base, "Termine");
  const link = await addField(member, table, {
    name: "Aufgaben",
    type: "link",
    link: { kind: "task", multiple: true },
  });
  const entry = await addEntry(member, table, {
    [table.name]: "Probe",
    [link.id]: tasks,
  });

  const { document, text } = await exported("member");
  const plan = document.bases.find(({ id }) => id === base)!.document!;
  const found = plan.tables[0]!.entries.find(({ id }) => id === entry)!;
  expect(found.values).toEqual({ [table.name]: "Probe" });
  expect(found.hidden).toEqual({ [link.id]: 2 });
  for (const word of [...tasks, project, "Fluegelhorn", "Basstuba"]) {
    expect(text).not.toContain(word);
  }
});
