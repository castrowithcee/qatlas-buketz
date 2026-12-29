import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { deleteAccount, lockAccount } from "@/lib/accounts/administration";
import {
  listAuditContents,
  listAuditLines,
  type AuditContent,
  type AuditFilter,
} from "@/lib/audit";
import {
  changeApiToken,
  createApiToken,
  revokeApiToken,
  type CreateApiTokenInput,
} from "@/lib/tokens";
import { hashApiToken } from "@/lib/tokens/token";
import {
  admin,
  as,
  call,
  ids,
  ok,
  openSessions,
  role,
  setUp,
  sql,
  team,
  tearDown,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { position } from "./protokoll-daten";
import { psql } from "./stack";

// What the audit log keeps of API tokens. A token may reach several workspaces and personal areas: each workspace
// learns what it reaches there, and nothing tells that there is more.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => ({
  checkInstanceAdmin: (headers: Headers) => ({
    ok: true,
    session: { user: { id: headers.get("x-account") } },
  }),
  getSessionFor: (headers: Headers) => ({
    user: { id: headers.get("x-account") },
    session: { id: headers.get("x-account") },
  }),
}));
vi.mock("@/lib/auth/server", () => ({
  unusablePasswordHash: vi.fn(),
  sendPasswordResetByAdmin: vi.fn(),
}));

const place = {
  /** Only the member and the owner see it. */
  closed: randomUUID(),
  /** Becomes personal in the end. */
  later: randomUUID(),
  /** In the other workspace. */
  elsewhere: randomUUID(),
};
const NAMES = {
  closed: "Geheimes Vorhaben",
  later: "Bald privat",
  elsewhere: "Vorhaben nebenan",
};
/** Of the member. */
const personal = { area: "", project: "" };
/** All that is secret of the tokens made here. */
const secrets: string[] = [];

async function create(
  who: Name,
  name: string,
  choice: Partial<CreateApiTokenInput> = {},
): Promise<string> {
  const result = await createApiToken(as(who), {
    ...{ name, readOnly: false, expiry: "never" },
    ...{ workspaceIds: [], projectIds: [], teamspaceIds: [], baseIds: [] },
    allWorkspaces: !Object.keys(choice).some((key) => key.endsWith("Ids")),
    ...choice,
  });
  if (result.status !== "created") throw new Error(result.status);
  secrets.push(result.token, hashApiToken(result.token), result.summary.prefix);
  return result.summary.id;
}
const revoke = async (who: Name, id: string) =>
  (await revokeApiToken(as(who), id)).status;

type Told = {
  action: string;
  kind: string;
  actor: string;
  account: string | null;
  token: string | null;
  channel: string;
  id: string;
  title: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  subject: string | null;
  place: string | null;
  places: string[] | null;
  line: string;
};
/** What the call added to the logs of both workspaces. */
async function toldBy(
  fn: () => unknown,
): Promise<Record<keyof typeof ws, Told[]>> {
  const before = position();
  await fn();
  const since = (workspace: string): Told[] =>
    JSON.parse(
      psql(
        "postgres",
        `SELECT COALESCE(json_agg(json_build_object('action', e.action, 'kind', e.object_kind, 'actor', e.actor,
           'account', e.account_id, 'token', e.token_id, 'channel', e.channel, 'id', i.object_id, 'title', i.title,
           'before', i.before, 'after', i.after, 'subject', i.subject_account_id, 'place', i.place_id,
           'places', i.other_place_ids, 'line', e.line_id) ORDER BY i.title COLLATE "C"), '[]')
           FROM app.audit_entry e JOIN app.audit_item i ON i.entry_id = e.id
          WHERE e.workspace_id = '${workspace}' AND e.id > ${before}`,
      ),
    );
  return { own: since(ws.own), other: since(ws.other) };
}
const NOTHING = { own: [], other: [] };
const titles = (told: Told[]) => told.map((it) => it.title);
const lines = (told: Told[]) => new Set(told.map((it) => it.line)).size;
const WHOLE = { readOnly: false, places: null };
const everywhere = {
  projects: "manage",
  knowledge: "manage",
  bases: "manage",
} as const;
const all = { delete: true, export: true, import: true };
const single = (...places: string[]) => ({
  readOnly: false,
  places: [...places].sort(),
});

