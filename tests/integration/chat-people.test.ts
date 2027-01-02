import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  hideChatChannel,
  openChatConversation,
  writeChatMessage,
} from "@/lib/chat";
import { withSharedTransaction } from "@/lib/db";
import {
  checkPeople,
  findPeople,
  type PeopleCursor,
  type PeopleScope,
} from "@/lib/people";
import { searchPeople, type SearchFilter } from "@/lib/search";
import { createApiTokenValue } from "@/lib/tokens/token";
import { NAMES_TO_TYPE } from "../data/names-to-type";
import { psql, psqlSession } from "./stack";

// Whom somebody finds to write to, in the chat and over the search: only those to whom it can write, and nothing tells
// of the others. Who that is, chat-direct.test.ts says.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = {
  owner: "Olga Ohm",
  anna: "Anna Berger",
  ben: "Ben Anders",
  cara: "Cara Jung",
  locked: "Lars Berger",
  guest: "Gast Eins",
  // Shares nothing with the first one.
  other: "Gast Zwei",
  agent: "Agent Berger",
  outsider: "Otto Berger",
} as const;
type Name = keyof typeof names;
const keys = Object.keys(names) as Name[];
const ids = Object.fromEntries(keys.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const nameOf = (id: string) => keys.find((n) => ids[n] === id);
const as = (n: Name): Actor => ({ accountId: ids[n] });
const ws = { own: randomUUID(), other: randomUUID(), large: randomUUID() };
const project = randomUUID();
const channel = randomUUID();
const token = { id: randomUUID(), ...createApiTokenValue() };
const agent: Actor = { accountId: ids.anna, tokenId: token.id };

const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;

const scope = { kind: "chat_direct", workspaceId: ws.own } as const;
async function toWrite(who: Actor, text = "") {
  const page = await findPeople(who, scope, { text, limit: 100 });
  return page && page.items.map(({ id }) => nameOf(id));
}
const everywhere = (who: Actor, text = "", filter: SearchFilter = {}) =>
  searchPeople(who, {
    ...{ text, filter, limit: 100 },
    counts: true,
    writable: true,
  });
const shortly = async (who: Actor, text: string) => {
  const { items } = await searchPeople(who, {
    ...{ text, filter: {}, limit: 5, counts: true },
    ...{ writable: true, short: true },
  });
  return items.map(({ id }) => nameOf(id));
};
async function found(...asked: Parameters<typeof everywhere>) {
  const { items, count } = await everywhere(...asked);
  // The number tells of nobody else either.
  expect(count).toEqual({ count: items.length, more: false });
  return items.map(({ id }) => nameOf(id)).sort();
}
async function write(who: Name, person: Name) {
  const result = await openChatConversation(as(who), ws.own, ids[person]);
  if (result.status !== "opened") throw new Error(result.status);
  const { id } = result.conversation;
  const message = { id: randomUUID(), body: "Hallo" };
  const written = await writeChatMessage(as(who), ws.own, id, message);
  expect(written.status).toBe("created");
  return id;
}

beforeAll(() => {
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  const email = (n: Name) =>
    n === "agent"
      ? `agent:${ids[n]}`
      : `${n}-chatpeople-${run}@qatlas-one.test`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled, locked_at, is_agent) VALUES
  ${keys.map((n) => `('${ids[n]}', '${names[n]}', '${email(n)}', ${n !== "agent"}, ${n !== "agent"}, ${n === "locked" ? "now()" : "NULL"}, ${n === "agent"})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('x', 'x', '${ids.owner}', true);
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'ChatPeople 1 ${run}'), ('${ws.other}', 'ChatPeople 2 ${run}'), ('${ws.large}', 'ChatPeople 3 ${run}');
INSERT INTO app.agent (user_id, workspace_id, name) VALUES ('${ids.agent}', '${ws.own}', '${names.agent}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "owner", "owner"),
    ...(["anna", "ben", "cara", "locked"] as const).map((n) =>
      member(ws.own, n, "member"),
    ),
    member(ws.own, "guest", "guest"),
    member(ws.own, "agent", "guest"),
    member(ws.own, "other", "guest"),
    member(ws.other, "outsider", "owner"),
    member(ws.other, "anna", "member"),
    member(ws.large, "owner", "owner"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws.own}', 'Umzug');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${project}', '${ws.own}', 'project', '${ids.anna}', ${role("project_editor")}),
  ('${project}', '${ws.own}', 'project', '${ids.agent}', ${role("project_editor")}),
  ('${project}', '${ws.own}', 'project', '${ids.guest}', ${role("project_viewer")});
INSERT INTO app.chat_channel (id, workspace_id, kind, name) VALUES ('${channel}', '${ws.own}', 'private', 'Runde');
INSERT INTO app.chat_channel_member (channel_id, workspace_id, user_id, manages, invited) VALUES
  ('${channel}', '${ws.own}', '${ids.ben}', true, false), ('${channel}', '${ws.own}', '${ids.guest}', false, true);
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ('${token.id}', '${ids.anna}', 'people ${run}', '${token.hash}', '${token.displayPrefix}');`);
});

afterAll(() => {
  const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
  admin(`DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.auth_user WHERE id IN (${list(Object.values(ids))}) OR email LIKE '%-chatnames-${run}@qatlas-one.test';`);
});

describe("finding somebody to write to", () => {
  it("has everybody in the workspace whom a member can write to, by name and without an address", async () => {
    // Ben is in a channel with the guest.
    const others = ["anna", "cara", "guest", "owner"];
    expect(await toWrite(as("ben"))).toEqual(others);
    expect(await toWrite(as("owner"), "berger")).toEqual(["anna"]);
    const mail = `anna-chatpeople-${run}@qatlas-one.test`;
    expect(await toWrite(as("owner"), mail)).toEqual([]);
    const page = await findPeople(as("owner"), scope, { limit: 10 });
    expect(page!.items.every(({ email }) => email === null)).toBe(true);
  });

  it("has for a guest, and has a guest for others, only with something in common", async () => {
    // An owner sees every project.
    expect(await toWrite(as("guest"))).toEqual(["anna", "ben", "owner"]);
    expect(await toWrite(as("other"))).toEqual([]);
    expect(await toWrite(as("guest"), "gast")).toEqual([]);
    expect(await toWrite(as("guest"), "cara")).toEqual([]);
    expect(await toWrite(as("anna"), "gast")).toEqual(["guest"]);
    expect(await toWrite(as("ben"), "gast")).toEqual(["guest"]);
    expect(await toWrite(as("cara"), "gast")).toEqual([]);
    const asked = [ids.cara, ids.other, ids.outsider, ids.anna];
    const checked = await checkPeople(as("guest"), scope, asked);
    expect(checked.map(({ id }) => nameOf(id))).toEqual(["anna"]);
  });

  it("does not exist for a token and for whoever is not in the workspace", async () => {
    expect(await toWrite(agent)).toBeNull();
    expect(await toWrite(as("outsider"))).toBeNull();
    expect(await toWrite(as("anna"), "otto")).toEqual([]);
  });

  it("begins without a text with those written with last, also on another device", async () => {
    await write("anna", "owner");
    const hidden = await write("anna", "cara");
    await write("guest", "anna");
    await hideChatChannel(as("anna"), ws.own, hidden, true);
    // What the browser remembers comes from other choices.
    const first = await findPeople(as("anna"), scope, {
      ...{ recent: [ids.ben], limit: 2 },
    });
    expect(first!.items.map(({ id }) => nameOf(id))).toEqual(["guest", "cara"]);
    expect(first!.recent).toEqual([ids.guest, ids.cara, ids.owner]);
    const second = await findPeople(as("anna"), scope, {
      ...{ recent: first!.recent, limit: 5 },
      after: first!.next as PeopleCursor,
    });
    expect(second!.items.map(({ id }) => nameOf(id))).toEqual(["owner", "ben"]);
  });

  it("takes initials and letters in their order for a name, but nowhere else", async () => {
    expect(await toWrite(as("ben"), "anbe")).toEqual(["anna"]);
    expect(await toWrite(as("ben"), "ab")).toEqual(["anna"]);
    expect(await toWrite(as("ben"), "aabg")).toEqual(["anna"]);
    // With more letters it is a name that nobody has.
    expect(await toWrite(as("ben"), "anabg")).toEqual([]);
    expect(await toWrite(as("ben"), "bean")).toEqual([]);
    // No letters that would mean something else in a pattern.
    for (const text of [".*", "(", "⑴a", "%"]) {
      expect(await toWrite(as("ben"), text), text).toEqual([]);
    }
    const viewers: PeopleScope = {
      kind: "viewers",
      at: { placeIds: [project] },
    };
    const chosen = await findPeople(as("owner"), viewers, {
      ...{ text: "anbe", limit: 5 },
    });
    expect(chosen!.items).toEqual([]);
  });
});

describe("people in the search to write to", () => {
  it("are only those, in the hits and in their number", async () => {
    // Never oneself.
    expect(await found(as("ben"))).toEqual(["anna", "cara", "guest", "owner"]);
    expect(await found(as("ben"), "berger")).toEqual(["anna"]);
    expect(await found(as("guest"))).toEqual(["anna", "ben", "owner"]);
    expect(await found(as("guest"), "cara")).toEqual([]);
    expect(await found(as("guest"), "gast")).toEqual([]);
    expect(await found(as("other"))).toEqual([]);
    expect(await found(as("other"), "anna")).toEqual([]);
    expect(await found(as("cara"), "gast")).toEqual([]);
    expect(await found(agent)).toEqual([]);
    expect(await found(agent, "ben")).toEqual([]);
    expect(await found(as("outsider"), "ben")).toEqual([]);
  });

  it("come once for each workspace, with its name", async () => {
    expect(await found(as("outsider"))).toEqual(["anna"]);
    const { items } = await everywhere(as("anna"), "o");
    const where = items.map(({ id, workspace }) => [nameOf(id), workspace.id]);
    expect(where).toContainEqual(["owner", ws.own]);
    expect(where).toContainEqual(["outsider", ws.other]);
    const other = { workspace: [ws.other] };
    expect(await found(as("anna"), "o", other)).toEqual(["outsider"]);
  });

  it("have an address only for whoever manages the members, and by it as before", async () => {
    const mail = `anna-chatpeople-${run}@qatlas-one.test`;
    const [mine] = (await everywhere(as("owner"), mail)).items;
    expect(mine).toMatchObject({ id: ids.anna, email: mail, managed: true });
    const [theirs] = (await everywhere(as("guest"), "anna")).items;
    expect(theirs).toMatchObject({ email: null, managed: false });
    expect(await found(as("ben"), mail)).toEqual([]);
  });

  it("are found by a short form only when it is asked for, and no others by it", async () => {
    expect(await found(as("ben"), "anbe")).toEqual([]);
    expect(await shortly(as("ben"), "anbe")).toEqual(["anna"]);
    expect(await shortly(as("guest"), "caju")).toEqual([]);
    expect(await shortly(agent, "bean")).toEqual([]);
  });
});

describe("with 500 people", () => {
  const large = { ...scope, workspaceId: ws.large };
  const idOf = new Map<string, string>();
  beforeAll(() => {
    expect(new Set(NAMES_TO_TYPE.map(([name]) => name)).size).toBe(500);
    admin(`WITH added AS (
  INSERT INTO app.auth_user (id, name, email, email_verified)
    SELECT gen_random_uuid(), n.name, n.at || '-chatnames-${run}@qatlas-one.test', true
      FROM unnest(ARRAY[${NAMES_TO_TYPE.map(([name]) => `'${name}'`).join(",")}]) WITH ORDINALITY n (name, at)
  RETURNING id)
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) SELECT '${ws.large}', id, ${role("member")} FROM added;`);
    const rows = JSON.parse(
      psql(
        "postgres",
        `SELECT json_agg(json_build_object('id', id, 'name', name)) FROM app.auth_user WHERE email LIKE '%-chatnames-${run}@qatlas-one.test'`,
      ),
    ) as { id: string; name: string }[];
    for (const { id, name } of rows) idOf.set(name, id);
  });

  it("finds each of them first with at most four letters", async () => {
    await withSharedTransaction(as("owner"), async () => {
      const missed: string[] = [];
      for (const [name, text] of NAMES_TO_TYPE) {
        expect([...text].length, name).toBeLessThanOrEqual(4);
        const page = await findPeople(as("owner"), large, { text, limit: 1 });
        if (page!.items[0]?.id !== idOf.get(name)) {
          missed.push(`${text}: ${page!.items[0]?.name} for ${name}`);
        }
      }
      expect(missed).toEqual([]);
    });
  });
});

it("is red on purpose", () => {
  expect("red").toBe("green");
});
