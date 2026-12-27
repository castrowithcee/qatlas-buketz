import { createHash, randomInt, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  changeOwnEntry,
  changePublicAppEditLinks,
  changePublicAppLimits,
  createBaseApp,
  deleteBaseApp,
  endPublicApp,
  getPublicAppState,
  giveAppAccess,
  issueFormChallenge,
  makeAppPublic,
  previewPublicApp,
  publishBaseApp,
  readOwnEntry,
  restoreBaseApp,
  saveBaseAppDraft,
  sendPublicForm,
  type AppFormPlace,
  type ChangeOwnEntryResult,
  type EditLink,
  type OwnEntry,
} from "@/lib/apps";
import type { AppDocument } from "@/lib/apps/format";
import { publicAppDataPath } from "@/lib/auth/routes";
import { createBaseAutomation, removeBaseAutomation } from "@/lib/automations";
import {
  changeBaseEntry,
  createBase,
  deleteBaseEntry,
  getBaseEntry,
  listBaseHistory,
  restoreBaseEntry,
} from "@/lib/bases";
import type { AltchaChallenge } from "@/lib/bot-protection/challenge";
import { solveBotChallenge } from "@/lib/bot-protection/solve";
import { createBlockId } from "@/lib/pages/format/ids";
import { createApiTokenValue } from "@/lib/tokens/token";
import { got, type Table } from "./bases-papierkorb-daten";
import {
  addEntry,
  addField,
  countOf,
  newTable,
  secured,
} from "./bases-persoenlich-daten";
import {
  acting,
  actor,
  admin,
  ids,
  role,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, compose, psqlSession, startWorker, waitFor } from "./stack";

// Changing what was sent without an account, with the secret of a link. The operations run against the runtime role
// through psql-db.ts, the last part goes through the routes. The owner manages the base, the admin reads it, the
// colleague may edit in the app, the member and the outsider have nothing of it.
vi.mock("@/lib/db", async () => import("./psql-db"));

const owner = actor("owner");
const HIDDEN = `Verborgen${randomInt(1e9)}`;
const SENT = { status: "sent" };
const NOT_FOUND = { status: "not_found" };
const CLOSED = { status: "closed" };

let base: string;
let orders: Table;
let wines: Table;
const field = {} as Record<
  "amount" | "double" | "who" | "wine" | "seat" | "hint" | "note",
  string
>;
const wine = {} as Record<"riesling" | "barbera", string>;
let app: string;
let otherApp: string;
/** Of the draft of the app. */
let version = 1;
const page = createBlockId();
const block = { form: createBlockId(), second: createBlockId() };

type Asked = { fieldId: string; required?: boolean };
const allFields = (): Asked[] => [
  { fieldId: orders.name, required: true },
  ...(["amount", "who", "wine", "seat"] as const).map((name) => ({
    fieldId: field[name],
  })),
];
const documentOf = (
  fields = allFields(),
  forms: string[] = [block.form, block.second],
): AppDocument =>
  ({
    version: 1,
    pages: [
      {
        ...{ id: page, name: "Bestellen", kind: "free" },
        blocks: forms.map((id, y) => ({
          ...{ id, x: 0, y, w: 12, h: 1, type: "form", tableId: orders.id },
          fields,
          presets: [{ fieldId: field.hint, value: HIDDEN }],
        })),
      },
    ],
  }) as unknown as AppDocument;
async function publish(document: AppDocument) {
  version = got(
    await saveBaseAppDraft(owner, base, app, { version, document }),
    "saved",
  ).draft.version;
  got(await publishBaseApp(owner, base, app, { version }), "published");
}

const at = (blockId = block.form, appId = app): AppFormPlace => ({
  ...{ appId, pageId: page, blockId },
});
/** One that nobody else here has, so that the limits stay out of the way. */
const someAddress = () =>
  `10.${randomInt(100, 200)}.${randomInt(256)}.${randomInt(1, 255)}`;
const headersOf = (address = someAddress()) =>
  new Headers({ "x-forwarded-for": address });

/** What the browser sends along, as if the form had been opened a while ago. */
async function prove(
  kind: "app-form" | "app-own-entry",
  place = at(),
  age = 3_000,
): Promise<string> {
  let challenge: AltchaChallenge;
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() - age });
  try {
    const issued = got(await issueFormChallenge(place, kind), "ok");
    challenge = issued.challenge as AltchaChallenge;
  } finally {
    vi.useRealTimers();
  }
  return (await solveBotChallenge(challenge))!;
}
type Values = Record<string, unknown>;
const titled = (title: string): Values => ({ [orders.name]: title });

