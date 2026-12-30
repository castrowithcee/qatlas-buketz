import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  changePublicAppLimits,
  createBaseApp,
  deleteBaseApp,
  endPublicApp,
  getPublicAppState,
  giveAppAccess,
  issueFormChallenge,
  listPublicFormChoices,
  makeAppPublic,
  openPublicApp,
  previewPublicApp,
  publishBaseApp,
  sendAppForm,
  sendPublicForm,
  type AppFormPlace,
  type SendPublicFormResult,
} from "@/lib/apps";
import type { AppDocument } from "@/lib/apps/format";
import { publicAppDataPath } from "@/lib/auth/routes";
import { createBaseAutomation, removeBaseAutomation } from "@/lib/automations";
import {
  countEntriesWithoutAccount,
  createBase,
  deleteBaseEntry,
  deleteEntriesWithoutAccount,
  getBaseEntry,
  listBaseEntries,
  listBaseHistory,
  restoreBaseEntry,
  summarizeBaseEntries,
} from "@/lib/bases";
import type { AltchaChallenge } from "@/lib/bot-protection/challenge";
import { solveBotChallenge } from "@/lib/bot-protection/solve";
import { listNotifications } from "@/lib/notifications";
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
  call,
  ids,
  ok,
  role,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, psqlSession, waitFor } from "./stack";

// Sending the forms of a public app without an account. The operations run against the runtime role through psql-db.ts,
// the last part goes through the routes. The owner manages the base, the admin reads it, the colleague may edit in the
// app, the member and the outsider have nothing of it.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const owner = actor("owner");
const SECRET = `Vorgabe${run}`;
const SENT = { status: "sent" };
const NOT_FOUND = { status: "not_found" };
const CLOSED = { status: "closed" };
const EXPIRED = { status: "expired" };
const mailpitUrl =
  process.env.QATLAS_ONE_MAILPIT_URL ?? "http://mailpit.localhost:27000";

let base: string;
let elsewhere: string;
let orders: Table;
let wines: Table;
const field = {} as Record<
  "mail" | "amount" | "double" | "who" | "wine" | "bottle" | "hint" | "note",
  string
>;
const wine = {} as Record<"riesling" | "gone", string>;
let bottle: string;
let app: string;
let otherApp: string;
const page = createBlockId();
const block = {
  form: createBlockId(),
  second: createBlockId(),
  hidden: createBlockId(),
  button: createBlockId(),
};

const store = (): AppDocument => {
  const frame = (id: string, y: number) => ({ id, x: 0, y, w: 12, h: 1 });
  const form = { type: "form", tableId: orders.id };
  return {
    version: 1,
    pages: [
      {
        ...{ id: page, name: "Bestellen", kind: "free" },
        blocks: [
          {
            ...{ ...frame(block.form, 0), ...form },
            ...{ title: "Bestellung", thanks: "Danke." },
            fields: [
              { fieldId: orders.name, label: "Titel", required: true },
              ...(["mail", "amount", "who", "wine"] as const).map((name) => ({
                fieldId: field[name],
              })),
            ],
            presets: [{ fieldId: field.hint, value: SECRET }],
          },
          {
            ...{ ...frame(block.second, 1), ...form },
            fields: [{ fieldId: orders.name }],
          },
          {
            ...{ ...frame(block.hidden, 2), ...form, visibleTo: [] },
            fields: [{ fieldId: orders.name }],
          },
        ],
      },
    ],
  } as unknown as AppDocument;
};

const at = (blockId = block.form, appId = app): AppFormPlace => ({
  ...{ appId, pageId: page, blockId },
});
/** One that nobody else here has, so that the limits stay out of the way. */
const someAddress = () =>
  `10.${randomInt(100, 200)}.${randomInt(256)}.${randomInt(1, 255)}`;

/** What the browser sends along for the form, as if it had been opened `age` milliseconds ago. */
async function prove(place = at(), age = 3_000): Promise<string> {
  let challenge: AltchaChallenge;
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() - age });
  try {
    const issued = got(await issueFormChallenge(place), "ok");
    challenge = issued.challenge as AltchaChallenge;
  } finally {
    vi.useRealTimers();
  }
  return (await solveBotChallenge(challenge))!;
}
type Sending = {
  proof?: string;
  key?: string;
  trap?: string;
  address?: string;
  place?: AppFormPlace;
};
async function send(
  values: Record<string, unknown>,
  { place = at(), key = randomUUID(), trap = "", ...more }: Sending = {},
): Promise<SendPublicFormResult> {
  const input = { values, proof: more.proof ?? (await prove(place)), trap };
  const headers = new Headers({
    "x-forwarded-for": more.address ?? someAddress(),
  });
  const body = JSON.stringify(input);
  return sendPublicForm(place, input, { headers, key, body });
}
const titled = (title: string) => ({ [orders.name]: title });

