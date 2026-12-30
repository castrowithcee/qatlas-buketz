import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { changeAppBotProtection, type AppBotProtection } from "@/lib/apps";
import { allowGuests, allowPublicApps, allowPublicShares } from "@/lib/shares";
import {
  changeSymbol,
  removeSymbolImage,
  setSymbolImage,
  type SymbolTarget,
} from "@/lib/symbols";
import { BUILT_INS } from "@/lib/templates/built-in";
import { switchBuiltIn } from "@/lib/templates/built-in/lookup";
import { chooseWorkspaceBotProtection } from "@/lib/workspaces/bot-protection";
import { changeWorkspaceHistory } from "@/lib/workspaces/history-days";
import { renameWorkspace } from "@/lib/workspaces/rename";
import { changeWorkspaceTrash } from "@/lib/workspaces/trash";
import {
  acting,
  admin,
  call,
  enter,
  ids,
  newPlace,
  ok,
  pathOf,
  post,
  refusal,
  secure,
  setUp,
  sql,
  tearDown,
  versionOf,
  ws,
  type Kind,
  type Name,
  type Who,
} from "./ort-loeschen-daten";
import {
  changedBy,
  keptOf,
  readLog,
  type Change,
} from "./protokoll-einstellungen-daten";
import { psql } from "./stack";

// What the audit log keeps of the settings of a workspace and its places: one content for a change, with the value
// before and after, and nothing when nothing changes. The operations run through psql-db.ts, those of places on the API.
vi.mock("@/lib/db", async () => import("./psql-db"));

const owner = { accountId: ids.owner };
const secret = (name: string) => `${name}-${randomBytes(9).toString("hex")}`;
const keys = {
  first: { site: secret("site"), secret: secret("geheim") },
  second: { site: secret("site"), secret: secret("geheim") },
};
const place = {} as Record<"open" | "hidden", string>;
const HIDDEN_NAME = "Verdeckt";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const settingsVersion = (table = "workspace_setting") =>
  Number(
    sql(`SELECT version FROM app.${table} WHERE workspace_id = '${ws.own}'`),
  );
/** As the runtime role in person. */
function does(who: Who, statement: string): string {
  const out = acting(who, statement);
  expect(out, statement).not.toMatch(/ERROR|FATAL/);
  return out;
}
/** A new app of the base, beside its operations, which want a document. */
function newApp(base: string): string {
  const id = randomUUID();
  admin(`INSERT INTO app.base_app (id, workspace_id, base_id, name, position)
  SELECT '${id}', '${ws.own}', '${base}', 'Portal', count(*) + 1 FROM app.base_app WHERE base_id = '${base}';
INSERT INTO app.base_app_draft (id, workspace_id, base_id, document) VALUES ('${id}', '${ws.own}', '${base}', '{}');`);
  return id;
}
const ofWorkspace = (before: object, after: object): Partial<Change> => ({
  ...{ action: "settings", kind: "workspace", id: ws.own, place: null },
  ...{ actor: "person", account: ids.owner, channel: "app", reason: null },
  ...{ before: before as Change["before"], after: after as Change["after"] },
});
const only = (change: Partial<Change>) => [expect.objectContaining(change)];

beforeAll(async () => {
  await setUp();
  secure("owner", "admin", "manager", "member", "stranger", "outsider");
  place.open = (await newPlace("project", "Vorhaben")).id;
  place.hidden = (await newPlace("project", "Noch offen")).id;
  enter("project", place.open, "admin", "viewer");
  enter("project", place.open, "member");
});
afterAll(() => {
  tearDown();
  admin(`DELETE FROM app.account_event WHERE workspace_id = '${ws.own}';`);
});

