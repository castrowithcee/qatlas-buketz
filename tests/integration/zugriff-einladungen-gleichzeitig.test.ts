import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { accountActor } from "@/lib/auth/actor";
import { createInvitationToken } from "@/lib/invitations/token";
import { withActingAccount } from "./psql-db";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

const run = randomBytes(4).toString("hex");
// Sorted, so that the two invitees open the first and the last workspace of any fixed order.
const workspaces = [randomUUID(), randomUUID()].sort();
const invitees = workspaces.map((opened, i) => ({
  email: `gleichzeitig-${i}-${run}@buketz.test`,
  opened: { id: randomUUID(), workspace: opened, ...createInvitationToken() },
  other: {
    id: randomUUID(),
    workspace: workspaces[1 - i]!,
    ...createInvitationToken(),
  },
}));
const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
const emails = list(invitees.map((i) => i.email));

beforeAll(() => {
  const invitations = invitees.flatMap(({ email, opened, other }) =>
    [opened, other].map(
      (i) =>
        `('${i.id}', '${email}', '${i.hash}', now() + interval '1 day', '${i.workspace}',
          (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'member'))`,
    ),
  );
  psql(
    "postgres",
    `INSERT INTO app.workspace (id, name) VALUES ${workspaces.map((id) => `('${id}', 'Gleichzeitig ${run}')`).join(",")};
     INSERT INTO app.invitation (id, email, token_hash, expires_at, workspace_id, role_id)
     VALUES ${invitations.join(",")}`,
  );
});

afterAll(() => {
  psqlSession(
    "postgres",
    `DELETE FROM app.invitation WHERE email IN (${emails});
DELETE FROM app.workspace WHERE id IN (${list(workspaces)});
DELETE FROM app.auth_user WHERE email IN (${emails});`,
  );
});

function accept(token: string): Promise<Response> {
  return fetch(new URL("/einladung/annehmen", baseUrl), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: new URL(baseUrl).origin,
      // An own rate limit budget, apart from the other test files.
      "X-Forwarded-For": "198.51.100.69",
    },
    body: JSON.stringify({
      token,
      password: randomBytes(18).toString("base64url"),
    }),
  });
}

it("accepts invitations into the same workspaces in opposite order at the same time", async () => {
  // Holding the further invitations stops both acceptances halfway, so that they overlap for sure.
  const responses = await withActingAccount(
    accountActor(randomUUID()),
    async (client) => {
      await client.run(
        `SELECT 1 FROM app.invitation WHERE id IN (${list(invitees.map((i) => i.other.id))}) FOR UPDATE;`,
      );
      const pending = Promise.all(invitees.map((i) => accept(i.opened.token)));
      const waiting = await waitFor(
        async () =>
          psql(
            "postgres",
            `SELECT count(*) FROM pg_stat_activity
              WHERE wait_event_type = 'Lock' AND query LIKE '%accept_open_workspace_invitations%'
                AND pid <> pg_backend_pid()`,
          ),
        (count) => count === "2",
        20_000,
        200,
      );
      expect(waiting).toBe("2");
      return { pending };
    },
  );

  expect((await responses.pending).map((r) => r.status)).toEqual([200, 200]);
  for (const workspace of workspaces) {
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.workspace_member m JOIN app.auth_user u ON u.id = m.user_id
          WHERE m.workspace_id = '${workspace}' AND u.email IN (${emails})`,
      ),
    ).toBe("2");
    // Two entries per membership, without a gap.
    expect(
      psql(
        "postgres",
        `SELECT string_agg(seq::text, ',' ORDER BY seq) FROM app.change WHERE workspace_id = '${workspace}'`,
      ),
    ).toBe("1,2,3,4");
  }
  expect(
    psql(
      "postgres",
      `SELECT count(*) FROM app.invitation WHERE email IN (${emails}) AND accepted_at IS NULL`,
    ),
  ).toBe("0");
});

it("creates no membership for an invitation accepted earlier", () => {
  const { email, opened } = invitees[0]!;
  psql(
    "postgres",
    `DELETE FROM app.workspace_member WHERE workspace_id = '${opened.workspace}'`,
  );
  expect(
    psql(
      "buketz_app",
      `SELECT app.accept_open_workspace_invitations('${opened.id}', (SELECT id FROM app.auth_user WHERE email = '${email}'))`,
    ),
  ).toBe("0");
  expect(
    psql(
      "postgres",
      `SELECT count(*) FROM app.workspace_member WHERE workspace_id = '${opened.workspace}'`,
    ),
  ).toBe("0");
});
