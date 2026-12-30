import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { once } from "node:events";
import { afterAll, beforeAll, expect, it } from "vitest";
import { accountActor } from "@/lib/auth/actor";
import { createInvitationToken } from "@/lib/invitations/token";
import { withActingAccount } from "./psql-db";
import { baseUrl, psql, psqlConnection, psqlSession, waitFor } from "./stack";

const run = randomBytes(4).toString("hex");
// Sorted, so that the two invitees open the first and the last workspace of any fixed order.
const workspaces = [randomUUID(), randomUUID()].sort();
const invitees = workspaces.map((opened, i) => ({
  email: `gleichzeitig-${i}-${run}@qatlas-one.test`,
  opened: { id: randomUUID(), workspace: opened, ...createInvitationToken() },
  other: {
    id: randomUUID(),
    workspace: workspaces[1 - i]!,
    ...createInvitationToken(),
  },
}));
// An own rate limit budget per run, apart from the other test files.
const clientAddress = `198.18.${randomInt(256)}.${randomInt(256)}`;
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
      "X-Forwarded-For": clientAddress,
    },
    body: JSON.stringify({
      token,
      password: randomBytes(18).toString("base64url"),
    }),
  });
}

/** Waits until `count` other sessions wait for a lock in a query that contains `text`. */
async function expectWaiting(text: string, count: number): Promise<void> {
  const waiting = await waitFor(
    async () =>
      psql(
        "postgres",
        `SELECT count(*) FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND query LIKE '%${text}%' AND pid <> pg_backend_pid()`,
      ),
    (value) => value === String(count),
    20_000,
    200,
  );
  expect(waiting).toBe(String(count));
}

/** Two workspaces, sorted by id, and one address with an open invitation into each. */
function invitedTwice(name: string) {
  const ids = [randomUUID(), randomUUID()].sort();
  const email = `${name}-${run}@qatlas-one.test`;
  const invitations = ids.map((workspace) => ({
    id: randomUUID(),
    workspace,
    ...createInvitationToken(),
  }));
  psql(
    "postgres",
    `INSERT INTO app.workspace (id, name) VALUES ${ids.map((id) => `('${id}', 'Gleichzeitig ${run}')`).join(",")};
     INSERT INTO app.invitation (id, email, token_hash, expires_at, workspace_id, role_id)
     VALUES ${invitations
       .map(
         (
           i,
         ) => `('${i.id}', '${email}', '${i.hash}', now() + interval '1 day', '${i.workspace}',
                  (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'member'))`,
       )
       .join(",")}`,
  );
  return {
    ids,
    email,
    invitations,
    remove: () =>
      psqlSession(
        "postgres",
        `DELETE FROM app.invitation WHERE email = '${email}';
DELETE FROM app.workspace WHERE id IN (${list(ids)});
DELETE FROM app.auth_user WHERE email = '${email}';`,
      ),
  };
}

const memberships = (email: string) =>
  psql(
    "postgres",
    `SELECT count(*) FROM app.workspace_member m JOIN app.auth_user u ON u.id = m.user_id
      WHERE u.email = '${email}'`,
  );
const sequence = (workspace: string) =>
  psql(
    "postgres",
    `SELECT string_agg(seq::text, ',' ORDER BY seq) FROM app.change WHERE workspace_id = '${workspace}'`,
  );

it("accepts invitations into the same workspaces in opposite order at the same time", async () => {
  // Holding the further invitations stops both acceptances halfway, so that they overlap for sure.
  const responses = await withActingAccount(
    accountActor(randomUUID()),
    async (client) => {
      await client.run(
        `SELECT 1 FROM app.invitation WHERE id IN (${list(invitees.map((i) => i.other.id))}) FOR UPDATE;`,
      );
      const pending = Promise.all(invitees.map((i) => accept(i.opened.token)));
      await expectWaiting("accept_open_workspace_invitations", 2);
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
    expect(sequence(workspace)).toBe("1,2,3,4");
  }
  expect(
    psql(
      "postgres",
      `SELECT count(*) FROM app.invitation WHERE email IN (${emails}) AND accepted_at IS NULL`,
    ),
  ).toBe("0");
});

it("accepts one of two invitations of the same address opened at the same time", async () => {
  const { ids, email, invitations, remove } = invitedTwice("zweifach");
  try {
    // Holding both invitations lets neither acceptance get ahead before the other has started.
    const { pending } = await withActingAccount(
      accountActor(randomUUID()),
      async (client) => {
        await client.run(
          `SELECT 1 FROM app.invitation WHERE id IN (${list(invitations.map((i) => i.id))}) FOR UPDATE;`,
        );
        const pending = Promise.all(invitations.map((i) => accept(i.token)));
        await expectWaiting("invitation", 2);
        return { pending };
      },
    );
    const responses = await pending;
    expect(responses.map((r) => r.status).sort()).toEqual([200, 400]);
    const refused = responses.find((r) => r.status === 400)!;
    expect(await refused.json()).toEqual({ error: "invalid" });
    expect(memberships(email)).toBe("2");
    for (const id of ids) expect(sequence(id)).toBe("1,2");
  } finally {
    remove();
  }
});

it("accepts an invitation while expired changes of its workspaces are deleted", async () => {
  const { ids, email, invitations, remove } = invitedTwice("aufraeumen");
  try {
    // The heads are stored against the fixed order, so that an unordered cleanup starts at the end.
    psqlSession(
      "postgres",
      [...ids]
        .reverse()
        .map(
          (
            id,
          ) => `INSERT INTO app.change_head (workspace_id, last_seq) VALUES ('${id}', 1);
INSERT INTO app.change (workspace_id, seq, object_type, object_id, kind, created_at)
VALUES ('${id}', 1, 'workspace', '${id}', 'upsert', now() - interval '31 days');`,
        )
        .join("\n"),
    );
    // Both queue for the first head, the acceptance ahead of the cleanup.
    const holder = psqlConnection("postgres");
    let accepted: Promise<Response>;
    let cleaned: Promise<unknown>;
    try {
      const locked = once(holder.stdout!, "data");
      holder.stdin!.write(
        `BEGIN; SELECT 1 FROM app.change_head WHERE workspace_id = '${ids[0]}' FOR UPDATE;\n`,
      );
      await locked;
      accepted = accept(invitations[0]!.token);
      await expectWaiting("accept_open_workspace_invitations", 1);
      cleaned = withActingAccount(accountActor(randomUUID()), (client) =>
        client.query("SELECT app.delete_expired_changes()"),
      );
      // Settled later, so a failure before that must not count as unhandled.
      cleaned.catch(() => undefined);
      await expectWaiting("delete_expired_changes", 1);
    } finally {
      holder.stdin!.end("COMMIT;\n");
    }
    expect((await accepted).status).toBe(200);
    await cleaned;
    expect(memberships(email)).toBe("2");
    for (const id of ids) {
      expect(sequence(id)).toBe("2,3");
      expect(
        psql(
          "postgres",
          `SELECT last_seq || ',' || removed_through FROM app.change_head WHERE workspace_id = '${id}'`,
        ),
      ).toBe("3,1");
    }
  } finally {
    remove();
  }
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
