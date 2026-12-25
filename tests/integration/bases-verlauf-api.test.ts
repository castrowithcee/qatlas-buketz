import { randomUUID } from "node:crypto";
import { decode } from "@toon-format/toon";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  convertBaseField,
  previewBaseConversion,
  type BaseHistoryChange,
  type BaseHistoryLine,
  type BaseUndo,
  type BaseUndoPreview,
} from "@/lib/bases";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  addEntry,
  addField,
  admin,
  got,
  ids,
  manager,
  newTable,
  readEntry,
  send,
  sql,
  tearDown,
  trashOf,
  ws,
  type Name,
  type Table,
} from "./bases-papierkorb-daten";
import { lines, place, setUpHistory } from "./bases-verlauf-daten";
import { waitFor } from "./stack";

// The history of a base through the API, with the key of a client for several requests. Who asks is an agent with a
// token of the account.
vi.mock("@/lib/db", async () => import("./psql-db"));

beforeAll(setUpHistory);
afterAll(tearDown);

/** The body of an answer with this status. */
async function answer<T>(
  response: Response | Promise<Response>,
  status = 200,
): Promise<T> {
  const { status: found, ...rest } = await Promise.resolve(response).then(
    async (one) => ({
      status: one.status,
      body: one.status === 204 ? null : await one.json(),
    }),
  );
  expect(found, JSON.stringify(rest.body)).toBe(status);
  return rest.body as T;
}
type Page<T> = { data: T[]; nextCursor: string | null };
const read = <T>(path: string, who: Name = "editor", status = 200) =>
  answer<T>(send("GET", path, who), status);
const codeOf = async (response: Promise<Response>, status: number) =>
  (await answer<{ error: { code: string; field?: string } }>(response, status))
    .error;
const at = ({ base, id }: Table, rest = "") =>
  `/bases/${base}/tables/${id}/entries${rest}`;
const agentLines = async (base: string) =>
  (await lines(base)).filter(({ actor }) => actor.type === "agent");

