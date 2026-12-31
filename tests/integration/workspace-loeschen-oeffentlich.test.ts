import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  guestJoinPath,
  guestSessionPath,
  INVITATION_ACCEPT_PATH,
} from "@/lib/auth/routes";
import { verifyInvitation } from "@/lib/invitations";
import { createGuestLink, publish, sharePageWithAccount } from "@/lib/shares";
import {
  actor,
  admin,
  call,
  ids,
  newPage,
  ok,
  role,
  roleId,
  sql,
  team,
  ws,
} from "./persoenlicher-bereich-daten";
import { baseUrl, psqlSession } from "./stack";
import {
  near,
  setUpDeletion,
  tearDownDeletion,
  whileDeleted,
} from "./workspace-loeschen-daten";

// What leads into a deleted workspace without being a member of a place: public links, guests of a board,
// shared pages and invitations. Each of them is open before, leads nowhere meanwhile and is open again after.
vi.mock("@/lib/db", () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => ({
  getSessionFor: async (headers: Headers) => ({
    user: { id: headers.get("x-account") },
  }),
}));
vi.mock("@/lib/auth/confirm-code", () => ({
  confirmTotpCode: async () => ({ status: "confirmed" }),
}));

const owner = actor("owner");
const origin = new URL(baseUrl).origin;
/** Each one from another address, so that the limits stay out of the way. */
const http = (method: string, path: string, init: RequestInit = {}) =>
  fetch(new URL(path, baseUrl), {
    redirect: "manual",
    ...init,
    method,
    headers: {
      "X-Forwarded-For": `10.${randomInt(200, 250)}.${randomInt(256)}.${randomInt(256)}`,
      ...(method === "GET" ? {} : { Origin: origin }),
      ...init.headers,
    },
  });
async function status(response: Promise<Response>): Promise<number> {
  const answer = await response;
  await answer.arrayBuffer();
  return answer.status;
}
/** What the work tells before, while the workspace is deleted and after. */
async function throughDeletion<T>(look: () => Promise<T>): Promise<[T, T, T]> {
  return [await look(), await whileDeleted(look), await look()];
}

beforeAll(setUpDeletion);
afterAll(tearDownDeletion);

describe("without a membership in the place", () => {
  it("a public link leads nowhere meanwhile", async () => {
    const page = await ok(
      call(
        "member",
        "POST",
        `/teamspaces/${team.teamspace}/pages`,
        newPage("Offen", "Ein öffentlicher Satz."),
      ),
      201,
    );
    const result = await publish(
      owner,
      { kind: "page", id: page.id },
      { searchable: true },
    );
    if (result.status !== "published") throw new Error(result.status);
    const { path } = result.share;
    expect(await throughDeletion(() => status(http("GET", path)))).toEqual([
      200, 404, 200,
    ]);
    // It is hidden, not ended.
    expect(
      sql(
        `SELECT count(*) FROM app.public_share WHERE id = '${result.share.id}'`,
      ),
    ).toBe("1");
  });

  it("a base on a public page stays, unless who showed it lost the right meanwhile", async () => {
    const page = await ok(
      call(
        "member",
        "POST",
        `/teamspaces/${team.teamspace}/pages`,
        newPage("Mit Base", "Eine Base."),
      ),
      201,
    );
    const result = await publish(
      owner,
      { kind: "page", id: page.id },
      { searchable: true },
    );
    if (result.status !== "published") throw new Error(result.status);
    const [table, shown] = [randomUUID(), randomUUID()];
    admin(`INSERT INTO app.base_table_with_trash (id, workspace_id, base_id, name, position) VALUES ('${table}', '${ws.own}', '${team.base}', 'Bestand', 99);
INSERT INTO app.public_base (id, workspace_id, share_id, place_id, page_id, base_id, table_id, definition, print, created_by)
  VALUES ('${shown}', '${ws.own}', '${result.share.id}', '${team.teamspace}', '${page.id}', '${team.base}', '${table}', '{}', '', '${ids.owner}');`);
    const isShown = () =>
      sql(
        `SELECT count(*) FROM app.public_base b WHERE b.id = '${shown}' AND app.is_public_base_valid(b)`,
      );
    expect(await throughDeletion(async () => isShown())).toEqual([
      "1",
      "0",
      "1",
    ]);
    const lock = (at: string) =>
      admin(
        `UPDATE app.auth_user SET locked_at = ${at} WHERE id = '${ids.owner}';`,
      );
    try {
      await whileDeleted(async () => lock("now()"));
    } finally {
      lock("NULL");
    }
    expect(isShown()).toBe("0");
  });

  it("a guest is out, and in again with the same session", async () => {
    const board = await ok(
      call("member", "POST", `/projects/${team.project}/boards`, {
        name: "Workshop",
      }),
      201,
    );
    const result = await createGuestLink(owner, board.id, { canDraw: true });
    if (result.status !== "created") throw new Error(result.status);
    const { id } = result.link;
    const secret = result.path.split("#")[1]!;
    const join = () =>
      http("POST", guestJoinPath(id), {
        body: JSON.stringify({ secret, name: "Gustav" }),
      });
    const joined = await join();
    expect(joined.status, await joined.clone().text()).toBe(200);
    const Cookie = joined.headers.getSetCookie()[0]!.split(";")[0]!;
    expect(
      await throughDeletion(async () => [
        await status(join()),
        await status(
          http("GET", guestSessionPath(id), { headers: { Cookie } }),
        ),
      ]),
    ).toEqual([
      [200, 200],
      [404, 404],
      [200, 200],
    ]);
  });

  it("a shared page is gone for whoever it was shared with", async () => {
    const shared = await sharePageWithAccount(owner, team.page, ids.guest, {
      roleId: roleId("project_viewer"),
      subpages: false,
    });
    expect(shared.status).toBe("shared");
    const look = () =>
      status(call("guest", "GET", `/shared-pages/${team.page}`));
    expect(await throughDeletion(look)).toEqual([200, 404, 200]);
  });
});