async function sendRequest(values: Values, trap = "", place = at()) {
  const input = { values, proof: await prove("app-form", place), trap };
  const request = { key: randomUUID(), body: JSON.stringify(input) };
  return () =>
    sendPublicForm(place, input, { ...request, headers: headersOf() });
}
const idOf = (title: string) =>
  sql(
    `SELECT id FROM app.base_entry_with_trash WHERE table_id = '${orders.id}' AND doc ->> '${orders.name}' = '${title}'`,
  );
/** Sends the form, with the secret that this gives and the entry that it becomes. */
async function sent(title: string, values: Values = {}, place = at()) {
  const send = await sendRequest({ ...titled(title), ...values }, "", place);
  const { editLink } = got(await send(), "sent");
  return { ...(editLink as EditLink), id: idOf(title) };
}
const read = (secret: string, place = at()) =>
  readOwnEntry(place, secret, headersOf());
const opened = async (secret: string): Promise<OwnEntry> =>
  got(await read(secret), "ok").entry;

type Changing = {
  state?: string;
  proof?: string;
  key?: string;
  trap?: string;
  place?: AppFormPlace;
  address?: string;
};
async function change(
  secret: string,
  values: Values,
  { place = at(), key = randomUUID(), trap = "", ...more }: Changing = {},
): Promise<ChangeOwnEntryResult> {
  const input = {
    ...{ secret, values, trap },
    state: more.state ?? (await opened(secret)).state,
    proof: more.proof ?? (await prove("app-own-entry", place)),
  };
  const body = JSON.stringify(input);
  const headers = headersOf(more.address);
  return changeOwnEntry(place, input, { headers, key, body });
}

type Stored = {
  doc: Record<string, unknown>;
  version: number;
  by: string | null;
};
const stored = (id: string) =>
  JSON.parse(
    sql(
      `SELECT json_build_object('doc', e.doc, 'version', e.version, 'by', e.updated_by) FROM app.base_entry_with_trash e WHERE e.id = '${id}'`,
    ),
  ) as Stored;
const entriesToday = async () =>
  got(await getPublicAppState(owner, base, app), "ok").limits!.entriesToday;
async function expectSame(id: string, what: () => Promise<unknown>) {
  const all = async () => [stored(id), await entriesToday()];
  const before = await all();
  await what();
  expect(await all()).toEqual(before);
}
const links = (condition = "true") =>
  countOf("base_app_edit_link", `t.app_id = '${app}' AND ${condition}`);
const allow = async (isOn: boolean, days = 14) =>
  got(
    await changePublicAppEditLinks(owner, base, app, { isOn, days }),
    "changed",
  );
async function open(appId = app) {
  const { token } = got(
    await previewPublicApp(owner, base, appId),
    "ok",
  ).preview;
  got(await makeAppPublic(owner, base, appId, { token }), "public");
}
/** While the statement holds, and with what takes it back. */
async function during(
  statement: string,
  back: string,
  look: () => Promise<void>,
) {
  admin(statement);
  try {
    await look();
  } finally {
    admin(back);
  }
}

beforeAll(async () => {
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  setUp();
  secured(ids.owner);
  base = got(await createBase(owner, ws.own, { name: "Lager" }), "created").base
    .id;
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${ws.own}', 'base', '${ids.admin}', ${role("project_viewer")});`);
  wines = await newTable(owner, base, "Weine");
  orders = await newTable(owner, base, "Bestellungen");
  const add = async (
    key: keyof typeof field,
    input: Omit<Parameters<typeof addField>[2], "name">,
  ) => {
    field[key] = (
      await addField(owner, orders, { name: `Feld ${key}`, ...input })
    ).id;
  };
  await add("amount", { type: "number" });
  await add("double", {
    type: "formula",
    formula: { stored: `{#${field.amount}} * 2` },
  });
  await add("who", { type: "person" });
  await add("wine", {
    type: "link",
    link: { kind: "entry", tableId: wines.id, multiple: true },
  });
  // Each wine has one of these at most.
  await add("seat", {
    type: "link",
    link: {
      ...{ kind: "entry", tableId: wines.id, multiple: false },
      otherSide: { name: "Platz", multiple: false },
    },
  });
  await add("hint", { type: "text" });
  await add("note", { type: "text" });
  wine.riesling = await addEntry(owner, wines, { [wines.name]: "Riesling" });
  wine.barbera = await addEntry(owner, wines, { [wines.name]: "Barbera" });
  for (const name of ["Weinprobe", "Zweite"]) {
    const { id } = got(
      await createBaseApp(owner, base, { name, document: documentOf() }),
      "created",
    ).app;
    got(await publishBaseApp(owner, base, id, { version: 1 }), "published");
    await open(id);
    if (name === "Weinprobe") app = id;
    else otherApp = id;
  }
  got(
    await giveAppAccess(owner, base, app, {
      ...{ holder: { accountId: ids.colleague }, level: "edit" },
    }),
    "granted",
  );
}, 180_000);
afterAll(tearDown);

