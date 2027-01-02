import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  call,
  enter,
  ids,
  newPlace,
  ok,
  post,
  refusal,
  secure,
  setUp,
  sql,
  tearDown,
  ws,
  type Who,
} from "./ort-loeschen-daten";
import {
  changedBy,
  readLog,
  type Change,
} from "./protokoll-einstellungen-daten";

// What the audit log keeps of the catalogs, synonyms and custom fields of a workspace: one content for a change, with
// the value before and after, and nothing when nothing changes. All of it through the API.
vi.mock("@/lib/db", async () => import("./psql-db"));

const base = `/workspaces/${ws.own}`;
const FIELDS = `${base}/fields`;
const SYNONYMS = `${base}/synonyms`;
const HIDDEN_FIELD = "Heimlich";
const place = {} as Record<"open" | "hidden", string>;

const versionOf = (table: string, id: string) =>
  Number(sql(`SELECT version FROM app.${table} WHERE id = '${id}'`));
const patch = async (
  path: string,
  table: string,
  id: string,
  change: object,
  who: Who = "owner",
) =>
  ok(
    await call("PATCH", `${path}/${id}`, who, {
      ...{ version: versionOf(table, id), ...change },
    }),
  );

const told = (change: Partial<Change>) =>
  expect.objectContaining({
    ...{ action: "settings", place: null, actor: "person", reason: null },
    ...{ account: ids.owner, channel: "app" },
    ...change,
  });

beforeAll(async () => {
  await setUp();
  secure("owner", "admin", "manager", "member", "stranger", "outsider");
  place.open = (await newPlace("project", "Vorhaben")).id;
  place.hidden = (await newPlace("project", "Noch offen")).id;
  enter("project", place.open, "admin", "viewer");
  enter("project", place.open, "member");
});
afterAll(tearDown);

describe("a catalog", () => {
  it.each([
    [
      "statuses",
      "task_status",
      { category: "open" },
      { isDefaultDone: false, color: "orange" },
    ],
    ["task-types", "task_type", {}, {}],
    ["labels", "label", { color: "red" }, {}],
    // Deprecated: what is told is the label that it is.
    ["page-types", "label", {}, { color: "gray" }],
    ["project-statuses", "project_status", { color: "red" }, {}],
  ] as const)(
    "of %s tells of an entry created, changed and deactivated",
    async (catalog, table, own, more) => {
      const path = `${base}/catalogs/${catalog}`;
      let id = "";
      const its = () => ({ kind: table, id });
      const state = { name: "Eins", active: true, ...own, ...more };
      const created = await changedBy(async () => {
        id = (await post(path, { name: "Eins", ...own }, "owner")).id;
      });
      expect(created).toEqual([
        told({ ...its(), title: "Eins", before: null, after: state }),
      ]);
      expect(
        await changedBy(() => patch(path, table, id, { name: "Zwei" })),
      ).toEqual([
        told({
          ...{ ...its(), title: "Zwei" },
          ...{ before: { name: "Eins" }, after: { name: "Zwei" } },
        }),
      ]);
      // The same again, and another place in the order.
      expect(
        await changedBy(() => patch(path, table, id, { name: "Zwei" })),
      ).toEqual([]);
      expect(
        await changedBy(() => patch(path, table, id, { after: null })),
      ).toEqual([]);
      expect(
        await changedBy(() => patch(path, table, id, { active: false })),
      ).toEqual([
        told({
          ...its(),
          ...{ before: { active: true }, after: { active: false } },
        }),
      ]);
      expect(
        await changedBy(async () => {
          const version = versionOf(table, id);
          await refusal(
            await call("PATCH", `${path}/${id}`, "member", {
              ...{ version, name: "Nie" },
            }),
            403,
            "forbidden",
          );
          await refusal(
            await call("PATCH", `${path}/${id}`, "owner", {
              ...{ version: 999, name: "Nie" },
            }),
            409,
            "version_conflict",
          );
        }),
      ).toEqual([]);
    },
  );

  it("tells of a color, and of the default only with the status that gets it", async () => {
    const labels = `${base}/catalogs/labels`;
    const { id: label } = await post(
      labels,
      { name: "Farbe", color: "red" },
      "owner",
    );
    expect(
      await changedBy(() => patch(labels, "label", label, { color: "blue" })),
    ).toEqual([told({ before: { color: "red" }, after: { color: "blue" } })]);

    const statuses = `${base}/catalogs/statuses`;
    const { id } = await post(
      statuses,
      { name: "Fertig", category: "done" },
      "owner",
    );
    expect(
      await changedBy(() =>
        patch(statuses, "task_status", id, { isDefaultDone: true }),
      ),
    ).toEqual([
      told({
        ...{ kind: "task_status", id },
        ...{
          before: { isDefaultDone: false },
          after: { isDefaultDone: true },
        },
      }),
    ]);
  });

  it("is told as done by a token through the API", async () => {
    expect(
      await changedBy(() =>
        post(
          `${base}/catalogs/task-types`,
          { name: "Vom Agenten" },
          "ownerAgent",
        ),
      ),
    ).toEqual([told({ actor: "token", channel: "api" })]);
  });
});