describe("the workspace", () => {
  const changes: [
    string,
    () => Promise<{ status: string }>,
    before: object,
    after: object,
  ][] = [
    [
      "trash",
      () =>
        changeWorkspaceTrash(owner, ws.own, {
          ...{ days: 60, version: settingsVersion(), confirmed: null },
        }),
      { trashDays: 30 },
      { trashDays: 60 },
    ],
    [
      "history",
      () =>
        changeWorkspaceHistory(owner, ws.own, {
          ...{ days: "unlimited", version: settingsVersion(), confirmed: null },
        }),
      { historyDays: 365 },
      { historyDays: null },
    ],
    [
      "built-in templates",
      () => switchBuiltIn(owner, ws.own, { ...BUILT_INS[0]!, isOn: false }),
      { builtInTemplatesOff: [] },
      { builtInTemplatesOff: [BUILT_INS[0]!.id] },
    ],
    ...(
      [
        ["public shares", allowPublicShares, "publicShares"],
        ["public apps", allowPublicApps, "publicApps"],
        ["guests", allowGuests, "boardGuests"],
      ] as const
    ).map(
      ([name, allow, key]) =>
        [
          name,
          () =>
            allow(owner, ws.own, {
              ...{ allowed: false, version: settingsVersion() },
              confirmed: null,
            }),
          { [key]: true },
          { [key]: false },
        ] as (typeof changes)[number],
    ),
  ];

  it.each(changes)("tells of its %s once", async (_, change, before, after) => {
    const run = async () =>
      expect(await change()).toEqual({ status: "changed" });
    expect(await changedBy(run)).toEqual(only(ofWorkspace(before, after)));
    // The same value again.
    expect(await changedBy(run)).toEqual([]);
  });

  it("tells of its name", async () => {
    const former = sql(`SELECT name FROM app.workspace WHERE id = '${ws.own}'`);
    const rename = async () =>
      expect(
        await renameWorkspace(owner, ws.own, {
          name: "Umbenannt",
          version: Number(
            sql(`SELECT version FROM app.workspace WHERE id = '${ws.own}'`),
          ),
        }),
      ).toMatchObject({ status: "changed" });
    expect(await changedBy(rename)).toEqual(
      only({
        ...ofWorkspace({ name: former }, { name: "Umbenannt" }),
        title: "Umbenannt",
      }),
    );
    expect(await changedBy(rename)).toEqual([]);
  });

  it("tells nothing of what is refused or fails", async () => {
    expect(
      await changedBy(async () => {
        const asAdmin = { accountId: ids.admin };
        const version = settingsVersion();
        const input = { allowed: true, version, confirmed: null };
        expect(await allowPublicShares(asAdmin, ws.own, input)).toEqual({
          status: "forbidden",
        });
        expect(
          await allowPublicShares(owner, ws.own, { ...input, version: 999 }),
        ).toMatchObject({ status: "version_conflict" });
        expect(
          await changeWorkspaceTrash(owner, ws.own, {
            ...{ days: 1, version, confirmed: null },
          }),
        ).toMatchObject({ status: "confirmation_required" });
        expect(
          await renameWorkspace(asAdmin, ws.own, { name: "Nie", version: 1 }),
        ).toEqual({ status: "forbidden" });
        expect(
          acting(
            "owner",
            `UPDATE app.workspace SET name = 'Nie' WHERE id = '${ws.own}';
SELECT 1 / 0;`,
          ),
        ).toContain("ERROR");
      }),
    ).toEqual([]);
  });

  it("tells of its protection against bots, and of keys only what became of them", async () => {
    const save = (of: { site: string; secret: string } | null) => () => {
      const [site, hidden] = of ? [`'${of.site}'`, `'${of.secret}'`] : [];
      does(
        "owner",
        `SELECT app.change_turnstile_keys('${ws.own}', ${site ?? "NULL"}, ${hidden ?? "NULL"}, false, ${settingsVersion("workspace_bot_protection")});`,
      );
    };
    const choose = async () =>
      expect(
        await chooseWorkspaceBotProtection(owner, ws.own, {
          protection: "altcha",
          version: settingsVersion("workspace_bot_protection"),
        }),
      ).toEqual({ status: "changed" });
    const altcha = { botProtection: "altcha" };
    const turnstile = { botProtection: "turnstile" };
    expect(await changedBy(save(keys.first))).toEqual(
      only(ofWorkspace(altcha, { ...turnstile, turnstileKeys: "set" })),
    );
    expect(await changedBy(save(keys.first))).toEqual([]);
    expect(await changedBy(save(keys.second))).toEqual(
      only(ofWorkspace({}, { turnstileKeys: "changed" })),
    );
    expect(await changedBy(choose)).toEqual(
      only(ofWorkspace(turnstile, altcha)),
    );
    expect(await changedBy(choose)).toEqual([]);
    expect(await changedBy(save(null))).toEqual(
      only(ofWorkspace({}, { turnstileKeys: "removed" })),
    );
  });

  it("tells of its symbol as it is shown, and of no other one", async () => {
    vi.stubEnv("VIRUS_SCAN", "0");
    const its: SymbolTarget = { kind: "workspace", id: ws.own };
    const version = (of: SymbolTarget) =>
      Number(
        sql(
          `SELECT COALESCE((SELECT version FROM app.symbol WHERE id = '${of.id}'), 0)`,
        ),
      );
    const star = (of: SymbolTarget, accountId: string) => async () =>
      expect(
        await changeSymbol({ accountId }, of, {
          ...{ version: version(of), icon: "star", color: "#dc4a4a" },
        }),
      ).toMatchObject({ status: "changed" });
    const image = (text: string) => async () =>
      expect(
        await setSymbolImage(owner, its, {
          version: version(its),
          content: Buffer.concat([PNG, Buffer.from(text)]),
        }),
      ).toMatchObject({ status: "changed" });
    expect(await changedBy(star(its, ids.owner))).toEqual(
      only(
        ofWorkspace(
          { symbolIcon: null, symbolColor: null },
          { symbolIcon: "star", symbolColor: "#dc4a4a" },
        ),
      ),
    );
    expect(await changedBy(star(its, ids.owner))).toEqual([]);
    expect(await changedBy(image("eins"))).toEqual(
      only(ofWorkspace({}, { symbolImage: "set" })),
    );
    expect(await changedBy(image("zwei"))).toEqual(
      only(ofWorkspace({}, { symbolImage: "changed" })),
    );
    expect(
      await changedBy(async () =>
        expect(await removeSymbolImage(owner, its, version(its))).toMatchObject(
          { status: "changed" },
        ),
      ),
    ).toEqual(only(ofWorkspace({}, { symbolImage: "removed" })));
    expect(
      await changedBy(star({ kind: "project", id: place.open }, ids.manager)),
    ).toEqual([]);

    // One that waits for the scan is told when the worker releases it, as done by whoever sent it.
    const waiting = randomUUID();
    expect(
      await changedBy(() =>
        admin(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.owner}', true);
INSERT INTO app.symbol_image (id, symbol_id, content_type, size, sha256, content, scan_state, created_by, scan_tried_at)
  VALUES ('${waiting}', '${ws.own}', 'image/png', 1, repeat('0', 64), '\\x00', 'pending', '${ids.owner}', now());
UPDATE app.symbol SET pending_image_id = '${waiting}', shows_pending = true WHERE id = '${ws.own}';
COMMIT;`),
      ),
    ).toEqual([]);
    expect(
      await changedBy(() =>
        psql(
          "buketz_app",
          `SELECT app.record_symbol_scan('${waiting}', 'clean', NULL)`,
        ),
      ),
    ).toEqual(only(ofWorkspace({}, { symbolImage: "set" })));
    vi.unstubAllEnvs();
  });

  it("tells that it was deleted and taken back, once each", async () => {
    const its = {
      ...{ kind: "workspace", id: ws.own, title: "Umbenannt", place: null },
      ...{ account: ids.owner, reason: null, before: null, after: null },
    };
    expect(
      await changedBy(() => {
        expect(
          acting(
            "admin",
            `SELECT app.delete_workspace('${ws.own}', 'Umbenannt');`,
          ),
        ).toContain("forbidden");
        expect(
          does("owner", `SELECT app.delete_workspace('${ws.own}', 'Anders');`),
        ).toContain("name_mismatch");
      }),
    ).toEqual([]);
    expect(
      await changedBy(() =>
        does("owner", `SELECT app.delete_workspace('${ws.own}', 'Umbenannt');`),
      ),
    ).toEqual(only({ ...its, action: "deleted" }));
    expect(
      await changedBy(() =>
        expect(
          does("owner", `SELECT app.restore_workspace('${ws.own}');`),
        ).toContain("restored"),
      ),
    ).toEqual(only({ ...its, action: "restored" }));
  });
});

describe("a place", () => {
  const patch = async (
    kind: Kind,
    id: string,
    change: object,
    who: Who = "manager",
  ) =>
    ok(
      await call("PATCH", pathOf(kind, id), who, {
        ...{ version: versionOf(kind, id), ...change },
      }),
    );
  const of = (kind: Kind, id: string, title: string) => ({
    ...{ action: "settings", kind, id, title, place: id, reason: null },
    ...{ actor: "person", account: ids.manager, channel: "app" },
  });

  it.each(["teamspace", "base"] as const)(
    "a %s tells of its name and archive",
    async (kind) => {
      let id = "";
      expect(
        await changedBy(async () => {
          id = (await newPlace(kind, "Zuerst")).id;
        }),
      ).toEqual([]);
      const its = of(kind, id, "Danach");
      expect(
        await changedBy(() => patch(kind, id, { name: "Danach" })),
      ).toEqual(
        only({
          ...{ ...its, before: { name: "Zuerst" }, after: { name: "Danach" } },
        }),
      );
      for (const archived of [true, false]) {
        const run = () => patch(kind, id, { archived });
        expect(await changedBy(run)).toEqual(
          only({
            ...{ ...its, before: { archived: !archived }, after: { archived } },
          }),
        );
        expect(await changedBy(run)).toEqual([]);
      }
      expect(
        await changedBy(() => patch(kind, id, { description: "Neu" })),
      ).toEqual([]);
    },
  );

  it("a project tells of who sees its history as well, all of a change at once", async () => {
    const { id } = await newPlace("project", "Zuerst");
    const its = of("project", id, "Danach");
    const both = { name: "Danach", historyAccess: "managers" };
    expect(
      await changedBy(() => patch("project", id, both, "managerAgent")),
    ).toEqual(
      only({
        ...{ ...its, actor: "token", channel: "api", after: both },
        before: { name: "Zuerst", historyAccess: "editors" },
      }),
    );
    expect(await changedBy(() => patch("project", id, both))).toEqual([]);
    const archive = () => patch("project", id, { archived: true });
    expect(await changedBy(archive)).toEqual(
      only({ ...its, before: { archived: false }, after: { archived: true } }),
    );
    expect(await changedBy(archive)).toEqual([]);
    expect(
      await changedBy(() =>
        does(
          "manager",
          `UPDATE app.project SET archived_at = NULL WHERE id = '${id}';`,
        ),
      ),
    ).toEqual(
      only({ ...its, before: { archived: true }, after: { archived: false } }),
    );
  });

  it("a project tells of who shares its tasks", async () => {
    const { id } = await newPlace("project", "Geteilt");
    const run = () => patch("project", id, { sharing: "managers" });
    expect(await changedBy(run)).toEqual(
      only({
        ...of("project", id, "Geteilt"),
        ...{ before: { sharing: "editors" }, after: { sharing: "managers" } },
      }),
    );
    expect(await changedBy(run)).toEqual([]);
  });

  it("a base tells of its time zone and of its protection as one", async () => {
    const { id } = await newPlace("base", "Lager");
    const its = of("base", id, "Lager");
    const zone = () => patch("base", id, { timeZone: "Asia/Tokyo" });
    expect(await changedBy(zone)).toEqual(
      only({
        ...{ ...its, before: { timeZone: "Europe/Berlin" } },
        after: { timeZone: "Asia/Tokyo" },
      }),
    );
    expect(await changedBy(zone)).toEqual([]);

    const path = `/bases/${id}`;
    enter("base", id, "member", "viewer");
    expect(
      await changedBy(async () => {
        const change = { version: versionOf("base", id), timeZone: "UTC" };
        const lock = { protection: "locked" };
        for (const refused of [
          await call("PATCH", path, "member", change),
          await call("PUT", `${path}/protection`, "member", lock),
        ]) {
          await refusal(refused, 403, "forbidden");
        }
      }),
    ).toEqual([]);
    const lock = (protection: string) =>
      call("PUT", `${path}/protection`, "manager", { protection });
    const restrict = async (...accounts: string[]) =>
      ok(await call("PUT", `${path}/editors`, "manager", { accounts }));
    const from = (before: string, after: string) => ({
      ...{ ...its, before: { protection: before } },
      after: { protection: after },
    });
    const locked = async () => ok(await lock("locked"));
    expect(await changedBy(locked)).toEqual(only(from("none", "locked")));
    expect(await changedBy(locked)).toEqual([]);
    // Ends the lock as well.
    expect(await changedBy(() => restrict())).toEqual(
      only(from("locked", "restricted")),
    );
    // Only the list changes.
    const listed = await changedBy(() => restrict(ids.manager));
    expect(listed).toEqual(only({ action: "access", after: { editor: true } }));
    expect(await changedBy(() => restrict(ids.manager))).toEqual([]);
    expect(
      await changedBy(async () => {
        await refusal(await lock("none"), 403, "base_restricted");
      }),
    ).toEqual([]);
    // The list goes with it.
    expect(
      await changedBy(async () =>
        ok(await call("DELETE", `${path}/editors`, "manager")),
      ),
    ).toEqual(only(from("restricted", "none")));
  });

  it("an app tells of its protection against bots", async () => {
    const base = (await newPlace("base", "Mit App")).id;
    const app = newApp(base);
    const choose =
      (to: AppBotProtection, status = "changed", who: Name = "manager") =>
      async () =>
        expect(
          await changeAppBotProtection({ accountId: ids[who] }, base, app, to),
        ).toMatchObject({ status });
    const its = { ...of("app" as Kind, app, "Portal"), place: base };
    const altcha = { protection: "altcha", alwaysAtSignIn: false } as const;
    const always = { protection: "workspace", alwaysAtSignIn: true } as const;
    // Its first row, with what counts without one.
    expect(
      await changedBy(
        choose({ protection: "workspace", alwaysAtSignIn: false }),
      ),
    ).toEqual([]);
    expect(await changedBy(choose(altcha))).toEqual(
      only({
        ...{ ...its, before: { botProtection: "workspace" } },
        after: { botProtection: "altcha" },
      }),
    );
    expect(await changedBy(choose(altcha))).toEqual([]);
    expect(await changedBy(choose(always))).toEqual(
      only({
        ...{
          ...its,
          before: { botProtection: "altcha", alwaysAtSignIn: false },
        },
        after: { botProtection: "workspace", alwaysAtSignIn: true },
      }),
    );
    enter("base", base, "member");
    expect(await changedBy(choose(altcha, "forbidden", "member"))).toEqual([]);

    const other = newApp(base);
    expect(
      await changedBy(async () =>
        expect(
          await changeAppBotProtection(
            { accountId: ids.manager },
            ...([base, other, always] as const),
          ),
        ).toEqual({ status: "changed" }),
      ),
    ).toEqual(
      only({
        ...{ ...its, id: other, before: { alwaysAtSignIn: false } },
        after: { alwaysAtSignIn: true },
      }),
    );
  });

  it("tells nothing of what is refused", async () => {
    const path = pathOf("project", place.open);
    const version = versionOf("project", place.open);
    expect(
      await changedBy(async () => {
        await refusal(
          await call("PATCH", path, "member", { version, name: "Nie" }),
          403,
          "forbidden",
        );
        await refusal(
          await call("PATCH", path, "member", { version, sharing: "managers" }),
          403,
          "forbidden",
        );
        await refusal(
          await call("PATCH", path, "manager", { version: 999, name: "Nie" }),
          409,
          "version_conflict",
        );
      }),
    ).toEqual([]);
  });

  it("in a personal area tells nothing at all", async () => {
    await ok(
      await call("PUT", `/workspaces/${ws.own}/personal-area`, "manager"),
    );
    expect(
      await changedBy(async () => {
        for (const kind of ["project", "base"] as const) {
          const { id } = await post(`/workspaces/${ws.own}/${kind}s`, {
            ...{ name: "Privat", personal: true },
          });
          await patch(kind, id, { name: "Ganz privat" });
          if (kind === "project") {
            await patch(kind, id, { sharing: "managers" });
          } else {
            await patch(kind, id, { timeZone: "Asia/Tokyo" });
            for (const protection of ["locked", "none"]) {
              const path = `/bases/${id}/protection`;
              await ok(await call("PUT", path, "manager", { protection }));
            }
            expect(
              await changeAppBotProtection(
                { accountId: ids.manager },
                ...([id, newApp(id)] as const),
                { protection: "altcha", alwaysAtSignIn: true },
              ),
            ).toEqual({ status: "changed" });
          }
          await patch(kind, id, { archived: true });
        }
      }),
    ).toEqual([]);
  });
});

describe("reading", () => {
  beforeAll(async () => {
    await ok(
      await call("PATCH", pathOf("project", place.hidden), "manager", {
        version: versionOf("project", place.hidden),
        name: HIDDEN_NAME,
      }),
    );
  });

  it("hides from an admin what is of a place that the admin does not see", async () => {
    const settings = { actions: ["settings" as const] };
    const byOwner = await readLog("owner", settings);
    expect(byOwner).toContainEqual(
      expect.objectContaining({
        ...{ kind: "project", hidden: false, title: HIDDEN_NAME },
        ...{ before: { name: "Noch offen" }, after: { name: HIDDEN_NAME } },
      }),
    );
    const byAdmin = await readLog("admin", settings);
    expect(byAdmin).toHaveLength(byOwner.length);
    expect(byAdmin).toContainEqual(
      expect.objectContaining({
        ...{ kind: "project", hidden: true, id: null, title: null },
        ...{ before: null, after: null, places: [] },
      }),
    );
    expect(byAdmin).toContainEqual(
      expect.objectContaining({
        ...{ kind: "workspace", before: { trashDays: 30 } },
        ...{ after: { trashDays: 60 }, hidden: false, places: [] },
      }),
    );
    for (const kind of ["base", "app"]) {
      expect(byAdmin).toContainEqual(
        expect.objectContaining({
          ...{ kind, hidden: true, id: null, title: null },
          ...{ before: null, after: null, places: [] },
        }),
      );
    }
    const text = JSON.stringify(byAdmin);
    for (const word of [
      ...[HIDDEN_NAME, "Noch offen", place.hidden],
      ...["timeZone", "alwaysAtSignIn", "Portal"],
    ]) {
      expect(text, word).not.toContain(word);
    }
    // Neither do search and filter.
    for (const filter of [
      { search: HIDDEN_NAME },
      { placeIds: [place.hidden] },
    ]) {
      expect(await readLog("admin", filter)).toEqual([]);
      expect(await readLog("owner", filter)).not.toEqual([]);
    }
  });

  it("is closed to members, strangers and those of another workspace", async () => {
    for (const who of ["manager", "member", "stranger", "outsider"] as const) {
      await expect(readLog(who), who).rejects.toThrow();
    }
    await expect(readLog("owner", {}, ws.other)).rejects.toThrow();
    expect(await readLog("outsider", {}, ws.other)).toEqual([]);
  });

  it("finds no key of Turnstile anywhere", async () => {
    const all = keptOf() + JSON.stringify(await readLog("owner"));
    expect(all).toContain("turnstileKeys");
    for (const { site, secret } of Object.values(keys)) {
      expect(all).not.toContain(site);
      expect(all).not.toContain(secret);
    }
  });
});