type Stored = {
  id: string;
  doc: Record<string, unknown>;
  by: string | null;
  version: number;
};
const stored = (title: string) =>
  JSON.parse(
    sql(`SELECT COALESCE((SELECT json_build_object('id', e.id, 'doc', e.doc, 'by', e.created_by, 'version', e.version)
  FROM app.base_entry_with_trash e WHERE e.table_id = '${orders.id}' AND e.doc ->> '${orders.name}' = '${title}'), 'null')`),
  ) as Stored | null;
/** Sends a form that is taken, and gives back what became of it. */
async function sent(title: string, values = {}, more: Sending = {}) {
  expect(await send({ ...titled(title), ...values }, more)).toEqual(SENT);
  return stored(title)!;
}
const count = () =>
  countOf("base_entry_with_trash", `t.table_id = '${orders.id}'`);
/** Nothing of the entry was written, nor anything that goes with it. */
async function expectNothingFrom(what: () => Promise<unknown>) {
  const rows = () => [
    ...[count(), countOf("base_entry_without_account", "true")],
    countOf("bot_challenge_use", "true"),
    sql(
      `SELECT COALESCE(sum(entries), 0) FROM app.base_app_entry_count WHERE app_id = '${app}'`,
    ),
  ];
  const before = rows();
  await what();
  expect(rows()).toEqual(before);
}
const stateOf = async (appId = app) =>
  got(await getPublicAppState(owner, base, appId), "ok");