describe("synonyms", () => {
  it("tell of being added, changed and deleted", async () => {
    let id = "";
    const its = () => ({ kind: "synonym", id });
    const first = ["auto", "wagen"];
    const second = ["auto", "karre"];
    expect(
      await changedBy(async () => {
        id = (await post(SYNONYMS, { terms: first }, "owner")).id;
      }),
    ).toEqual([told({ ...its(), before: null, after: { terms: first } })]);
    const change = () =>
      patch(SYNONYMS, "search_synonym", id, { terms: second });
    expect(await changedBy(change)).toEqual([
      told({
        ...its(),
        ...{ before: { terms: first }, after: { terms: second } },
      }),
    ]);
    expect(await changedBy(change)).toEqual([]);
    const discard = async (who: Who, version: number) =>
      call("DELETE", `${SYNONYMS}/${id}`, who, undefined, {
        "If-Match": String(version),
      });
    expect(
      await changedBy(async () => {
        const version = versionOf("search_synonym", id);
        await refusal(await discard("member", version), 403, "forbidden");
        await refusal(await discard("owner", 999), 409, "version_conflict");
      }),
    ).toEqual([]);
    expect(
      await changedBy(async () =>
        ok(await discard("owner", versionOf("search_synonym", id)), 204),
      ),
    ).toEqual([told({ ...its(), before: { terms: second }, after: null })]);
  });
});