describe("several requests", () => {
  it("are one operation with the same key, whatever they write", async () => {
    const table = await place("Schlüssel");
    const other = await newTable(table.base, "Orte");
    const { base, name } = table;
    const [a, b] = [
      await addEntry(table, { [name]: "a" }),
      await addEntry(table, { [name]: "b" }),
    ];
    const file = randomUUID();
    admin(`BEGIN;
INSERT INTO app.file (id, workspace_id, base_id, name) VALUES ('${file}', '${ws.own}', '${base}', 'plan.txt');
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state)
  VALUES ('${file}', '${ws.own}', 1, 'plan.txt', 'text/plain', 0, repeat('0', 64),
          'aa/bb/aabb${file.replaceAll("-", "").slice(4)}', 'unscanned');
COMMIT;`);
    const keyed = (
      method: "POST" | "PATCH" | "DELETE",
      path: string,
      body?: object,
      version?: number,
      who: Name = "editor",
    ) =>
      send(method, path, who, body, version, { "Operation-Key": "abgleich-7" });
    const { id: made } = await answer<{ id: string }>(
      keyed("POST", at(table), { values: { [name]: "neu" } }),
      201,
    );
    await answer(
      keyed("PATCH", at(table, `/${a}`), { values: { [name]: "a1" } }, 1),
    );
    await answer(
      keyed("POST", at(other, "/batch"), {
        entries: [
          { values: { [other.name]: "o1" } },
          { values: { [other.name]: "o2" } },
        ],
      }),
    );
    await answer(keyed("POST", at(table, `/${a}/attachments`), { file }), 201);
    await answer(keyed("DELETE", at(table, `/${a}/attachments/${file}`)), 204);
    await answer(keyed("POST", at(table, `/${a}/duplicate`)), 201);
    await answer(keyed("DELETE", at(table, `/${b}`), undefined, 1));
    await answer(
      keyed("POST", at(table, "/delete"), {
        entries: [{ id: made, version: 1 }],
      }),
    );
    await answer(
      keyed("POST", at(table, "/restore"), {
        entries: [{ id: made, version: 2 }],
      }),
    );
    await answer(
      keyed("POST", "/batch", {
        operations: ["x", "y"].map((title) => ({
          method: "POST",
          path: `/api/v1${at(table)}`,
          body: { values: { [name]: title } },
        })),
      }),
    );
    const [line, ...others] = await agentLines(base);
    expect(others).toEqual([]);
    expect(line).toMatchObject({
      created: 6,
      changed: 1,
      deleted: 1,
      operations: 1,
    });

    // Somebody else can use the same key for something else.
    await answer(
      keyed(
        "POST",
        at(table),
        { values: { [name]: "fremd" } },
        undefined,
        "manager",
      ),
      201,
    );
    expect(await agentLines(base)).toHaveLength(2);
    for (const key of ["mit leer", "x".repeat(201)]) {
      const refused = await codeOf(
        send("POST", at(table), "editor", { values: {} }, undefined, {
          "Operation-Key": key,
        }),
        400,
      );
      expect(refused).toMatchObject({
        code: "invalid_request",
        field: "Operation-Key",
      });
    }
  });

  it("are one each without it, and a batch is always one", async () => {
    const table = await place("Batch");
    const { base, name } = table;
    const second = await place("Batch in einer anderen Base");
    const operations = [
      ...["a", "b", "c"].map((title) => ({
        method: "POST",
        path: `/api/v1${at(table)}`,
        body: { values: { [name]: title } },
      })),
      {
        method: "POST",
        path: `/api/v1${at(second)}`,
        body: { values: { [second.name]: "d" } },
      },
    ];
    const key = { "Idempotency-Key": randomUUID() };
    for (let round = 0; round < 2; round++) {
      const { results } = await answer<{ results: { status: number }[] }>(
        send("POST", "/batch", "editor", { operations }, undefined, key),
      );
      expect(results.map(({ status }) => status)).toEqual([201, 201, 201, 201]);
    }
    expect(await agentLines(base)).toMatchObject([
      { created: 3, operations: 1 },
    ]);
    expect(await agentLines(second.base)).toMatchObject([
      { created: 1, operations: 1 },
    ]);
    // The same again is another batch, on the same line.
    await answer(send("POST", "/batch", "editor", { operations }));
    await answer(send("POST", at(table), "editor", { values: {} }), 201);
    await answer(send("POST", at(table), "editor", { values: {} }), 201);
    expect(await agentLines(base)).toMatchObject([
      { created: 8, operations: 4 },
    ]);
  });
});