/** What somebody reads of tokens in the log of the workspace, by token, the newest last. */
async function read(
  who: Name,
  workspace: string = ws.own,
  filter: AuditFilter = {},
): Promise<Map<string, AuditContent>> {
  const reader = { accountId: ids[who] };
  const page = await listAuditLines(reader, workspace, {
    ...{ actions: ["tokens"], ...filter, limit: 100, after: null },
  });
  if (page.status !== "ok") throw new Error(page.status);
  const found = new Map<string, AuditContent>();
  for (const line of page.items.reverse()) {
    const contents = await listAuditContents(reader, workspace, line.id, {
      ...{ limit: 100, after: null },
    });
    if (contents.status !== "ok") throw new Error(contents.status);
    for (const it of contents.items) found.set(it.id!, it);
  }
  return found;
}
const HIDDEN = { state: "hidden", id: null, kind: null, name: null };
const available = (kind: string, id: string, name: string) => ({
  ...{ state: "available", id, kind, name },
});
const handbook = available("teamspace", team.teamspace, "Handbuch");

beforeAll(async () => {
  setUp();
  const project = (key: keyof typeof place, workspace: string) =>
    `('${place[key]}', '${workspace}', '${NAMES[key]}')`;
  const enters = (id: string, workspace: string, n: Name, key: string) =>
    `('${id}', '${workspace}', 'project', '${ids[n]}', ${role(key)})`;
  const secured: Name[] = ["owner", "admin", "member", "outsider"];
  admin(`INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${(["member", "friend", "colleague"] as const).map((n) => `('${ws.other}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ${project("closed", ws.own)}, ${project("later", ws.own)}, ${project("elsewhere", ws.other)};
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${enters(place.closed, ws.own, "member", "project_editor")},
  ${enters(place.later, ws.own, "member", "project_editor")},
  ${enters(place.later, ws.own, "admin", "project_viewer")},
  ${enters(place.elsewhere, ws.other, "member", "project_editor")};
INSERT INTO app.auth_account (account_id, provider_id, user_id, password, updated_at)
  VALUES ('${ids.colleague}', 'credential', '${ids.colleague}', 'before', now());
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${secured.map((n) => `('s', 'b', '${ids[n]}', true)`).join(",")};
UPDATE app.auth_user SET two_factor_enabled = true WHERE id IN (${secured.map((n) => `'${ids[n]}'`).join(",")});`);
  // After the second factor, which ends them.
  openSessions();
  personal.area = (
    await ok(call("member", "PUT", `/workspaces/${ws.own}/personal-area`))
  ).id;
  personal.project = (
    await ok(
      call("member", "POST", `/workspaces/${ws.own}/projects`, {
        ...{ name: "Eigenes", personal: true },
      }),
      201,
    )
  ).id;
});
afterAll(tearDown);

describe("a new token", () => {
  it("is told in every workspace that it reaches, as if there was no other", async () => {
    const made = await toldBy(async () => {
      await create("member", "A ohne Grenze");
      await create("member", "B nur hier", { workspaceIds: [ws.own] });
      await create("member", "C ohne Privates", { excludesPersonal: true });
    });
    expect(titles(made.own)).toEqual([
      ...["A ohne Grenze", "B nur hier", "C ohne Privates"],
    ]);
    for (const it of made.own) {
      expect(it).toMatchObject({
        ...{ action: "tokens", kind: "token", actor: "person", channel: "app" },
        ...{ account: ids.member, subject: ids.member, token: null },
        ...{ before: null, after: WHOLE, place: null, places: null },
      });
    }
    expect(titles(made.other)).toEqual(["A ohne Grenze", "C ohne Privates"]);
    expect(made.other.map((it) => it.after)).toEqual([WHOLE, WHOLE]);
    // Nobody finds out that two lines are about the same.
    expect(lines(made.own)).toBe(1);
    expect(made.own[0]!.line).not.toBe(made.other[0]!.line);

    const seen = await read("owner");
    const [free, here, without] = made.own.map(({ id, title }) => {
      const content = seen.get(id)!;
      expect(content).toMatchObject({ id, titleId: id, title });
      return { ...content, id: "", titleId: "", title: "", at: "" };
    });
    expect(free).toMatchObject({
      ...{ kind: "token", hidden: false, before: null, after: WHOLE },
      ...{ places: [], subject: { type: "account", id: ids.member } },
    });
    expect(here).toEqual(free);
    expect(without).toEqual(free);
  });

  it("tells every workspace only of its own places, and nobody of a personal one", async () => {
    let id = "";
    const made = await toldBy(async () => {
      id = await create("member", "Einzelne Orte", {
        ...{ readOnly: true, personalIds: [personal.area] },
        projectIds: [place.closed, place.elsewhere, personal.project],
        teamspaceIds: [team.teamspace],
      });
    });
    const here = [place.closed, team.teamspace].sort();
    expect(made.own).toMatchObject([
      { after: { readOnly: true, places: here }, place: null, places: here },
    ]);
    expect(made.other).toMatchObject([
      { after: { readOnly: true, places: [place.elsewhere] } },
    ]);

    const closed = available("project", place.closed, NAMES.closed);
    const byOwner = (await read("owner")).get(id)!;
    expect(byOwner.after!["places"]).toHaveLength(2);
    expect(byOwner.after!["places"]).toEqual(
      expect.arrayContaining([handbook, closed]),
    );
    expect(byOwner.places).toHaveLength(2);
    const byAdmin = (await read("admin")).get(id)!;
    expect(byAdmin).toMatchObject({
      ...{ hidden: false, title: "Einzelne Orte", places: [handbook] },
      after: { readOnly: true, places: [handbook, HIDDEN] },
    });
    const nextDoor = (await read("outsider", ws.other)).get(id)!;
    expect(nextDoor.after).toEqual({
      readOnly: true,
      places: [available("project", place.elsewhere, NAMES.elsewhere)],
    });
    const isSilent = (content: AuditContent, ...words: string[]) => {
      for (const word of [...words, personal.area, personal.project]) {
        expect(JSON.stringify(content), word).not.toContain(word);
      }
    };
    isSilent(byOwner, place.elsewhere, NAMES.elsewhere, ws.other);
    isSilent(byAdmin, place.closed, NAMES.closed, place.elsewhere, ws.other);
    isSilent(nextDoor, ...here, NAMES.closed, "Handbuch", ws.own);
  });

  it("only for a place that the reader does not see says no more than that", async () => {
    const id = await create("member", "Verborgen", {
      projectIds: [place.closed],
    });
    const byAdmin = await read("admin");
    expect(byAdmin.get(id)).toMatchObject({
      ...{ title: "Verborgen", places: [] },
      after: { readOnly: false, places: [HIDDEN] },
    });
    // The filter finds what the answer shows, for each of them.
    const at = { placeIds: [place.closed] };
    expect((await read("admin", ws.own, at)).size).toBe(0);
    expect([...(await read("owner", ws.own, at)).keys()]).toContain(id);
    for (const search of ["verborgen", NAMES.closed]) {
      const isFound = search === "verborgen";
      const filter = { search };
      expect((await read("admin", ws.own, filter)).has(id)).toBe(isFound);
      expect((await read("owner", ws.own, filter)).has(id)).toBe(true);
    }
  });

  it("tells the levels and the rights that it lacks, when made, changed and revoked", async () => {
    const levels = { projects: "read", knowledge: "none", bases: "edit" };
    const rights = { delete: true, export: false, import: false };
    let id = "";
    const made = await toldBy(async () => {
      id = await create("member", "Stufen", {
        ...{ readOnly: undefined, levels: levels as never, rights },
        workspaceIds: [ws.own],
      });
    });
    const narrow = { ...WHOLE, levels, withheld: ["export", "import"] };
    expect(made.own.map((it) => it.after)).toEqual([narrow]);
    expect((await read("owner")).get(id)!.after).toEqual(narrow);
    const changed = await toldBy(async () =>
      expect(
        await changeApiToken(as("member"), id, {
          ...{ name: "Stufen", version: 1, allWorkspaces: false },
          ...{ workspaceIds: [ws.own], projectIds: [], teamspaceIds: [] },
          ...{ baseIds: [], levels: everywhere, rights: all },
          confirmed: [
            "level:projects:manage",
            "level:knowledge:manage",
            "level:bases:manage",
            "right:export",
            "right:import",
          ],
        }),
      ).toMatchObject({ status: "changed" }),
    );
    expect(changed.own).toMatchObject([{ before: narrow }]);
    expect(changed.own[0]!.after).toEqual(WHOLE);
    const ended = await toldBy(() => revoke("member", id));
    expect(ended.own).toMatchObject([{ before: WHOLE, after: null }]);
  });

  it("tells of the right to automate only where it is turned on", async () => {
    const automating = { ...WHOLE, granted: ["automate"] };
    const choice = {
      ...{ name: "Automat", allWorkspaces: true, workspaceIds: [] },
      ...{ projectIds: [], teamspaceIds: [], baseIds: [] },
      levels: everywhere,
    };
    let id = "";
    const made = await toldBy(async () => {
      id = await create("member", "Automat", {
        ...{ readOnly: undefined, levels: everywhere, rights: all },
      });
    });
    expect(made.own.map((it) => it.after)).toEqual([WHOLE]);
    const turn = (version: number, automate: boolean, confirmed?: string[]) =>
      changeApiToken(as("member"), id, {
        ...{ ...choice, version, confirmed },
        rights: { ...all, automate },
      });
    expect(await turn(1, true)).toEqual({
      status: "needs_confirmation",
      gains: [{ kind: "right", right: "automate" }],
    });
    const on = await toldBy(() => turn(1, true, ["right:automate"]));
    expect(on.own).toMatchObject([{ before: WHOLE, after: automating }]);
    const off = await toldBy(() => turn(2, false));
    expect(off.own.map(({ before, after }) => [before, after])).toEqual([
      [automating, WHOLE],
    ]);
  });

  it("only for a personal area leaves no trace", async () => {
    expect(
      await toldBy(async () => {
        for (const choice of [
          { personalIds: [personal.area] },
          { projectIds: [personal.project] },
          // The area narrows the workspace to itself.
          { workspaceIds: [ws.own], personalIds: [personal.area] },
        ]) {
          expect(
            await revoke("member", await create("member", "Privat", choice)),
          ).toBe("revoked");
        }
      }),
    ).toEqual(NOTHING);
  });

  it("that is refused, or made without an account, is not told", async () => {
    expect(
      await toldBy(async () => {
        // The guest does not see the place, the outsider not the workspace.
        for (const [who, choice] of [
          ["guest", { projectIds: [place.closed] }],
          ["outsider", { workspaceIds: [ws.own] }],
          ["member", { name: " " }],
        ] as const) {
          await expect(
            create(who, "Abgelehnt", choice as Partial<CreateApiTokenInput>),
          ).rejects.toThrow(/invalid/);
        }
        admin(
          `INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES ('${ids.member}', 'x', '${randomUUID()}', 'x');`,
        );
      }),
    ).toEqual(NOTHING);
  });
});

describe("a revocation", () => {
  it("is told once, with the scope that ends", async () => {
    const id = await create("member", "Kurz", {
      ...{ projectIds: [place.closed], workspaceIds: [ws.other] },
    });
    const ended = await toldBy(async () =>
      expect(await revoke("member", id)).toBe("revoked"),
    );
    expect(ended).toMatchObject({
      own: [{ id, before: single(place.closed), after: null }],
      other: [{ id, before: WHOLE, after: null, account: ids.member }],
    });
    expect(
      await toldBy(async () => {
        expect(await revoke("member", id)).toBe("already_revoked");
        expect(await revoke("colleague", id)).toBe("not_found");
        const other = await create("friend", "Fremdes");
        expect(await revoke("member", other)).toBe("not_found");
        // What every use of a token does.
        sql(
          `UPDATE app.api_token SET last_used_at = now() WHERE id = '${other}'`,
        );
      }),
    ).toMatchObject({ own: [{ title: "Fremdes", before: null }] });
  });

  it("is told only where the token still reaches something", async () => {
    const made = {
      free: await create("friend", "Überall"),
      there: await create("friend", "Nur dort", { workspaceIds: [ws.other] }),
    };
    admin(
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.other}' AND user_id = '${ids.friend}';`,
    );
    const ended = await toldBy(async () => {
      expect(await revoke("friend", made.free)).toBe("revoked");
      expect(await revoke("friend", made.there)).toBe("revoked");
    });
    expect(titles(ended.own)).toEqual(["Überall"]);
    expect(ended.other).toEqual([]);
    admin(
      `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.other}', '${ids.friend}', ${role("member")});`,
    );
  });
});