describe("a custom field", () => {
  const field = (name: string, type: string, more: object = {}) =>
    post(FIELDS, { name, type, ...more }, "owner");
  const convert = async (id: string, type: string) => {
    const { state } = await ok<{ state: string }>(
      await call("GET", `${FIELDS}/${id}/conversion?type=${type}`, "owner"),
    );
    await ok(
      await call("POST", `${FIELDS}/${id}/conversion`, "owner", {
        ...{ type, state, emptied: 0 },
      }),
    );
  };

  it("tells of being created, changed and archived, of its description only that", async () => {
    let id = "";
    const its = () => ({ kind: "field", id });
    expect(
      await changedBy(async () => {
        id = (await field("Feld", "text", { description: "Erklärung" })).id;
      }),
    ).toEqual([
      told({
        ...{ ...its(), title: "Feld", before: null },
        after: {
          ...{ name: "Feld", type: "text", archived: false },
          description: "set",
        },
      }),
    ]);
    const change = () =>
      patch(FIELDS, "field_definition", id, {
        ...{ name: "Anders", description: "Neu", archived: true },
      });
    expect(await changedBy(change)).toEqual([
      told({
        ...its(),
        before: { name: "Feld", archived: false },
        after: { name: "Anders", archived: true, description: "changed" },
      }),
    ]);
    expect(await changedBy(change)).toEqual([]);
    expect(
      await changedBy(async () => {
        const version = versionOf("field_definition", id);
        await refusal(
          await call("PATCH", `${FIELDS}/${id}`, "member", {
            ...{ version, name: "Nie" },
          }),
          403,
          "forbidden",
        );
        await refusal(
          await call("PATCH", `${FIELDS}/${id}`, "owner", {
            ...{ version: 999, name: "Nie" },
          }),
          409,
          "version_conflict",
        );
      }),
    ).toEqual([]);
  });

  it("tells of its options as one change of the field, with their names", async () => {
    const { id } = await field("Auswahl", "single_select");
    const options = `${FIELDS}/${id}/options`;
    const its = { kind: "field", id, title: "Auswahl" };
    let option = "";
    expect(
      await changedBy(async () => {
        option = (await post(options, { name: "Rot" }, "owner")).id;
      }),
    ).toEqual([
      told({ ...its, before: { options: [] }, after: { options: ["Rot"] } }),
    ]);
    const change = (to: object) => () =>
      patch(options, "field_option", option, to);
    expect(await changedBy(change({ name: "Blau" }))).toEqual([
      told({
        ...its,
        ...{ before: { options: ["Rot"] }, after: { options: ["Blau"] } },
      }),
    ]);
    expect(await changedBy(change({ name: "Blau" }))).toEqual([]);
    expect(await changedBy(change({ after: null }))).toEqual([]);
    expect(await changedBy(change({ color: "teal" }))).toEqual([
      told({ ...its, before: {}, after: { optionColor: "changed" } }),
    ]);
    expect(await changedBy(change({ icon: "star" }))).toEqual([
      told({ ...its, before: {}, after: { optionIcon: "changed" } }),
    ]);
    expect(await changedBy(change({ active: false }))).toEqual([
      told({
        ...its,
        before: { options: ["Blau"], inactiveOptions: [] },
        after: { options: [], inactiveOptions: ["Blau"] },
      }),
    ]);
  });

  it("tells of a conversion, not of the default values that follow", async () => {
    const { id } = await field("Wandel", "text");
    await post(
      `/projects/${place.open}/fields`,
      { fieldId: id, defaultValue: "Alpha" },
      "manager",
    );
    const its = { kind: "field", id, title: "Wandel" };
    expect(await changedBy(() => convert(id, "single_select"))).toEqual([
      told({ ...its, before: { options: [] }, after: { options: ["Alpha"] } }),
      told({
        ...its,
        ...{ before: { type: "text" }, after: { type: "single_select" } },
      }),
    ]);
    expect(await changedBy(() => convert(id, "text"))).toEqual([
      told({
        ...its,
        ...{ before: { type: "single_select" }, after: { type: "text" } },
      }),
      told({
        ...its,
        before: { options: ["Alpha"], inactiveOptions: [] },
        after: { options: [], inactiveOptions: ["Alpha"] },
      }),
    ]);
  });

  it("tells at a project that it is used there and how, of the default only that", async () => {
    const { id } = await field("Bindung", "text");
    const fields = `/projects/${place.open}/fields`;
    const its = {
      ...{ kind: "field", id, title: "Bindung", place: place.open },
      account: ids.manager,
    };
    let bound = "";
    expect(
      await changedBy(async () => {
        const input = { fieldId: id, defaultValue: "Geheim" };
        bound = (await post(fields, input, "manager")).id;
      }),
    ).toEqual([
      told({
        ...{ ...its, before: null },
        after: {
          target: "task",
          required: false,
          alwaysShown: false,
          defaultValue: "set",
        },
      }),
    ]);
    const change = (to: object) => () =>
      patch(fields, "project_field", bound, to, "manager");
    expect(
      await changedBy(change({ required: true, defaultValue: "Anders" })),
    ).toEqual([
      told({
        ...its,
        before: { required: false },
        after: { required: true, defaultValue: "changed" },
      }),
    ]);
    expect(await changedBy(change({ defaultValue: "Anders" }))).toEqual([]);
    expect(await changedBy(change({ after: null }))).toEqual([]);
    expect(await changedBy(change({ defaultValue: null }))).toEqual([
      told({ ...its, before: {}, after: { defaultValue: "removed" } }),
    ]);
    expect(
      await changedBy(async () =>
        refusal(
          await call("PATCH", `${fields}/${bound}`, "member", {
            ...{ version: versionOf("project_field", bound), required: false },
          }),
          403,
          "forbidden",
        ),
      ),
    ).toEqual([]);
  });

  it("of one project is told at that place", async () => {
    let id = "";
    expect(
      await changedBy(async () => {
        const input = { name: "Eigenes", type: "text", projectId: place.open };
        id = (await post(FIELDS, input, "manager")).id;
      }),
    ).toEqual([
      told({ kind: "field", id, place: place.open, account: ids.manager }),
    ]);
  });

  it("tells that a field of a project became one of the workspace, and nothing of the project", async () => {
    const { id: at } = await newPlace("project", "Mit Feld");
    enter("project", at, "owner", "manager");
    const { id } = await post(
      FIELDS,
      { name: "Aufsteiger", type: "text", projectId: at },
      "owner",
    );
    expect(
      await changedBy(async () =>
        ok(
          await call("POST", `${FIELDS}/${id}/promotion`, "owner", {
            version: versionOf("field_definition", id),
          }),
        ),
      ),
    ).toEqual([
      told({
        ...{ kind: "field", id, title: "Aufsteiger" },
        ...{ before: { scope: "project" }, after: { scope: "workspace" } },
      }),
    ]);
  });

  it("tells at a project that it got a field of its own in place of another one", async () => {
    const { id } = await field("Abgelöst", "single_select", {
      options: [{ name: "Rot" }],
    });
    await post(
      `/projects/${place.open}/fields`,
      { fieldId: id, required: true },
      "manager",
    );
    let own = "";
    const changes = await changedBy(async () => {
      const answer = await ok<{ field: { id: string } }>(
        await call("POST", `${FIELDS}/${id}/detachment`, "manager", {
          ...{ projectId: place.open },
          version: versionOf("field_definition", id),
        }),
      );
      own = answer.field.id;
    });
    const at = {
      ...{ kind: "field", title: "Abgelöst", place: place.open },
      account: ids.manager,
    };
    const binding = { target: "task", required: true, alwaysShown: false };
    expect(changes).toEqual([
      told({
        ...{ ...at, id: own, before: null },
        after: { name: "Abgelöst", type: "single_select", archived: false },
      }),
      told({
        ...{ ...at, id: own },
        ...{ before: { options: [] }, after: { options: ["Rot"] } },
      }),
      told({ ...at, id, before: binding, after: null }),
      told({ ...at, id: own, before: null, after: binding }),
    ]);
  });

  it("tells of being deleted and restored, and not that projects got a field of their own", async () => {
    const { id } = await field("Gelöscht", "single_select", {
      options: [{ name: "Rot" }, { name: "Blau" }],
    });
    await post(`/projects/${place.open}/fields`, { fieldId: id }, "manager");
    const its = { kind: "field", id, title: "Gelöscht" };
    const discard = async (path: string, table: string, of: string) =>
      ok(
        await call("DELETE", `${path}/${of}`, "owner", undefined, {
          "If-Match": String(versionOf(table, of)),
        }),
      );
    const [red] = (
      await ok<{ data: { id: string }[] }>(
        await call("GET", `${FIELDS}/${id}/options`, "owner"),
      )
    ).data;
    expect(
      await changedBy(() =>
        discard(`${FIELDS}/${id}/options`, "field_option", red!.id),
      ),
    ).toEqual([
      told({ ...its, before: { options: ["Rot"] }, after: { options: [] } }),
    ]);
    const state = { name: "Gelöscht", type: "single_select", archived: false };
    expect(
      await changedBy(() => discard(FIELDS, "field_definition", id)),
    ).toEqual([told({ ...its, before: state, after: null })]);
    expect(
      await changedBy(async () =>
        ok(
          await call("POST", `${FIELDS}/${id}/restore`, "owner", {
            version: versionOf("field_definition", id),
          }),
        ),
      ),
    ).toEqual([told({ ...its, before: null, after: state })]);
  });

  it("tells nothing of a personal area", async () => {
    const { id } = await field("Für alle", "text");
    await ok(await call("PUT", `${base}/personal-area`, "manager"));
    expect(
      await changedBy(async () => {
        const { id: own } = await post(`${base}/projects`, {
          ...{ name: "Privat", personal: true },
        });
        await post(`/projects/${own}/fields`, { fieldId: id }, "manager");
        const its = await post(FIELDS, {
          ...{ name: "Nur dort", type: "single_select", projectId: own },
        });
        await post(`${FIELDS}/${its.id}/options`, { name: "Privat" });
        await patch(
          FIELDS,
          "field_definition",
          its.id,
          { name: "Ganz privat" },
          "manager",
        );
      }),
    ).toEqual([]);
  });
});