describe("the history", () => {
  it("is read in lines and in single values, by who may see it", async () => {
    const table = await place("Lesen");
    const { base, id, name } = table;
    const { id: note } = await addField(table, {
      name: "Notiz",
      type: "long_text",
    });
    const entry = await addEntry(table, { [name]: "a", [note]: "kurz" });
    const long = "x".repeat(1500);
    await answer(
      send(
        "PATCH",
        at(table, `/${entry}`),
        "editor",
        { values: { [note]: long } },
        1,
      ),
    );
    const history = `/bases/${base}/history`;
    const all = await read<Page<BaseHistoryLine>>(history);
    expect(all).toMatchObject({
      data: [
        {
          kind: "edit",
          actor: {
            type: "agent",
            tokenName: "Agent editor",
            account: { id: ids.editor },
          },
          tables: [{ id, name: "Waren" }],
          changed: 1,
          fields: [{ id: note, name: "Notiz" }],
        },
        { created: 1, actor: { type: "account", tokenId: null } },
      ],
      nextCursor: null,
    });
    const [line, made] = all.data as [BaseHistoryLine, BaseHistoryLine];
    const first = await read<Page<BaseHistoryLine>>(
      `${history}?limit=1&fields=id,changed`,
    );
    expect(first.data).toEqual([{ id: line.id, changed: 1 }]);
    const next = await read<Page<BaseHistoryLine>>(
      `${history}?limit=1&cursor=${first.nextCursor}`,
    );
    expect(next).toEqual({ data: [made], nextCursor: null });
    const toon = await send("GET", `${history}?format=toon`, "editor");
    expect(decode(await toon.text())).toEqual(JSON.parse(JSON.stringify(all)));
    const soon = new Date(Date.now() + 3_600_000).toISOString();
    for (const [filter, count] of [
      [`token=${line.actor.tokenId}`, 1],
      [`account=${ids.manager}`, 1],
      [`account=${ids.editor}`, 0],
      [`table=${id}`, 2],
      [`table=${randomUUID()}`, 0],
      [`to=${soon}`, 2],
      [`from=${soon}`, 0],
      [`from=${encodeURIComponent("2020-01-01T00:00:00+02:00")}`, 2],
    ] as const) {
      const { data } = await read<Page<BaseHistoryLine>>(
        `${history}?${filter}`,
      );
      expect(data, filter).toHaveLength(count);
    }
    for (const wrong of ["table=x", "from=gestern", "cursor=x", "person=x"]) {
      expect(
        (await codeOf(send("GET", `${history}?${wrong}`, "editor"), 400)).code,
      ).toBe("invalid_request");
    }

    const single = `${history}/${line.id}/entries`;
    const { data } = await read<Page<BaseHistoryChange>>(single);
    expect(data).toMatchObject([
      {
        entry: { id: entry, tableId: id, name: "a", deleted: false },
        kind: "changed",
        changes: [
          {
            field: { id: note },
            before: {
              value: "kurz",
              type: "long_text",
              names: null,
              cutFrom: null,
            },
            after: { value: "x".repeat(1000), cutFrom: 1500 },
          },
        ],
      },
    ]);
    const { operationId } = data[0]!;
    expect(
      (await read<Page<unknown>>(`${single}?operation=${operationId}`)).data,
    ).toHaveLength(1);
    expect(
      (await read<Page<unknown>>(`${single}?operation=${randomUUID()}`)).data,
    ).toEqual([]);
    const whole = `${history}/operations/${operationId}/entries/${entry}`;
    expect(await read(whole)).toMatchObject({
      changes: [{ after: { value: long, cutFrom: null } }],
    });
    const own = at(table, `/${entry}/history`);
    expect(await read(`${own}?fields=kind,line`)).toEqual({
      data: [
        {
          kind: "changed",
          line: { id: line.id, kind: "edit", actor: line.actor },
        },
        {
          kind: "created",
          line: { id: made.id, kind: "edit", actor: made.actor },
        },
      ],
      nextCursor: null,
    });

    for (const path of [
      history,
      single,
      whole,
      own,
      `${history}/${line.id}/undo-preview`,
    ]) {
      expect((await codeOf(send("GET", path, "reader"), 403)).code, path).toBe(
        "forbidden",
      );
      for (const who of ["plain", "stranger", "outsider"] as const) {
        expect(
          (await codeOf(send("GET", path, who), 404)).code,
          `${path} ${who}`,
        ).toBe("not_found");
      }
    }
    for (const path of [
      `${history}/${randomUUID()}/entries`,
      `${history}/${randomUUID()}/undo-preview`,
      `${history}/undos/${randomUUID()}`,
      `${history}/operations/${randomUUID()}/entries/${entry}`,
    ]) {
      expect((await codeOf(send("GET", path, "editor"), 404)).code, path).toBe(
        "not_found",
      );
    }
  });
});