describe("a link to change what was sent", () => {
  it("is given only where the app says so, which those decide who make it public", async () => {
    const state = async () =>
      got(await getPublicAppState(owner, base, app), "ok").editLinks;
    expect(await state()).toEqual({ isOn: false, days: 14 });
    expect(await (await sendRequest(titled("Ohne Link")))()).toEqual(SENT);
    expect(links()).toBe(0);
    expect(await issueFormChallenge(at(), "app-own-entry")).toEqual(NOT_FOUND);

    const set = (who = owner, days = 30) =>
      changePublicAppEditLinks(who, base, app, { isOn: true, days });
    for (const days of [0, 91, 1.5]) {
      expect(await set(owner, days)).toEqual({ status: "invalid_days" });
    }
    const tokenId = randomUUID();
    const { hash, displayPrefix } = createApiTokenValue();
    admin(`INSERT INTO app.api_token (id, user_id, name, token_hash, prefix)
  VALUES ('${tokenId}', '${ids.owner}', 't', '${hash}', '${displayPrefix}');`);
    expect(await set({ ...owner, tokenId })).toEqual({ status: "forbidden" });
    expect(await set(actor("admin"))).toEqual({ status: "forbidden" });
    const directly = `WITH x AS (UPDATE app.base_app_public SET edit_links = true WHERE app_id = '${app}' RETURNING 1) SELECT count(*) FROM x;`;
    for (const n of ["member", "colleague", "outsider"] as const) {
      expect(await set(actor(n)), n).toEqual(NOT_FOUND);
      expect(acting(n, directly).trim(), n).toBe("0");
    }
    expect(await state()).toEqual({ isOn: false, days: 14 });
    expect(await set()).toEqual({ status: "changed" });
    expect(await state()).toEqual({ isOn: true, days: 30 });
    await allow(true);
  });

  it("opens what the form asks for, and nothing else of the entry", async () => {
    const { secret, until, id } = await sent("Clara", {
      [field.amount]: 2,
      [field.wine]: [wine.riesling],
    });
    const left = Date.parse(until) - Date.now();
    expect(Math.round(left / 86_400_000)).toBe(14);
    const entry = await opened(secret);
    expect(entry).toEqual({
      values: {
        ...titled("Clara"),
        [field.amount]: 2,
        [field.wine]: [{ id: wine.riesling, name: "Riesling" }],
      },
      state: expect.any(String),
      ...{ until, closed: false },
    });
    admin(
      `UPDATE app.base_entry SET doc = doc || '{"${field.who}": "${ids.owner}"}' WHERE id = '${id}';`,
    );
    const said = JSON.stringify(await opened(secret));
    for (const word of [
      ...[HIDDEN, id, base, ws.own, orders.id, ids.owner, "version"],
      ...[field.who, field.hint, field.double, field.note, "createdAt"],
    ]) {
      expect(said, word).not.toContain(word);
    }
  });

  it("is told once, and stored nowhere so that it could be read", async () => {
    const send = await sendRequest(titled("Yves"));
    const { editLink } = got(await send(), "sent");
    const { secret } = editLink!;
    // The answer to the first one got lost.
    expect(await send()).toEqual({ ...SENT, editLink });
    expect(await Promise.all([send(), send()])).toEqual([
      ...[1, 2].map(() => ({ ...SENT, editLink })),
    ]);
    expect(Buffer.from(secret, "base64url").length).toBeGreaterThanOrEqual(16);
    const hash = createHash("sha256").update(secret).digest("hex");
    expect(links(`t.secret_hash = '${hash}'`)).toBe(1);
    const tablesWith = (text: string) =>
      sql(`SELECT string_agg(c.relname, ',') FROM pg_class c
 WHERE c.relnamespace = 'app'::regnamespace AND c.relkind = 'r'
   AND (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM app.%I x WHERE strpos(x::text, %L) > 0', c.relname, '${text}'), false, true, '')))[1]::text <> '0'`);
    expect(tablesWith(hash)).toBe("base_app_edit_link");
    expect(tablesWith(secret)).toBe("");
  });

  it("looks the same to a program, but leads nowhere", async () => {
    const send = await sendRequest(titled("Falle"), "x");
    const { editLink } = got(await send(), "sent");
    expect(editLink).toEqual({
      ...{ secret: expect.any(String), until: expect.any(String) },
    });
    expect(await read(editLink!.secret)).toEqual(NOT_FOUND);
    expect(idOf("Falle")).toBe("");
  });

  it("is good for its own form alone, and a wrong one is always answered the same", async () => {
    const { secret, id } = await sent("Eigene");
    const other = await sent("Andere Anmeldung");
    const { state } = await opened(secret);
    await expectSame(id, async () => {
      for (const [wrong, place] of [
        [secret, at(block.second)],
        [secret, at(block.form, otherApp)],
        [secret, at(createBlockId())],
        [secret, at(block.form, randomUUID())],
        [secret, { ...at(), pageId: createBlockId() }],
        [`${secret.slice(0, -4)}AAAA`, at()],
        ["", at()],
        ["x' OR true", at()],
      ] as [string, AppFormPlace][]) {
        expect(await read(wrong, place), wrong).toEqual(NOT_FOUND);
        const proof = "";
        expect(
          (await change(wrong, titled("Fremd"), { place, state, proof }))
            .status,
        ).toMatch(/^(not_found|expired)$/);
      }
      const wrong = `${secret.slice(0, -4)}AAAA`;
      expect(await change(wrong, titled("Fremd"), { state })).toEqual(
        NOT_FOUND,
      );
      // The state of another entry is none of this one.
      expect(
        await change(secret, titled("Fremd"), {
          state: (await opened(other.secret)).state,
        }),
      ).toMatchObject({ status: "conflict" });
    });
  });

  it("holds back who tries many", async () => {
    const { secret } = await sent("Geraten");
    const headers = headersOf();
    const wrong = `${secret.slice(0, -4)}AAAA`;
    for (let n = 0; n < 20; n++) {
      expect(await readOwnEntry(at(), wrong, headers)).toEqual(NOT_FOUND);
    }
    const wait = { status: "wait", seconds: expect.any(Number) };
    expect(await readOwnEntry(at(), wrong, headers)).toEqual(wait);
    expect(await readOwnEntry(at(), secret, headers)).toEqual(wait);
    // Whoever knows it is not counted.
    const others = headersOf();
    for (let n = 0; n < 25; n++) {
      expect(await readOwnEntry(at(), secret, others)).toMatchObject({
        status: "ok",
      });
    }
  });
});