describe("the end of all tokens of an account", () => {
  /** As the app sets it: for no account. */
  const newPassword = (password: string, isRevoking: boolean) =>
    psql(
      "buketz_app",
      `UPDATE auth_account SET password = '${password}', revoke_tokens = ${isRevoking} WHERE user_id = '${ids.colleague}'`,
    );

  it("by a new password is one line in each workspace, by the person", async () => {
    // Where the token of setUp is as well.
    await create("colleague", "Eins");
    await create("colleague", "Zwei", { teamspaceIds: [team.teamspace] });
    expect(await toldBy(() => newPassword("second", false))).toEqual(NOTHING);
    const ended = await toldBy(() => newPassword("third", true));
    expect(titles(ended.own)).toEqual(["Eins", "Zwei", "privat"]);
    expect(titles(ended.other)).toEqual(["Eins", "privat"]);
    for (const told of [ended.own, ended.other]) {
      expect(lines(told)).toBe(1);
      for (const it of told) {
        expect(it).toMatchObject({
          ...{ actor: "person", account: ids.colleague, channel: "app" },
          ...{ subject: ids.colleague, after: { cause: "password" } },
        });
      }
    }
    expect(ended.own.map((it) => it.before)).toEqual([
      ...[WHOLE, single(team.teamspace), WHOLE],
    ]);
    expect(ended.own[0]!.line).not.toBe(ended.other[0]!.line);
    expect(await toldBy(() => newPassword("fourth", true))).toEqual(NOTHING);
  });

  it("by a lock is one line in each workspace, by whoever locked it", async () => {
    await create("friend", "Drei");
    const ended = await toldBy(async () =>
      expect(await lockAccount(as("instance"), ids.friend)).toEqual({
        status: "locked",
      }),
    );
    expect(titles(ended.own)).toEqual(["Drei", "Fremdes", "privat"]);
    expect(titles(ended.other)).toEqual(titles(ended.own));
    for (const told of [ended.own, ended.other]) {
      expect(lines(told)).toBe(1);
      expect(told[0]).toMatchObject({
        ...{ account: ids.instance, subject: ids.friend },
        ...{ before: WHOLE, after: { cause: "locked" } },
      });
    }
    // The names go with the account.
    expect(
      await toldBy(async () =>
        expect(await deleteAccount(as("instance"), ids.friend)).toMatchObject({
          status: "deleted",
        }),
      ),
    ).toMatchObject({ own: [{ kind: "member" }], other: [{ kind: "member" }] });
    expect(
      sql(
        `SELECT string_agg(DISTINCT title, ',') FROM app.audit_item WHERE subject_account_id = '${ids.friend}' AND title IS NOT NULL`,
      ),
    ).toBe("Gelöschtes Token");
  });

  it("by the end of the account itself is not told", async () => {
    await create("guest", "Vom Gast");
    const ended = await toldBy(() => deleteAccount(as("instance"), ids.guest));
    expect(ended.own.map((it) => it.kind)).toEqual(["member"]);
  });
});