describe("taking back", () => {
  it("does what the preview shows, once", async () => {
    const table = await place("Zurück");
    const { base, id, name } = table;
    const { id: count } = await addField(table, {
      name: "Menge",
      type: "number",
    });
    const [a, b] = [
      await addEntry(table, { [name]: "a", [count]: 1 }),
      await addEntry(table, { [name]: "b", [count]: 1 }),
    ];
    const { results } = await answer<{ results: { id: string }[] }>(
      send("POST", at(table, "/batch"), "editor", {
        entries: [
          { id: a, version: 1, values: { [count]: 2 } },
          { id: b, version: 1, values: { [count]: 2 } },
          { values: { [name]: "neu" } },
        ],
      }),
    );
    await answer(
      send(
        "PATCH",
        at(table, `/${b}`),
        "manager",
        { values: { [count]: 3 } },
        2,
      ),
    );
    const line = (await agentLines(base)).find(({ created }) => created === 1)!;
    const path = `/bases/${base}/history/${line.id}`;
    const preview = await read<BaseUndoPreview>(`${path}/undo-preview`);
    const expected = {
      total: 3,
      changed: 1,
      trashed: 1,
      restored: 0,
      kept: 1,
      reasons: [
        {
          entry: { id: b, tableId: id, name: "b", deleted: false },
          field: { id: count, name: "Menge", type: "number", deleted: false },
          reason: "changed",
        },
      ],
    };
    expect(preview).toEqual({ ...expected, state: expect.any(String) });

    const body = { state: preview.state };
    // A token that only reads.
    const { token, hash, displayPrefix } = createApiTokenValue();
    admin(
      `INSERT INTO app.api_token (user_id, name, token_hash, prefix, read_only) VALUES ('${ids.editor}', 'Nur lesen', '${hash}', '${displayPrefix}', true);`,
    );
    const only = { Authorization: `Bearer ${token}` };
    const reads = (method: "GET" | "POST", rest: string, sent?: object) =>
      send(method, `${path}/${rest}`, "editor", sent, undefined, only);
    expect((await codeOf(reads("POST", "undo", body), 403)).code).toBe(
      "token_read_only",
    );
    expect((await codeOf(reads("GET", "undo-preview"), 403)).code).toBe(
      "forbidden",
    );
    await answer(reads("GET", "entries"));
    for (const [who, status] of [
      ["reader", 403],
      ["plain", 404],
      ["outsider", 404],
    ] as const) {
      await codeOf(send("POST", `${path}/undo`, who, body), status);
    }
    expect(
      await codeOf(send("POST", `${path}/undo`, "editor", { state: "x" }), 400),
    ).toMatchObject({ field: "state" });
    await codeOf(send("POST", `${path}/undo`, "editor", {}), 400);
    expect((await readEntry(table, a)).values[count]).toBe(2);

    const key = { "Idempotency-Key": randomUUID() };
    const undo = () =>
      answer<BaseUndo>(
        send("POST", `${path}/undo`, "editor", body, undefined, key),
      );
    const done = await undo();
    expect(done).toMatchObject({
      ...expected,
      lineId: line.id,
      operationId: null,
      status: "done",
      reason: null,
      done: 3,
    });
    expect(await undo()).toEqual(done);
    expect(await read(`/bases/${base}/history/undos/${done.id}`)).toEqual(done);
    for (const [who, status] of [
      ["reader", 403],
      ["stranger", 404],
    ] as const) {
      await codeOf(
        send("GET", `/bases/${base}/history/undos/${done.id}`, who),
        status,
      );
    }
    expect((await readEntry(table, a)).values[count]).toBe(1);
    expect((await readEntry(table, b)).values[count]).toBe(3);
    expect(await trashOf(base)).toEqual([`entry ${results[2]!.id}`]);
    const [last] = (await read<Page<BaseHistoryLine>>(`/bases/${base}/history`))
      .data;
    expect(last).toMatchObject({
      id: done.historyLineId,
      kind: "undo",
      changed: 1,
      deleted: 1,
    });

    admin(`UPDATE app.base SET archived_at = now() WHERE id = '${base}';`);
    expect(
      (await codeOf(send("POST", `${path}/undo`, "editor", body), 409)).code,
    ).toBe("base_archived");
  });

  it("is refused for a conversion", async () => {
    const table = await place("Umgewandelt");
    const { base, id, name } = table;
    const { id: field } = await addField(table, { name: "Zahl", type: "text" });
    await addEntry(table, { [name]: "a", [field]: "1" });
    const { state } = got(
      await previewBaseConversion(manager, base, id, field, "number"),
      "ok",
    ).preview;
    got(
      await convertBaseField(manager, base, id, field, {
        type: "number",
        state,
      }),
      "started",
    );
    await waitFor(
      async () =>
        sql(
          `SELECT count(*) FROM app.base_conversion WHERE field_id = '${field}'`,
        ),
      (left) => left === "0",
      60_000,
      200,
    );
    const [line] = (await lines(base)).filter(
      ({ kind }) => kind === "conversion",
    );
    const path = `/bases/${base}/history/${line!.id}`;
    for (const response of [
      send("GET", `${path}/undo-preview`, "editor"),
      send("POST", `${path}/undo`, "editor", { state: "x" }),
    ]) {
      expect((await codeOf(response, 409)).code).toBe("not_undoable");
    }
  });
});