describe("reading", () => {
  beforeAll(async () => {
    await post(
      FIELDS,
      { name: HIDDEN_FIELD, type: "text", projectId: place.hidden },
      "manager",
    );
  });

  it("hides from an admin what is of a place that the admin does not see", async () => {
    const settings = { actions: ["settings" as const] };
    const byOwner = await readLog("owner", settings);
    expect(byOwner).toContainEqual(
      expect.objectContaining({
        ...{ kind: "field", hidden: false, title: HIDDEN_FIELD },
      }),
    );
    const byAdmin = await readLog("admin", settings);
    expect(byAdmin).toHaveLength(byOwner.length);
    expect(byAdmin).toContainEqual(
      expect.objectContaining({
        ...{ kind: "field", hidden: true, id: null, title: null },
        ...{ before: null, after: null, places: [] },
      }),
    );
    const text = JSON.stringify(byAdmin);
    expect(text).not.toContain(HIDDEN_FIELD);
    expect(text).not.toContain(place.hidden);
    expect(await readLog("admin", { search: HIDDEN_FIELD })).toEqual([]);
  });

  it("is closed to members, strangers and those of another workspace", async () => {
    for (const who of ["manager", "member", "stranger", "outsider"] as const) {
      await expect(readLog(who), who).rejects.toThrow();
    }
    await expect(readLog("owner", {}, ws.other)).rejects.toThrow();
    expect(await readLog("outsider", {}, ws.other)).toEqual([]);
  });
});