describe("an invitation", () => {
  const issued: string[] = [];
  /** Into a workspace, with the token of its link. */
  function invite(address: string, workspace: string): string {
    const token = randomBytes(32).toString("base64url");
    const hash = createHash("sha256").update(token).digest("hex");
    admin(`INSERT INTO app.invitation (email, token_hash, expires_at, workspace_id, role_id)
  VALUES ('${address}', '${hash}', now() + interval '1 day', '${workspace}', ${role("member")});`);
    issued.push(address);
    return token;
  }
  const accept = (token: string) =>
    http("POST", INVITATION_ACCEPT_PATH, {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token,
        password: randomBytes(18).toString("base64url"),
      }),
    });
  const memberships = (address: string) =>
    sql(
      `SELECT COALESCE(string_agg(m.workspace_id::text, ','), '') FROM app.workspace_member m
         JOIN app.auth_user u ON u.id = m.user_id WHERE u.email = '${address}'`,
    );
  afterAll(() => {
    const list = issued.map((it) => `'${it}'`).join(",");
    admin(`DELETE FROM app.invitation WHERE email IN (${list});
DELETE FROM app.auth_user WHERE email IN (${list});`);
  });

  it("is not accepted meanwhile, and is afterwards", async () => {
    const address = `neu-${randomBytes(4).toString("hex")}@qatlas-one.test`;
    const token = invite(address, ws.own);
    expect(await verifyInvitation(token)).toEqual({ email: address });
    await whileDeleted(async () => {
      expect(await verifyInvitation(token)).toBeNull();
      expect((await accept(token)).status).toBeGreaterThanOrEqual(400);
    });
    expect(memberships(address)).toBe("");
    const accepted = await accept(token);
    expect(accepted.status, await accepted.text()).toBeLessThan(400);
    expect(memberships(address)).toBe(ws.own);
  });

  it("stays open when the address accepts another one meanwhile", async () => {
    const address = `zwei-${randomBytes(4).toString("hex")}@qatlas-one.test`;
    invite(address, ws.own);
    const token = invite(address, near.id);
    await whileDeleted(async () => {
      const accepted = await accept(token);
      expect(accepted.status, await accepted.text()).toBeLessThan(400);
    });
    expect(memberships(address)).toBe(near.id);
    expect(
      sql(
        `SELECT accepted_at IS NULL FROM app.invitation WHERE email = '${address}' AND workspace_id = '${ws.own}'`,
      ),
    ).toBe("t");
  });

  it("is not given out by the database either", async () => {
    const address = `drei-${randomBytes(4).toString("hex")}@qatlas-one.test`;
    const token = invite(address, ws.own);
    const hash = createHash("sha256").update(token).digest("hex");
    const ask = () =>
      psqlSession(
        "postgres",
        `BEGIN;
UPDATE app.invitation SET email = (SELECT email FROM app.auth_user WHERE id = '${ids.outsider}') WHERE token_hash = '${hash}';
SELECT app.accept_workspace_invitation((SELECT id FROM app.invitation WHERE token_hash = '${hash}'), '${hash}', '${ids.outsider}');
ROLLBACK;`,
      );
    expect(await throughDeletion(async () => ask())).toEqual(["t", "f", "t"]);
  });
});