const limits = async (dailyEntries: number, addressEntries: number) =>
  got(
    await changePublicAppLimits(owner, base, app, {
      ...{ dailyEntries, addressEntries },
    }),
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
  elsewhere = got(
    await createBase(owner, ws.own, { name: "Anderswo" }),
    "created",
  ).base.id;
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${ws.own}', 'base', '${ids.admin}', ${role("project_viewer")});`);
  wines = await newTable(owner, base, "Weine");
  orders = await newTable(owner, base, "Bestellungen");
  const bottles = await newTable(owner, elsewhere, "Flaschen");
  const add = async (
    key: keyof typeof field,
    input: Omit<Parameters<typeof addField>[2], "name">,
  ) => {
    field[key] = (
      await addField(owner, orders, { name: `Feld ${key}`, ...input })
    ).id;
  };
  await add("mail", { type: "text" });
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
  await add("bottle", {
    type: "link",
    link: { kind: "entry", tableId: bottles.id, multiple: true },
  });
  await add("hint", { type: "text" });
  await add("note", { type: "text" });
  wine.riesling = await addEntry(owner, wines, { [wines.name]: "Riesling" });
  wine.gone = await addEntry(owner, wines, { [wines.name]: "Rieslaner" });
  got(await deleteBaseEntry(owner, base, wines.id, wine.gone, 1), "deleted");
  bottle = await addEntry(owner, bottles, {
    [bottles.name]: `Flasche ${SECRET}`,
  });
  for (const name of ["Weinprobe", "Zweite"]) {
    const { id } = got(
      await createBaseApp(owner, base, { name, document: store() }),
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

describe("a form of a public app", () => {
  it("shows what can be filled in, and nothing of what it writes besides", async () => {
    const opened = (await openPublicApp(app))!;
    expect(opened.pages[0]!.blocks).toEqual([
      expect.objectContaining({
        ...{ id: block.form, title: "Bestellung", thanks: "Danke." },
        fields: [
          {
            ...{ fieldId: orders.name, name: "Titel", type: "text" },
            required: true,
          },
          { fieldId: field.mail, name: "Feld mail", type: "text" },
          expect.objectContaining({ fieldId: field.amount }),
          {
            ...{ fieldId: field.wine, name: "Feld wine", type: "link" },
            multiple: true,
          },
        ],
      }),
      expect.objectContaining({ id: block.second }),
    ]);
    const challenge = got(await issueFormChallenge(at()), "ok");
    const said = JSON.stringify([opened, challenge]);
    for (const word of [
      ...[SECRET, "presets", "visibleTo", "closed", ws.own, base],
      ...[field.hint, field.who, field.bottle, field.note, orders.id],
    ]) {
      expect(said, word).not.toContain(word);
    }
  });

  it("is named before the app becomes public", async () => {
    got(await endPublicApp(owner, base, otherApp), "ended");
    const { preview } = got(
      await previewPublicApp(owner, base, otherApp),
      "ok",
    );
    expect(preview.forms).toEqual([
      { pageId: page, blockId: block.form, title: "Bestellung" },
      { pageId: page, blockId: block.second, title: null },
    ]);
    await open(otherApp);
  });

  it("offers the names of entries of its base, for links in the form alone", async () => {
    const choices = (fieldId: string, q?: string, place = at()) =>
      listPublicFormChoices(place, fieldId, { q });
    expect(await choices(field.wine)).toEqual({
      ...{ choices: [{ id: wine.riesling, name: "Riesling" }], more: false },
    });
    expect(await choices(field.wine, "silv")).toEqual({
      ...{ choices: [], more: false },
    });
    for (const [fieldId, place] of [
      [field.bottle],
      [field.who],
      [field.mail],
      [randomUUID()],
      [field.wine, at(block.second)],
      [field.wine, at(block.hidden)],
      [field.wine, { ...at(), appId: randomUUID() }],
    ] as [string, AppFormPlace?][]) {
      expect(await choices(fieldId, undefined, place)).toBeNull();
    }
  });

  it("adds an entry that everybody can tell from others", async () => {
    const seq = sql("SELECT COALESCE(max(seq), 0) FROM app.change");
    const { id, doc, by } = await sent("Erste", {
      ...{ [field.amount]: 4, [field.wine]: [wine.riesling] },
    });
    expect(by).toBeNull();
    expect(doc).toMatchObject({ [field.amount]: 4, [field.hint]: SECRET });
    const entry = (await getBaseEntry(owner, base, orders.id, id))!;
    expect(entry).toMatchObject({
      withoutAccount: { app: { id: app, name: "Weinprobe" } },
      values: { [field.double]: 8 },
    });
    expect(
      countOf(
        "base_entry_link",
        `t.entry_id = '${id}' AND t.target_entry_id = '${wine.riesling}'`,
      ),
    ).toBe(1);
    expect(
      sql(
        `SELECT count(*) FROM app.change WHERE seq > ${seq} AND object_type = 'base_entry' AND object_id = '${id}'`,
      ),
    ).toBe("1");
    const history = got(
      await listBaseHistory(owner, base, { limit: 10, after: null }),
      "ok",
    ).items;
    expect(history[0]!.actor).toMatchObject({
      ...{ withoutAccount: true, account: null, automation: null },
    });

    // Whoever has an account sends it as before.
    expect(
      await sendAppForm(actor("colleague"), at(), titled("Mit Konto")),
    ).toEqual(SENT);
    const own = stored("Mit Konto")!;
    expect(own.by).toBe(ids.colleague);
    expect(
      await getBaseEntry(owner, base, orders.id, own.id),
    ).not.toHaveProperty("withoutAccount");
  });

  it("is a condition of its own when entries are read", async () => {
    const query = { limit: 50, after: null, withoutAccount: true };
    const names = async (more: object = {}) =>
      got(
        await listBaseEntries(owner, base, orders.id, { ...query, ...more }),
        "ok",
      ).items.map(({ name }) => name);
    expect(await names()).toEqual(["Erste"]);
    expect(
      await names({
        filter: [
          { fieldId: orders.name, comparison: "eq", values: ["Mit Konto"] },
        ],
      }),
    ).toEqual([]);
    expect(await names({ withoutAccount: false })).toHaveLength(2);
    expect(
      await summarizeBaseEntries(owner, base, orders.id, {
        withoutAccount: true,
      }),
    ).toMatchObject({ count: 1 });
    const path = `/bases/${base}/tables/${orders.id}/entries`;
    const { data } = await ok<{ data: object[] }>(
      call("owner", "GET", `${path}?withoutAccount=true`),
    );
    expect(data).toEqual([
      expect.objectContaining({
        withoutAccount: { app: { id: app, name: "Weinprobe" } },
      }),
    ]);
    expect(
      await ok(call("owner", "GET", `${path}/summary?withoutAccount=true`)),
    ).toMatchObject({ count: 1 });
    expect((await call("member", "GET", path)).status).toBe(404);
  });

  it("takes nothing that it does not ask for", async () => {
    await expectNothingFrom(async () => {
      for (const [fieldId, value] of [
        [field.note, "x"],
        [field.hint, "x"],
        [field.who, ids.owner],
        [field.bottle, [bottle]],
        [field.wine, [bottle]],
        [field.wine, [wine.gone]],
        [field.wine, [randomUUID()]],
        [field.double, 3],
        [field.amount, "viele"],
        [randomUUID(), "x"],
      ] as [string, unknown][]) {
        expect(
          await send({ ...titled("Nichts"), [fieldId]: value }),
          `${fieldId} ${String(value)}`,
        ).toEqual({ status: "invalid_value", fieldId });
      }
      expect(await send({})).toEqual({
        ...{ status: "invalid_value", fieldId: orders.name },
      });
      for (const place of [
        at(block.hidden),
        at(createBlockId()),
        { ...at(), pageId: createBlockId() },
        { ...at(), appId: randomUUID() },
      ]) {
        expect(await send(titled("Nichts"), { place, proof: "" })).toEqual(
          NOT_FOUND,
        );
      }
    });
  });

  it("keeps no address on the internet with what was sent", async () => {
    const address = "203.0.113.77";
    const { id } = await sent("Ohne Adresse", {}, { address });
    const kept = [
      `SELECT e::text FROM app.base_entry_with_trash e WHERE e.id = '${id}'`,
      `SELECT u::text FROM app.base_entry_without_account u WHERE u.entry_id = '${id}'`,
      `SELECT c::text FROM app.base_history_change c WHERE c.entry_id = '${id}'`,
      `SELECT l::text FROM app.base_history_line l WHERE l.base_id = '${base}'`,
      "SELECT b::text FROM app.bot_challenge_use b",
      "SELECT n::text FROM app.base_app_entry_count n",
      `SELECT c::text FROM app.change c WHERE c.object_id = '${id}'`,
    ].map((text) => sql(`SELECT string_agg(x.t, ' ') FROM (${text}) x (t)`));
    for (const text of kept) {
      expect(text).not.toBe("");
      expect(text).not.toContain(address);
    }
  });
});

describe("the protection against bots", () => {
  it("takes a challenge once, and the same request again with the same answer", async () => {
    const proof = await prove();
    const again = { proof, key: "k" };
    await sent("Einmal", {}, again);
    await expectNothingFrom(async () => {
      expect(await send(titled("Einmal"), again)).toEqual(SENT);
      for (const other of [
        send(titled("Einmal"), { proof }),
        send(titled("Zweimal"), again),
      ]) {
        expect(await other).toEqual(EXPIRED);
      }
    });
  });

  it("takes one of several that are sent at the same moment", async () => {
    const before = count();
    const same = { proof: await prove(), key: "k" };
    expect(
      await Promise.all(
        [1, 2, 3].map(() => send(titled("Gleichzeitig"), same)),
      ),
    ).toEqual([SENT, SENT, SENT]);
    expect(count()).toBe(before + 1);
    const proof = await prove();
    const answers = await Promise.all(
      [1, 2, 3].map((n) => send(titled(`Rennen ${n}`), { proof })),
    );
    expect(answers.map(({ status }) => status).sort()).toEqual([
      ...["expired", "expired", "sent"],
    ]);
    expect(count()).toBe(before + 2);
  });

  it("is good again after an input that was refused", async () => {
    const proof = await prove();
    const refused = { ...titled("Verbessert"), [field.amount]: "x" };
    expect(await send(refused, { proof })).toMatchObject({
      status: "invalid_value",
    });
    await sent("Verbessert", {}, { proof });
  });

  it("takes nothing too early, too late, made up or of another form", async () => {
    await expectNothingFrom(async () => {
      expect(
        await send(titled("Schnell"), { proof: await prove(at(), 0) }),
      ).toEqual({ status: "wait", seconds: expect.any(Number) });
      for (const proof of [
        await prove(at(), 3_700_000),
        await prove(at(block.second)),
        await prove(at(block.form, otherApp)),
        (await prove()).replace(/"notBefore":\d+/, '"notBefore":0'),
        ...["", "{}"],
      ]) {
        expect(await send(titled("Falsch"), { proof })).toEqual(EXPIRED);
      }
    });
  });

  it("tells whoever fills in the hidden input that it was sent, and adds nothing", async () => {
    await expectNothingFrom(async () => {
      expect(await send(titled("Falle"), { trap: "x" })).toEqual(SENT);
      expect(await send(titled("Falle"), { trap: "x", proof: "" })).toEqual(
        SENT,
      );
    });
    expect(stored("Falle")).toBeNull();
  });
});

describe("the limits", () => {
  it("hold one address back, and let a whole Wi-Fi through once they are raised", async () => {
    await limits(1_000, 3);
    const address = someAddress();
    for (const n of [1, 2, 3]) await sent(`Adresse ${n}`, {}, { address });
    expect(await send(titled("Adresse 4"), { address })).toEqual({
      ...{ status: "wait", seconds: expect.any(Number) },
    });
    // Neither others nor another app.
    await sent("Andere Adresse");
    expect(
      await send(titled("Andere App"), {
        ...{ address, place: at(block.form, otherApp) },
      }),
    ).toEqual(SENT);

    await limits(1_000, 60);
    const shared = someAddress();
    const before = count();
    for (let part = 0; part < 5; part++) {
      const proofs = [];
      for (let n = 0; n < 8; n++) proofs.push(await prove());
      const answers = await Promise.all(
        proofs.map((proof, n) =>
          send(titled(`Person ${part}-${n}`), { proof, address: shared }),
        ),
      );
      expect(answers).toEqual(Array(8).fill(SENT));
    }
    expect(count()).toBe(before + 40);
  }, 120_000);

  it("end the day exactly at the number, also at the same moment, and are told once before", async () => {
    const { entriesToday } = (await stateOf()).limits!;
    const told = async () =>
      (await listNotifications(owner, { limit: 50, after: null })).items.filter(
        ({ event }) => event === "app_limit",
      );
    expect(await told()).toEqual([]);
    const most = Math.ceil((entriesToday + 5) / 0.9);
    const left = most - entriesToday;
    await limits(most, 60);
    const proofs: string[] = [];
    for (let n = 0; n < left + 4; n++) proofs.push(await prove());
    const before = count();
    const answers = await Promise.all(
      proofs.map((proof, n) => send(titled(`Grenze ${n}`), { proof })),
    );
    const of = (wanted: string) =>
      answers.filter(({ status }) => status === wanted).length;
    expect([of("sent"), of("full")]).toEqual([left, 4]);
    expect(count()).toBe(before + left);
    expect((await stateOf()).limits!.entriesToday).toBe(most);
    expect(await issueFormChallenge(at())).toEqual({ status: "full" });
    expect(await told()).toEqual([
      expect.objectContaining({
        publicApp: { id: app, name: "Weinprobe", baseId: base },
      }),
    ]);
    // Nobody else hears of it, and a new start of the app begins no new day.
    expect(countOf("notification", `t.public_app_id = '${app}'`)).toBe(1);
    got(await endPublicApp(owner, base, app), "ended");
    await open();
    expect((await stateOf()).limits).toEqual({
      ...{ dailyEntries: 1_000, addressEntries: 20, entriesToday: most },
    });
    await sent("Am selben Tag");
  }, 120_000);

  it("count the runs of rules, and nothing is mailed to an address that was filled in", async () => {
    const mail = `formular-${run}@qatlas-one.test`;
    const rule = got(
      await createBaseAutomation(owner, base, {
        trigger: { type: "entry.created", tableId: orders.id },
        action: { type: "set_field", fieldId: field.note, value: "Regel" },
      }),
      "created",
    ).automation;
    const before = (await stateOf()).limits!.entriesToday;
    await sent("Mit Regel", { [field.mail]: mail });
    expect((await stateOf()).limits!.entriesToday).toBe(before + 2);
    expect(
      await waitFor(
        async () => stored("Mit Regel")!.doc[field.note],
        (value) => value === "Regel",
        ...([30_000, 200] as const),
      ),
    ).toBe("Regel");
    const ruled = got(
      await createBaseAutomation(owner, base, {
        trigger: { type: "entry.created", tableId: orders.id },
        action: { type: "notify", accountId: ids.owner },
      }),
      "created",
    ).automation;
    await sent("Mit Hinweis", { [field.mail]: mail });
    await waitFor(
      async () =>
        countOf(
          "automation_run",
          `t.automation_id = '${ruled.id}' AND t.status <> 'waiting'`,
        ),
      (value) => value === 1,
      ...([30_000, 200] as const),
    );
    const { messages } = (await (
      await fetch(
        `${mailpitUrl}/api/v1/search?query=${encodeURIComponent(`to:"${mail}"`)}`,
      )
    ).json()) as { messages: object[] };
    expect(messages).toEqual([]);
    expect(countOf("auth_user", `t.email = '${mail}'`)).toBe(0);
    got(
      await removeBaseAutomation(owner, base, ruled.id, ruled.version),
      "removed",
    );
    got(
      await removeBaseAutomation(owner, base, rule.id, rule.version),
      "removed",
    );
  }, 90_000);

  it("are changed only by those who may make the app public", async () => {
    const wanted = { dailyEntries: 500, addressEntries: 30 };
    const change = (who = owner, input = wanted) =>
      changePublicAppLimits(who, base, app, input);
    expect(await change()).toEqual({ status: "changed" });
    expect((await stateOf()).limits).toMatchObject(wanted);
    for (const [limit, value] of [
      ["dailyEntries", 0],
      ["dailyEntries", 10_001],
      ["dailyEntries", 1.5],
      ["addressEntries", 0],
      ["addressEntries", 1_001],
    ] as const) {
      expect(await change(owner, { ...wanted, [limit]: value })).toEqual({
        ...{ status: "invalid_limit", limit },
      });
    }
    const tokenId = randomUUID();
    const { hash, displayPrefix } = createApiTokenValue();
    admin(`INSERT INTO app.api_token (id, user_id, name, token_hash, prefix)
  VALUES ('${tokenId}', '${ids.owner}', 't', '${hash}', '${displayPrefix}');`);
    expect(await change({ ...owner, tokenId })).toEqual({
      status: "forbidden",
    });
    expect(await change(actor("admin"))).toEqual({ status: "forbidden" });
    for (const n of ["member", "colleague", "outsider", "instance"] as const) {
      expect(await change(actor(n)), n).toEqual(NOT_FOUND);
    }
    const directly = `WITH x AS (UPDATE app.base_app_public SET daily_entries = 9 WHERE app_id = '${app}' RETURNING 1) SELECT count(*) FROM x;`;
    for (const n of ["admin", "member", "colleague", "outsider"] as const) {
      expect(acting(n, directly).trim(), n).toBe("0");
    }
    expect((await stateOf()).limits).toMatchObject(wanted);
  });
});

describe("nothing is taken", () => {
  /** Neither before the challenge nor with one from before. */
  async function expectAnswer(expected: { status: string }, proof: string) {
    await expectNothingFrom(async () => {
      expect(await issueFormChallenge(at())).toEqual(expected);
      expect(await send(titled("Zu"), { proof })).toEqual(expected);
    });
  }

  it("while the base is locked, restricted or archived, and nobody hears which", async () => {
    const set = (assignment: string) =>
      `UPDATE app.base SET ${assignment} WHERE id = '${base}';`;
    const proof = await prove();
    for (const [on, off] of [
      ["protection = 'locked'", "protection = DEFAULT"],
      ["restricted = true", "restricted = false"],
      ["archived_at = now()", "archived_at = NULL"],
    ] as const) {
      await during(set(on), set(off), async () => {
        await expectAnswer(CLOSED, proof);
        const [form] = (await openPublicApp(app))!.pages[0]!.blocks;
        expect(form).toHaveProperty("closed", true);
      });
    }
    await sent("Wieder offen", {}, { proof });
  });

  it("while the table demands what nobody can fill in", async () => {
    const set = (required: boolean) =>
      `UPDATE app.base_field_with_trash SET required = ${required} WHERE id = '${field.who}';`;
    const proof = await prove();
    await during(set(true), set(false), () => expectAnswer(CLOSED, proof));
  });

  it("while the owner has switched public apps off, and in a deleted workspace", async () => {
    const proof = await prove();
    const allow = (allowed: boolean) =>
      `UPDATE app.workspace_setting SET public_apps = ${allowed} WHERE workspace_id = '${ws.own}';`;
    await during(allow(false), allow(true), async () => {
      await expectAnswer(NOT_FOUND, proof);
      expect(await listPublicFormChoices(at(), field.wine, {})).toBeNull();
    });
    await during(
      `INSERT INTO app.deleted_workspace (workspace_id) VALUES ('${ws.own}');`,
      `DELETE FROM app.deleted_workspace WHERE workspace_id = '${ws.own}';`,
      () => expectAnswer(NOT_FOUND, proof),
    );
  });

  it("once the app is only for those who are invited", async () => {
    const proof = await prove();
    got(await endPublicApp(owner, base, app), "ended");
    await expectAnswer(NOT_FOUND, proof);
    expect((await stateOf()).limits).toBeNull();
    await open();
  });

  it("from the functions of the database by any account, or past them", () => {
    const place = `'${app}', '${page}', '${block.form}'`;
    const link = `'${field.wine}', NULL, 5`;
    const calls = [
      `app.app_form_state_public(${place}) IS NOT NULL`,
      `app.app_form_choices_public(${place}, ${link}) IS NOT NULL`,
      `NOT app.hold_app_form_public(${place}, '{}') ? 'refused'`,
      `NOT app.send_app_form_public(${place}, gen_random_uuid(), '{"${orders.name}": "x"}', '{}') ? 'refused'`,
    ];
    const statements = calls.map((it) => `SELECT ${it};`).join("\n");
    expect(
      psqlSession("buketz_app", `BEGIN;\n${statements}\nROLLBACK;`)
        .trim()
        .split("\n"),
    ).toEqual(["t", "t", "t", "t"]);
    const { id, version } = stored("Erste")!;
    const others = [
      `app.finish_app_form_public('${app}', '[{"id": "${id}", "version": ${version}}]')`,
      `app.keep_app_results_public('${app}', '${orders.id}', 1, '[{"id": "${id}", "values": {}, "errors": null}]')`,
    ];
    for (const n of [
      ...(["owner", "admin", "member", "colleague", "friend"] as const),
      ...(["outsider", "instance"] as const),
    ] satisfies Name[]) {
      expect(acting(n, statements).trim().split("\n"), n).toEqual(
        Array(4).fill("f"),
      );
      for (const one of others) {
        expect(acting(n, `SELECT ${one};`), n).toContain("through the app");
      }
    }
    for (const one of others) {
      expect(psqlSession("buketz_app", `SELECT ${one};`)).toContain(
        "through the app",
      );
    }
    for (const statement of [
      `SELECT app.hold_public_form(${place}, '{}')`,
      `SELECT app.takes_public_entries('${base}')`,
      `SELECT app.tell_of_app_limit('${app}')`,
      "DELETE FROM app.base_app_entry_count",
      "UPDATE app.base_app_entry_count SET entries = 0",
      "DELETE FROM app.bot_challenge_use",
      "DELETE FROM app.base_entry_without_account",
      `INSERT INTO app.base_entry_without_account (entry_id, workspace_id, base_id, table_id) VALUES ('${id}', '${ws.own}', '${base}', '${orders.id}')`,
    ]) {
      expect(acting("owner", `${statement};`), statement).toContain(
        "permission denied",
      );
    }
    const seen = `SELECT (SELECT count(*) FROM app.base_entry_without_account), (SELECT count(*) FROM app.base_app_entry_count);`;
    expect(psqlSession("buketz_app", seen)).toBe("0|0");
    for (const n of ["member", "colleague", "outsider"] as const) {
      expect(acting(n, seen).trim(), n).toBe("0|0");
    }
  });
});

describe("what came in without an account", () => {
  const counted = async (who = owner, query = {}) =>
    countEntriesWithoutAccount(who, base, orders.id, query);

  it("stays marked in the trash and back from it", async () => {
    const { id, version } = await sent("Hin und her");
    got(await deleteBaseEntry(owner, base, orders.id, id, version), "deleted");
    const { version: gone } = stored("Hin und her")!;
    got(await restoreBaseEntry(owner, base, orders.id, id, gone), "restored");
    expect(await getBaseEntry(owner, base, orders.id, id)).toMatchObject({
      withoutAccount: { app: { id: app } },
    });
  });

  it("is counted and deleted together, by the app and from a time on", async () => {
    const all = got(await counted(), "ok");
    const names = all.apps.map(({ app: of }) => of?.name);
    expect(names).toEqual(["Weinprobe", "Zweite"]);
    expect(all.count).toBe(all.apps[0]!.count + 1);
    admin(`UPDATE app.base_entry_without_account SET created_at = now() - interval '2 days'
  WHERE entry_id = '${stored("Erste")!.id}';`);
    const since = new Date(Date.now() - 86_400_000).toISOString();
    const some = got(await counted(owner, { appId: app, since }), "ok");
    expect(some.count).toBe(all.count - 2);

    const remove = (who = owner, query = {}) =>
      deleteEntriesWithoutAccount(who, base, orders.id, {
        ...{ until: some.until, ...query },
      });
    expect(await counted(actor("admin"))).toMatchObject({ count: all.count });
    expect(await remove(actor("admin"))).toEqual({ status: "forbidden" });
    for (const n of ["member", "colleague", "outsider"] as const) {
      expect(await counted(actor(n)), n).toEqual(NOT_FOUND);
      expect(await remove(actor(n)), n).toEqual(NOT_FOUND);
    }
    // What came after they were counted stays.
    await sent("Danach");
    expect(await remove(owner, { appId: app, since })).toEqual({
      ...{ status: "deleted", count: some.count, more: false },
    });
    expect(got(await counted(), "ok").count).toBe(3);
    expect(
      got(
        await listBaseEntries(owner, base, orders.id, {
          ...{ limit: 50, after: null },
        }),
        "ok",
      ).items.map(({ name }) => name),
    ).toEqual(["Erste", "Mit Konto", "Andere App", "Danach"]);
    const { id, version } = stored("Ohne Adresse")!;
    got(
      await restoreBaseEntry(owner, base, orders.id, id, version),
      "restored",
    );
    expect(got(await counted(), "ok").count).toBe(4);
  });

  it("stays marked without a name once its app is gone", async () => {
    const version = Number(
      sql(`SELECT version FROM app.base_app WHERE id = '${otherApp}'`),
    );
    got(await deleteBaseApp(owner, base, otherApp, version), "deleted");
    expect(await issueFormChallenge(at(block.form, otherApp))).toEqual(
      NOT_FOUND,
    );
    admin(`DELETE FROM app.base_app WHERE id = '${otherApp}';`);
    expect(
      await getBaseEntry(owner, base, orders.id, stored("Andere App")!.id),
    ).toMatchObject({ withoutAccount: { app: null } });
    expect(got(await counted(), "ok").apps.map((it) => it.app)).toContain(null);
  });
});

describe("the routes of a form", () => {
  const path = (rest: string, blockId = block.form) =>
    `${publicAppDataPath(app)}/pages/${page}/blocks/${blockId}/${rest}`;
  const visit = (to: string, init: RequestInit = {}) =>
    fetch(new URL(to, baseUrl), {
      redirect: "manual",
      ...init,
      headers: { "X-Forwarded-For": someAddress(), ...init.headers },
    });
  const post = (
    body: unknown,
    headers: Record<string, string> = {},
    to = path("submissions"),
  ) =>
    visit(to, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...{ Origin: new URL(baseUrl).origin, "Idempotency-Key": "k" },
        ...headers,
      },
      body: JSON.stringify(body),
    });

  it("take what a browser sends from the app, and nothing from elsewhere", async () => {
    const found = await visit(path(`fields/${field.wine}/choices?q=ries`));
    expect((await found.json()).data).toEqual([
      { id: wine.riesling, name: "Riesling" },
    ]);
    const asked = await visit(path("challenge"));
    expect(asked.headers.get("cache-control")).toBe("no-store");
    expect(asked.headers.getSetCookie()).toEqual([]);
    const challenge = (await asked.json()) as AltchaChallenge;
    const proof = await solveBotChallenge(challenge);
    const body = { values: titled("Über das Netz"), proof, trap: "" };
    await new Promise((resolve) => setTimeout(resolve, challenge.waitMs));
    expect((await post(body, { Origin: "https://evil.test" })).status).toBe(
      403,
    );
    expect(stored("Über das Netz")).toBeNull();
    const wrong = await post({ ...body, values: { [field.note]: "x" } });
    expect([wrong.status, await wrong.json()]).toEqual([
      ...[400, { error: "invalid_value", fieldId: field.note }],
    ]);
    const answer = await post(body);
    expect(answer.status).toBe(204);
    expect(answer.headers.getSetCookie()).toEqual([]);
    expect((await post(body)).status).toBe(204);
    const other = await post(body, { "Idempotency-Key": "other" });
    expect([other.status, await other.json()]).toEqual([
      ...[409, { error: "expired" }],
    ]);
    expect(stored("Über das Netz")).toMatchObject({ by: null });
  });

  it("say nothing of what is not there", async () => {
    const none = await visit(path("challenge", block.hidden));
    const text = await none.text();
    expect(none.status).toBe(404);
    const body = { values: {}, proof: "", trap: "" };
    for (const answer of [
      await visit(path("challenge", createBlockId())),
      await visit(path("submissions")),
      await visit(path(`fields/${field.who}/choices`)),
      await visit(path("challenge").replace(app, randomUUID())),
      await post(body, {}, path("submissions", block.hidden)),
    ]) {
      expect(answer.status).toBe(404);
      expect(await answer.text()).toBe(text);
    }
    // It takes the token of a challenge and nothing else.
    expect((await post(body, {}, path("challenge"))).status).toBe(400);
  });
});