describe("a change of what was sent", () => {
  it("writes what differs, as somebody without an account, and sets off what a change does", async () => {
    const { secret, id } = await sent("Dora", {
      [field.amount]: 2,
      [field.wine]: [wine.riesling],
      [field.seat]: [wine.riesling],
    });
    // Somebody in the team has gone on with it. The fixed value of the form does not come back.
    const { version: known } = stored(id);
    got(
      await changeBaseEntry(owner, base, orders.id, id, {
        version: known,
        values: { [field.hint]: "Vom Team" },
      }),
      "changed",
    );
    const rule = got(
      await createBaseAutomation(owner, base, {
        trigger: {
          ...{ type: "entry.field_changed", tableId: orders.id },
          fieldId: field.amount,
        },
        action: { type: "set_field", fieldId: field.note, value: "Regel" },
      }),
      "created",
    ).automation;
    try {
      // The rule changes the entry as its account, so it must not run before the change has been looked at.
      compose(["stop", "worker"]);
      try {
        const count = await entriesToday();
        const seq = sql("SELECT COALESCE(max(seq), 0) FROM app.change");
        expect(
          await change(secret, {
            ...{ ...titled("Dora"), [field.amount]: 5 },
            ...{ [field.wine]: [wine.barbera], [field.seat]: [wine.riesling] },
          }),
        ).toEqual(SENT);
        // The entry and the run of the rule.
        expect(await entriesToday()).toBe(count + 2);
        const { doc, by } = stored(id);
        expect(by).toBeNull();
        expect(doc).toMatchObject({
          [field.amount]: 5,
          [field.hint]: "Vom Team",
        });
        expect(await getBaseEntry(owner, base, orders.id, id)).toMatchObject({
          withoutAccount: { app: { id: app } },
          values: { [field.double]: 10 },
        });
        expect((await opened(secret)).values).toMatchObject({
          [field.wine]: [{ id: wine.barbera, name: "Barbera" }],
          [field.seat]: [{ id: wine.riesling, name: "Riesling" }],
        });
        expect(
          sql(
            `SELECT count(*) FROM app.change WHERE seq > ${seq} AND object_type = 'base_entry' AND object_id = '${id}'`,
          ),
        ).not.toBe("0");
        const history = got(
          await listBaseHistory(owner, base, { limit: 10, after: null }),
          "ok",
        ).items;
        expect(history.map((line) => line.actor)).toContainEqual(
          expect.objectContaining({ withoutAccount: true, account: null }),
        );
        // What is not named is empty then, and the same once more is no change.
        expect(await change(secret, titled("Dora"))).toEqual(SENT);
        expect((await opened(secret)).values).toEqual(titled("Dora"));
        await expectSame(id, async () => {
          expect(await change(secret, titled("Dora"))).toEqual(SENT);
        });
      } finally {
        await startWorker();
      }
      expect(
        await waitFor(
          async () => stored(id).doc[field.note],
          (value) => value === "Regel",
          ...([30_000, 200] as const),
        ),
      ).toBe("Regel");
    } finally {
      // Left behind, it would change the entries of the tests that follow.
      got(
        await removeBaseAutomation(owner, base, rule.id, rule.version),
        "removed",
      );
    }
  }, 180_000);

  it("takes only what the form takes", async () => {
    const { secret, id } = await sent("Emil", { [field.amount]: 1 });
    await sent("Sitzt schon", { [field.seat]: [wine.barbera] });
    await expectSame(id, async () => {
      for (const [fieldId, value] of [
        [field.who, ids.owner],
        [field.hint, "x"],
        [field.note, "x"],
        [field.double, 3],
        [randomUUID(), "x"],
        [field.amount, "viele"],
        [field.wine, [id]],
        [field.wine, [randomUUID()]],
        [field.seat, [wine.barbera]],
        [orders.name, ""],
        [orders.name, null],
      ] as [string, unknown][]) {
        expect(
          await change(secret, { ...titled("Emil"), [fieldId]: value }),
          `${fieldId} ${String(value)}`,
        ).toEqual({ status: "invalid_value", fieldId });
      }
    });
  });

  it("tells of what the team has changed meanwhile, and overwrites nothing of it", async () => {
    const { secret, id } = await sent("Fritz", { [field.amount]: 1 });
    const { state } = await opened(secret);
    const team = async (values: Values) =>
      got(
        await changeBaseEntry(owner, base, orders.id, id, {
          ...{ version: stored(id).version, values },
        }),
        "changed",
      );
    // What the form does not ask for is nobody's business.
    await team({ [field.note]: "Intern" });
    expect((await opened(secret)).state).toBe(state);
    await team({ [field.amount]: 7 });
    const wanted = { ...titled("Fritz"), [field.amount]: 3 };
    let answer!: ChangeOwnEntryResult;
    await expectSame(id, async () => {
      answer = await change(secret, wanted, { state });
    });
    const { entry } = got(answer, "conflict");
    expect(entry).toEqual(await opened(secret));
    expect(entry.values[field.amount]).toBe(7);
    expect(await change(secret, wanted, { state: entry.state })).toEqual(SENT);
    expect(stored(id).doc[field.amount]).toBe(3);
  });

  it("has the same protection as sending, and a solution for itself", async () => {
    const { secret, id } = await sent("Gerda");
    const values = titled("Gerda H.");
    const { state } = await opened(secret);
    await expectSame(id, async () => {
      for (const proof of [
        ...["", "{}", await prove("app-form")],
        await prove("app-own-entry", at(block.second)),
      ]) {
        expect(await change(secret, values, { state, proof })).toEqual({
          status: "expired",
        });
      }
      expect(
        await change(secret, values, {
          ...{ state, proof: await prove("app-own-entry", at(), 0) },
        }),
      ).toMatchObject({ status: "wait" });
      expect(await change(secret, values, { state, trap: "x" })).toEqual(SENT);
    });
    const same = {
      ...{ state, proof: await prove("app-own-entry"), key: "k" },
    };
    expect(await change(secret, values, same)).toEqual(SENT);
    await expectSame(id, async () => {
      expect(await change(secret, values, same)).toEqual(SENT);
      expect(await change(secret, titled("Zweimal"), same)).toEqual({
        status: "expired",
      });
    });
  });

  it("counts against the limits of the address and of the day", async () => {
    const { secret } = await sent("Hugo");
    const limit = async (dailyEntries: number, addressEntries: number) =>
      got(
        await changePublicAppLimits(owner, base, app, {
          ...{ dailyEntries, addressEntries },
        }),
        "changed",
      );
    const address = someAddress();
    await limit(1_000, 1);
    expect(await change(secret, titled("Hugo 1"), { address })).toEqual(SENT);
    expect(await change(secret, titled("Hugo 2"), { address })).toMatchObject({
      status: "wait",
    });
    const proof = await prove("app-own-entry");
    await limit(await entriesToday(), 20);
    expect(await change(secret, titled("Hugo 3"), { proof })).toEqual({
      status: "full",
    });
    expect(await issueFormChallenge(at(), "app-own-entry")).toEqual({
      status: "full",
    });
    expect((await opened(secret)).values).toEqual(titled("Hugo 1"));
    await limit(1_000, 20);
  });

  it("goes by the version of the app that is published now", async () => {
    const { secret, id } = await sent("Ida", { [field.amount]: 1 });
    const { state } = await opened(secret);
    await publish(documentOf(allFields().slice(0, 1)));
    expect((await opened(secret)).values).toEqual(titled("Ida"));
    await expectSame(id, async () => {
      expect(
        await change(
          secret,
          { ...titled("Ida"), [field.amount]: 2 },
          { state },
        ),
      ).toEqual({ status: "invalid_value", fieldId: field.amount });
    });
    await publish(documentOf(allFields(), [block.second]));
    expect(await read(secret)).toEqual(NOT_FOUND);
    await publish(documentOf());
    expect((await opened(secret)).values).toMatchObject({ [field.amount]: 1 });
  });
});

