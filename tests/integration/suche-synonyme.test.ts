import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  addTask,
  as,
  setUp,
  sql,
  tearDown,
  titles,
  ws,
  type Name,
} from "./suche-daten";
import {
  changeSynonym,
  createSynonym,
  deleteSynonym,
  listSynonymsPage,
  type Synonym,
} from "@/lib/search";

vi.mock("@/lib/db", async () => import("./psql-db"));

// The synonyms of a workspace: who manages them and what they do to a search.
beforeAll(() => {
  setUp();
  addTask({ title: "Rückgabe" });
  addTask({ title: "Retoure", in: ["b", "a"] });
  addTask({ title: "Rücksendungen eins" });
  addTask({ title: "Retoure zwei", in: ["c"] });
  addTask({ title: "Unsere AGB" });
  addTask({ title: "Allgemeine Geschäftsbedingungen" });
  addTask({ title: "Allgemeine Hinweise" });
});
afterAll(tearDown);

const all = async (who: Name = "admin") =>
  (await listSynonymsPage(as(who), ws.w1, { limit: null, after: null }))?.items;
async function add(...terms: string[]): Promise<Synonym> {
  const result = await createSynonym(as("admin"), ws.w1, terms);
  if (result.status !== "created") throw new Error(result.status);
  return result.synonym;
}
const drop = async ({ id }: Synonym) => {
  const { version } = (await all())!.find((entry) => entry.id === id)!;
  expect(await deleteSynonym(as("admin"), ws.w1, id, version)).toEqual({
    status: "deleted",
  });
};

describe("a search", () => {
  it("finds the other terms at once, and only in the workspace that has them", async () => {
    expect(await titles("Rückgabe")).toEqual(["Rückgabe"]);
    const entry = await add("Rückgabe", "Retoure", "Rücksendung");
    const three = ["Retoure", "Rückgabe", "Rücksendungen eins"];
    // Not "Retoure zwei", which lies in another workspace.
    expect(await titles("Rückgabe")).toEqual(three);
    expect(await titles("Rückgaben")).toEqual(three);
    expect(await titles("Rückgabe", "viewer")).toEqual(three);
    expect(await titles("Rückgabe", "onlyA")).toEqual(three);
    expect(await titles("Rückgabe", "onlyW2")).toEqual([]);
    expect(await titles("Rücksendung eins")).toEqual(["Rücksendungen eins"]);
    expect(await titles("Retoure")).toEqual([...three, "Retoure zwei"].sort());

    // Exactly this word, exactly this sequence and exclusion know no synonyms.
    expect(await titles("=Rückgabe")).toEqual(["Rückgabe"]);
    expect(await titles("=Rückgabe !Retoure")).toEqual(["Rückgabe"]);
    expect(await titles('"Rückgabe"')).toEqual(["Rückgabe"]);
    expect(await titles("Rückgabe !Retoure")).toEqual([
      "Rückgabe",
      "Rücksendungen eins",
    ]);

    const changed = await changeSynonym(as("admin"), ws.w1, entry.id, {
      terms: ["Rückgabe", "Rücksendung"],
      version: entry.version,
    });
    expect(changed).toMatchObject({
      status: "changed",
      synonym: { version: 2 },
    });
    expect(await titles("Rückgabe")).toEqual([
      "Rückgabe",
      "Rücksendungen eins",
    ]);
    await drop(entry);
    expect(await titles("Rückgabe")).toEqual(["Rückgabe"]);
  });

  it("knows terms of several words in both directions", async () => {
    const entry = await add("AGB", "Allgemeine Geschäftsbedingungen");
    const both = ["Allgemeine Geschäftsbedingungen", "Unsere AGB"];
    expect(await titles("AGB")).toEqual(both);
    expect(await titles("allgemeine geschäftsbedingung")).toEqual(both);
    expect(await titles("unsere allgemeine geschäftsbedingung")).toEqual([
      "Unsere AGB",
    ]);
    expect(await titles("allgemeine")).toEqual([
      "Allgemeine Geschäftsbedingungen",
      "Allgemeine Hinweise",
    ]);
    await drop(entry);
  });

  it("does not take a synonym of a workspace the actor is not in", async () => {
    const foreign = await createSynonym(as("outsider"), ws.other, [
      "Rückgabe",
      "Hinweise",
    ]);
    expect(foreign.status).toBe("created");
    expect(await titles("Rückgabe")).toEqual(["Rückgabe"]);
  });
});

describe("managing synonyms", () => {
  it("needs the right and a confirmed TOTP, reading a membership", async () => {
    const entry = await add("eins", "zwei");
    const refusals: [Name, string][] = [
      ["editor", "forbidden"],
      ["viewer", "forbidden"],
      ["none", "forbidden"],
      ["outsider", "not_found"],
    ];
    for (const [who, status] of refusals) {
      expect(await createSynonym(as(who), ws.w1, ["a", "b"])).toEqual({
        status,
      });
      expect(
        await changeSynonym(as(who), ws.w1, entry.id, {
          terms: ["a", "b"],
          version: 1,
        }),
      ).toEqual({ status });
      expect(await deleteSynonym(as(who), ws.w1, entry.id, 1)).toEqual({
        status,
      });
    }
    expect(await all()).toEqual([entry]);
    expect(await all("none")).toEqual([entry]);
    expect(await all("outsider")).toBeUndefined();
    // An entry of another workspace does not exist here.
    expect(await deleteSynonym(as("outsider"), ws.other, entry.id, 1)).toEqual({
      status: "not_found",
    });

    sql(
      `UPDATE app.auth_user SET two_factor_enabled = false WHERE id = '${as("admin").accountId}';`,
    );
    expect(await createSynonym(as("admin"), ws.w1, ["a", "b"])).toEqual({
      status: "totp_required",
    });
    sql(
      `UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${as("admin").accountId}';`,
    );
    await drop(entry);
  });

  it("checks terms and version, and records the change", async () => {
    expect(await createSynonym(as("admin"), ws.w1, ["AGB", "agb"])).toEqual({
      status: "invalid_terms",
    });
    const entry = await add(" It's  so ", "b");
    expect(entry).toMatchObject({ terms: ["It's so", "b"], version: 1 });
    const change = { terms: ["c", "d"], version: 7 };
    expect(await changeSynonym(as("admin"), ws.w1, entry.id, change)).toEqual({
      status: "version_conflict",
      currentVersion: 1,
    });
    expect(await deleteSynonym(as("admin"), ws.w1, entry.id, 7)).toEqual({
      status: "version_conflict",
      currentVersion: 1,
    });
    for (const id of [randomUUID(), "nonsense"]) {
      expect(await deleteSynonym(as("admin"), ws.w1, id, 1)).toEqual({
        status: "not_found",
      });
    }
    await drop(entry);
    expect(
      sql(`SELECT string_agg(kind || ' ' || coalesce(project_id::text, '-'), ',' ORDER BY seq)
             FROM app.change WHERE object_id = '${entry.id}';`),
    ).toBe("upsert -,delete -");
  });

  it("lists them page by page", async () => {
    const entries = [
      await add("a", "b"),
      await add("c", "d"),
      await add("e", "f"),
    ];
    const first = await listSynonymsPage(as("none"), ws.w1, {
      limit: 2,
      after: null,
    });
    expect(first!.items).toEqual(entries.slice(0, 2));
    const second = await listSynonymsPage(as("none"), ws.w1, {
      limit: 2,
      after: first!.next,
    });
    expect(second).toEqual({ items: entries.slice(2), next: null });
  });
});