describe("reading", () => {
  it("is closed to members, strangers and those of another workspace", async () => {
    for (const [who, workspace] of [
      ["member", ws.own],
      ["colleague", ws.own],
      ["instance", ws.own],
      ["outsider", ws.own],
      ["owner", ws.other],
      ["admin", ws.other],
    ] as const) {
      await expect(read(who, workspace), who).rejects.toThrow();
    }
  });

  it("tells the owner of one workspace nothing of the other", async () => {
    const own = JSON.stringify([...(await read("owner")).values()]);
    const other = JSON.stringify([
      ...(await read("outsider", ws.other)).values(),
    ]);
    for (const word of [ws.other, place.elsewhere, NAMES.elsewhere]) {
      expect(own, word).not.toContain(word);
    }
    for (const word of [ws.own, ...Object.values(team), NAMES.closed]) {
      expect(other, word).not.toContain(word);
    }
    for (const word of [personal.area, personal.project]) {
      expect(own + other, word).not.toContain(word);
    }
  });

  it("keeps a place that became personal from everybody", async () => {
    const alone = await create("member", "Allein", {
      projectIds: [place.later],
    });
    const both = await create("member", "Mit anderem", {
      ...{ projectIds: [place.later], teamspaceIds: [team.teamspace] },
    });
    // No way of the app leads there, but the log must hold when one does.
    admin(`SET session_replication_role = replica;
DELETE FROM app.place_member WHERE place_id = '${place.later}';
UPDATE app.place SET area_id = '${personal.area}' WHERE id = '${place.later}';`);
    for (const who of ["owner", "admin"] as const) {
      const seen = await read(who);
      expect(seen.get(alone)).toMatchObject({ places: [], hidden: false });
      expect(seen.get(alone)!.after!["places"]).toEqual([HIDDEN]);
      // For an owner a hidden place could only be a personal one.
      expect(seen.get(both)!.after!["places"]).toEqual(
        who === "owner" ? [handbook] : [handbook, HIDDEN],
      );
      const text = JSON.stringify([...seen.values()]);
      expect(text).not.toContain(place.later);
      expect(text).not.toContain(NAMES.later);
      for (const filter of [
        { placeIds: [place.later] },
        { search: NAMES.later },
      ]) {
        expect((await read(who, ws.own, filter)).size).toBe(0);
      }
    }
    const ended = await toldBy(async () => {
      await revoke("member", alone);
      await revoke("member", both);
    });
    expect(ended).toMatchObject({
      own: [{ id: both, before: single(team.teamspace) }],
      other: [],
    });
  });

  it("finds no token, hash or prefix anywhere", async () => {
    expect(secrets.length).toBeGreaterThan(30);
    const kept = sql(
      `SELECT concat((SELECT string_agg(e::text, ' ') FROM app.audit_entry e WHERE e.workspace_id IN ('${ws.own}', '${ws.other}')),
                     (SELECT string_agg(i::text, ' ') FROM app.audit_item i WHERE i.workspace_id IN ('${ws.own}', '${ws.other}')))`,
    );
    expect(kept).toContain("Einzelne Orte");
    const shown = JSON.stringify([
      ...(await read("owner")).values(),
      ...(await read("outsider", ws.other)).values(),
    ]);
    expect(secrets.filter((it) => (kept + shown).includes(it))).toEqual([]);
  });
});