describe("a link opens nothing", () => {
  let link: Awaited<ReturnType<typeof sent>>;
  beforeAll(async () => {
    link = await sent("Jana", { [field.amount]: 1 });
  });
  /** Neither to look at it nor to change it, with a challenge from before. */
  async function expectNothing() {
    const state = "x";
    expect(await read(link.secret)).toEqual(NOT_FOUND);
    expect((await issueFormChallenge(at(), "app-own-entry")).status).toMatch(
      /^(ok|not_found)$/,
    );
    const proof = await provenBefore;
    expect(await change(link.secret, titled("Zu"), { state, proof })).toEqual(
      NOT_FOUND,
    );
    expect(stored(link.id).doc).toMatchObject(titled("Jana"));
  }
  let provenBefore: Promise<string>;
  const nothingDuring = async (statement: string, back: string) => {
    provenBefore = prove("app-own-entry");
    await provenBefore;
    await during(statement, back, expectNothing);
    expect((await opened(link.secret)).values).toMatchObject(titled("Jana"));
  };

  it("while its entry lies in the trash", async () => {
    provenBefore = prove("app-own-entry");
    await provenBefore;
    got(
      await deleteBaseEntry(
        ...([owner, base, orders.id, link.id] as const),
        stored(link.id).version,
      ),
      "deleted",
    );
    await expectNothing();
    got(
      await restoreBaseEntry(
        ...([owner, base, orders.id, link.id] as const),
        stored(link.id).version,
      ),
      "restored",
    );
    expect((await opened(link.secret)).values).toMatchObject(titled("Jana"));
  });

  it("while the owner has switched public apps off, and in a deleted workspace", async () => {
    const allowed = (is: boolean) =>
      `UPDATE app.workspace_setting SET public_apps = ${is} WHERE workspace_id = '${ws.own}';`;
    await nothingDuring(allowed(false), allowed(true));
    await nothingDuring(
      `INSERT INTO app.deleted_workspace (workspace_id) VALUES ('${ws.own}');`,
      `DELETE FROM app.deleted_workspace WHERE workspace_id = '${ws.own}';`,
    );
  });

  it("while the app gives no links any more, and for no longer", async () => {
    provenBefore = prove("app-own-entry");
    await provenBefore;
    await allow(false);
    await expectNothing();
    await allow(true);
    expect((await opened(link.secret)).values).toMatchObject(titled("Jana"));
  });

  it("but is only read while the base is locked, restricted or archived", async () => {
    const set = (assignment: string) =>
      `UPDATE app.base SET ${assignment} WHERE id = '${base}';`;
    const proof = await prove("app-own-entry");
    const { state } = await opened(link.secret);
    for (const [on, off] of [
      ["protection = 'locked'", "protection = DEFAULT"],
      ["restricted = true", "restricted = false"],
      ["archived_at = now()", "archived_at = NULL"],
    ] as const) {
      await during(set(on), set(off), async () => {
        expect(await opened(link.secret)).toMatchObject({
          ...{ values: titled("Jana"), closed: true },
        });
        await expectSame(link.id, async () => {
          expect(
            await change(link.secret, titled("Zu"), { state, proof }),
          ).toEqual(CLOSED);
        });
        // Nor past what the server asks first.
        expect(
          psqlSession(
            "buketz_app",
            `SELECT app.change_app_own_entry_public('${app}', '${page}', '${block.form}', '${createHash("sha256").update(link.secret).digest("hex")}', '{}', '{}') ->> 'refused';`,
          ).trim(),
        ).toBe("closed");
      });
    }
  });

  it("once its time is over, and is forgotten then", async () => {
    const { secret, id } = await sent("Karl");
    const back = links();
    admin(
      `UPDATE app.base_app_edit_link SET expires_at = now() WHERE entry_id = '${id}';`,
    );
    expect(await read(secret)).toEqual(NOT_FOUND);
    expect(await change(secret, titled("Zu"), { state: "x" })).toEqual(
      NOT_FOUND,
    );
    admin("SELECT app.delete_old_public_form_counts();");
    expect(links()).toBe(back - 1);
    expect(links(`t.entry_id = '${id}'`)).toBe(0);
  });

  it("once its entry is gone for good", async () => {
    const { id } = await sent("Lena");
    admin(`DELETE FROM app.base_entry_with_trash WHERE id = '${id}';`);
    expect(links(`t.entry_id = '${id}'`)).toBe(0);
  });

  it("from the functions of the database by any account, or past them", () => {
    const hash = createHash("sha256").update(link.secret).digest("hex");
    const place = `'${app}', '${page}', '${block.form}'`;
    const calls = [
      `app.app_own_entry_public(${place}, '${hash}') IS NOT NULL`,
      `NOT app.hold_app_own_entry_public(${place}, '${hash}', '{}') ? 'refused'`,
      `NOT app.change_app_own_entry_public(${place}, '${hash}', '{"${field.amount}": 9}', '{}') ? 'refused'`,
    ];
    const statements = calls.map((it) => `SELECT ${it};`).join("\n");
    expect(
      psqlSession("buketz_app", `BEGIN;\n${statements}\nROLLBACK;`)
        .trim()
        .split("\n"),
    ).toEqual(["t", "t", "t"]);
    const keep = `app.keep_app_edit_link_public(${place}, '${link.id}', '${"0".repeat(64)}')`;
    for (const n of [
      ...(["owner", "admin", "member", "colleague", "friend"] as const),
      ...(["outsider", "instance"] as const),
    ] satisfies Name[]) {
      expect(acting(n, statements).trim().split("\n"), n).toEqual(
        Array(3).fill("f"),
      );
      expect(acting(n, `SELECT ${keep};`), n).toContain("through the form");
    }
    // Neither without a secret nor for an entry of before, or a field that the form does not ask for.
    expect(
      psqlSession(
        "buketz_app",
        `SELECT app.app_own_entry_public(${place}, NULL) IS NULL, app.hold_app_own_entry_public(${place}, NULL, '{}') ->> 'refused';`,
      ).trim(),
    ).toBe("t|not_found");
    expect(psqlSession("buketz_app", `SELECT ${keep};`)).toContain(
      "through the form",
    );
    for (const [values, linked] of [
      [`{"${field.note}": "x"}`, "{}"],
      [`{"${field.who}": "${ids.owner}"}`, "{}"],
      [`{"${field.wine}": "x"}`, "{}"],
      ["{}", `{"${field.note}": []}`],
    ]) {
      expect(
        psqlSession(
          "buketz_app",
          `SELECT app.change_app_own_entry_public(${place}, '${hash}', '${values}', '${linked}');`,
        ),
      ).toContain("not a field that the form asks for");
    }
    for (const statement of [
      "SELECT * FROM app.base_app_edit_link",
      "DELETE FROM app.base_app_edit_link",
      `SELECT app.own_entry('${app}', '${page}', '${block.form}', '${orders.id}', '${hash}')`,
      "SELECT app.own_entry_values(NULL, NULL)",
      `SELECT app.hold_public_form(${place}, '{}', '${hash}')`,
      `SELECT app.change_entries('${orders.id}', '[]', NULL)`,
    ]) {
      expect(acting("owner", `${statement};`), statement).toContain(
        "permission denied",
      );
    }
  });

  it("once the app was only for those who are invited, also when it is public again", async () => {
    const { secret } = await sent("Mona");
    got(await endPublicApp(owner, base, app), "ended");
    expect(await read(secret)).toEqual(NOT_FOUND);
    await open();
    await allow(true);
    expect(await read(secret)).toEqual(NOT_FOUND);
    expect(links()).toBe(0);
  });

  it("once the app was in the trash", async () => {
    const { secret } = await sent("Nele");
    const versionOf = () =>
      Number(sql(`SELECT version FROM app.base_app WHERE id = '${app}'`));
    got(await deleteBaseApp(owner, base, app, versionOf()), "deleted");
    expect(await read(secret)).toEqual(NOT_FOUND);
    got(await restoreBaseApp(owner, base, app, versionOf()), "restored");
    await open();
    await allow(true);
    expect(await read(secret)).toEqual(NOT_FOUND);
  });
});

describe("the routes of what was sent", () => {
  const path = (rest: string, blockId = block.form) =>
    `${publicAppDataPath(app)}/pages/${page}/blocks/${blockId}/${rest}`;
  const visit = (to: string, init: RequestInit = {}) =>
    fetch(new URL(to, baseUrl), {
      redirect: "manual",
      ...init,
      headers: { "X-Forwarded-For": someAddress(), ...init.headers },
    });
  const post = (to: string, body: unknown, headers = {}) =>
    visit(to, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...{ Origin: new URL(baseUrl).origin, "Idempotency-Key": "k" },
        ...headers,
      },
      body: JSON.stringify(body),
    });
  async function solved(to: string) {
    const challenge = (await (await visit(path(to))).json()) as AltchaChallenge;
    const proof = await solveBotChallenge(challenge);
    await new Promise((resolve) => setTimeout(resolve, challenge.waitMs));
    return { proof, trap: "" };
  }

  it("take the secret in the body of a request from the app, and from nowhere else", async () => {
    const body = {
      values: titled("Über das Netz"),
      ...(await solved("challenge")),
    };
    const answer = await post(path("submissions"), body);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const { editLink } = (await answer.json()) as { editLink: EditLink };
    const again = await post(path("submissions"), body);
    expect(await again.json()).toEqual({ editLink });

    const { secret } = editLink;
    const foreign = { Origin: "https://evil.test" };
    expect((await post(path("own-entry"), { secret }, foreign)).status).toBe(
      403,
    );
    const found = await post(path("own-entry"), { secret });
    expect(found.status).toBe(200);
    expect(found.headers.get("referrer-policy")).toBe("no-referrer");
    expect(found.headers.getSetCookie()).toEqual([]);
    const { state, values } = (await found.json()) as OwnEntry;
    expect(values).toEqual(titled("Über das Netz"));
    const change = {
      ...{ secret, state, values: titled("Geändert") },
      ...(await solved("own-entry/challenge")),
    };
    expect(
      (await post(path("own-entry/changes"), change, foreign)).status,
    ).toBe(403);
    expect((await post(path("own-entry/changes"), change)).status).toBe(204);
    expect(idOf("Geändert")).not.toBe("");

    const none = await post(path("own-entry"), { secret: "x" });
    expect(none.status).toBe(404);
    const text = await none.text();
    for (const [to, input] of [
      [path("own-entry", block.second), { secret }],
      [path("own-entry", createBlockId()), { secret }],
      [path("own-entry").replace(app, otherApp), { secret }],
      [path("own-entry").replace(app, randomUUID()), { secret }],
      [path("own-entry"), { secret: `${secret.slice(0, -4)}AAAA` }],
    ] as const) {
      const other = await post(to, input);
      expect(other.status).toBe(404);
      expect(await other.text()).toBe(text);
    }
    // Not in an address, where it would stand in logs.
    expect((await visit(path(`own-entry?secret=${secret}`))).status).toBe(404);
  });
});
