import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  baseUrl,
  compose,
  killWorker,
  psql,
  psqlConnection,
  psqlSession,
  startWorker,
  waitFor,
} from "./stack";
import {
  checksums,
  idsOf,
  MAY_STAY,
  MOVING,
  namedIn,
  rowsOf,
  tablesElsewhere,
  unsortedTables,
} from "./workspace-reste";
import { filledWorkspace } from "./workspace-voll-daten";

// The end of a deleted workspace: when its time is over the worker deletes it with everything in it, in steps that
// can stop anywhere, and nothing else. Only workspaces of this file are deleted. What is compared is theirs too, so
// that nothing else in the database matters.

const people = {
  owner: randomUUID(),
  member: randomUUID(),
  leaver: randomUUID(),
};
/** A member of both as well, whose tokens the deletion changes. */
const agent = randomUUID();
const tokens = {
  everywhere: createApiTokenValue(),
  onlyGone: createApiTokenValue(),
  onlyPlaceOfGone: createApiTokenValue(),
  both: createApiTokenValue(),
  onlyBeside: createApiTokenValue(),
};
const gone = filledWorkspace("Aufgegeben", people);
const beside = filledWorkspace("Nebenan", people);
/** So many that the worker can be stopped between them. */
const TASKS = 10_000;
/** Small ones, each for one test. */
const small: string[] = [];

const sql = (text: string) => psql("postgres", text);
function admin(text: string): string {
  const out = psqlSession("postgres", text);
  expect(out, text.slice(0, 300)).not.toMatch(/ERROR|FATAL/);
  return out;
}
const inApp = (script: string) =>
  compose(["exec", "-T", "app", "sh", "-c", script]).trim();
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const list = (values: string[]) => values.map((it) => `'${it}'`).join(",");

/** What the runtime role says as the account, or as the worker without one. */
const asRole = (statement: string, account = "") =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${account}', true) \\g /dev/null
${statement};
COMMIT;`,
  );
const step = (id: string) => asRole(`SELECT app.purge_workspace('${id}', 500)`);
/** All steps that are left. */
function purge(id: string): void {
  for (let said = "t"; said !== "f"; said = step(id)) {
    if (said !== "t") throw new Error(said);
  }
}

const bringBack = (id: string, account = people.owner) =>
  asRole(`SELECT app.restore_workspace('${id}')`, account);
const exists = (id: string) =>
  sql(`SELECT count(*) FROM app.workspace WHERE id = '${id}'`) === "1";

/** Deletes it as its owner and moves that into the past. */
function deleteWorkspace(id: string, ago: string): void {
  const name = sql(`SELECT name FROM app.workspace WHERE id = '${id}'`);
  expect(
    asRole(`SELECT app.delete_workspace('${id}', '${name}')`, people.owner),
  ).toBe("deleted");
  deletedAgo(id, ago);
}
/** For the worker in time. Much later it gives the owners another week. */
const JUST_OVER = "30 days 1 minute";
const deletedAgo = (id: string, ago: string) =>
  admin(
    `UPDATE app.deleted_workspace SET deleted_at = now() - interval '${ago}' WHERE workspace_id = '${id}';`,
  );
function smallWorkspace(): { id: string; project: string } {
  const [id, project] = [randomUUID(), randomUUID()];
  small.push(id);
  admin(`INSERT INTO app.workspace (id, name) VALUES ('${id}', 'Klein');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${id}', '${people.owner}', ${role("owner")});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${id}', 'Projekt');`);
  return { id, project };
}

const enqueue = (type: string) =>
  sql(`INSERT INTO app.job (type) VALUES ('${type}')`);
const status = async (path: string) =>
  (
    await fetch(new URL(`/api/v1${path}`, baseUrl), {
      headers: { Authorization: `Bearer ${tokens.everywhere.token}` },
    })
  ).status;

/** The sum of each content that the storage has, null without one. */
function contents(keys: string[]): Record<string, string | null> {
  const out = inApp(
    `cd /data/files && for k in ${keys.join(" ")}; do [ -e "$k" ] && sha256sum "$k" || echo "null $k"; done`,
  );
  return Object.fromEntries(
    out.split("\n").map((line) => {
      const [sum, key] = line.trim().split(/\s+/);
      return [key!, sum === "null" ? null : sum!];
    }),
  );
}
const store = (keys: string[]) =>
  inApp(
    `cd /data/files && for k in ${keys.join(" ")}; do mkdir -p "$(dirname "$k")" && printf 'content of %s' "$k" > "$k"; done`,
  );

beforeAll(() => {
  const everybody = [...Object.values(people), agent];
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${everybody.map((id) => `('${id}', 'Konto', '${id}@qatlas-one.test', true, true)`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${everybody.map((id) => `('s', 'b', '${id}', true)`).join(",")};`);
  for (const { id, ids, sql: rows } of [gone, beside]) {
    admin(rows);
    admin(`INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${id}', '${agent}', ${role("owner")});
INSERT INTO app.job (type, payload, status, finished_at) VALUES
  ('test.page', '{"pageId": "${ids.page}"}', 'failed', now()), ('test.webhook', '{"id": "${ids.webhook}"}', 'failed', now()),
  ('test.notification', '{"id": "${ids.notification}"}', 'failed', now()), ('test.workspace', '{"id": "${id}"}', 'done', now());`);
  }
  const limited = (
    name: keyof typeof tokens,
    workspaces: string[] | null,
    places: string[] = [],
  ) =>
    `('${agent}', '${name}', '${tokens[name].hash}', '${tokens[name].displayPrefix}', ${
      workspaces
        ? `'{${workspaces.join(",")}}', '{${places.join(",")}}'`
        : "NULL, NULL"
    })`;
  admin(`INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ${[
    limited("everywhere", null),
    limited("onlyGone", [gone.id]),
    limited("onlyPlaceOfGone", [], [gone.ids.project!]),
    limited(
      "both",
      [gone.id, beside.id],
      [gone.ids.teamspace!, beside.ids.project!],
    ),
    limited("onlyBeside", [beside.id]),
  ].join(",")};
CREATE TEMP TABLE many AS SELECT gen_random_uuid() AS id FROM generate_series(1, ${TASKS});
BEGIN;
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT id, '${gone.id}', 'Eine von vielen', (SELECT s.id FROM app.task_status s WHERE s.workspace_id = '${gone.id}' ORDER BY s.position LIMIT 1) FROM many;
INSERT INTO app.task_project (task_id, project_id, workspace_id) SELECT id, '${gone.ids.project}', '${gone.id}' FROM many;
COMMIT;
INSERT INTO app.task_history (task_id, workspace_id, field) SELECT id, '${gone.id}', 'title' FROM many, generate_series(1, 3);`);
});

afterAll(() => {
  const workspaces = [gone.id, beside.id, ...small];
  // The way that takes everything along.
  for (const id of workspaces.filter(exists)) {
    admin(`INSERT INTO app.deleted_workspace (workspace_id, deleted_at) VALUES ('${id}', now() - interval '${JUST_OVER}')
  ON CONFLICT (workspace_id) DO UPDATE SET deleted_at = now() - interval '${JUST_OVER}';`);
    purge(id);
  }
  admin(`DELETE FROM app.account_event WHERE workspace_id IN (${list(workspaces)});
DELETE FROM app.auth_user WHERE id IN (${list([...Object.values(people), agent])});`);
});

describe("a workspace whose time is over", () => {
  it("has no table that this test does not know", () => {
    expect(
      unsortedTables(),
      "Each of these tables is new or has changed. If it belongs to a workspace, by its workspace_id or a foreign key, add a row to tests/integration/workspace-voll-daten.ts. Otherwise name it with the reason in IN_NO_WORKSPACE of tests/integration/workspace-reste.ts.",
    ).toEqual([]);
    expect(tablesElsewhere()).toBe("");
  });

  it("ends without a trace, also after a crash of the worker, and nothing beside it changes", async () => {
    const [its, others] = [gone, beside].map(({ keys }) =>
      Object.values(keys),
    ) as [string[], string[]];
    store([...its, ...others]);
    const stored = contents(others);
    expect(Object.values(stored)).not.toContain(null);

    expect(await status(`/tasks/${gone.ids.task}`)).toBe(200);
    const seenAs = () =>
      asRole(
        `SELECT count(*), app.open_app_as('${gone.ids.app}', '${people.owner}') IS NULL FROM app.app_people('${gone.ids.app}')`,
        agent,
      );
    expect(seenAs()).toMatch(/^1\|/);
    const servedAt = () =>
      asRole(
        `SELECT app.read_public_domain('d-${gone.id}.example.com') IS NOT NULL`,
      );
    expect(servedAt()).toBe("t");
    deleteWorkspace(gone.id, "29 days");
    expect(seenAs()).toBe("0|t");
    expect(servedAt()).toBe("f");
    const empty = (id: string) =>
      Object.entries(rowsOf(id)).flatMap(([table, rows]) =>
        rows > 0 ? [] : [table],
      );
    const howTo =
      "Each of these tables has no row in the workspace, so nothing shows that its rows are deleted. Add one to tests/integration/workspace-voll-daten.ts.";
    expect(
      empty(gone.id).filter((table) => !(table in MOVING)),
      howTo,
    ).toEqual([]);
    expect(
      empty(beside.id).filter((table) => !(table in MOVING)),
      howTo,
    ).toEqual(["account_event", "deleted_workspace"]);
    const names = [...idsOf(gone.id), ...its];
    expect(names).toEqual(
      expect.arrayContaining([gone.id, gone.ids.entry, gone.ids.image]),
    );

    // Until the worker has done what it does with new rows.
    const look = () => checksums(gone.id, beside.id, Object.values(people));
    let before = look();
    await waitFor(
      async () => {
        const last = before;
        await new Promise((resolve) => setTimeout(resolve, 500));
        before = look();
        return JSON.stringify(before) === JSON.stringify(last);
      },
      Boolean,
      30_000,
    );

    const tasksLeft = () =>
      Number(
        sql(`SELECT count(*) FROM app.task WHERE workspace_id = '${gone.id}'`),
      );
    const all = tasksLeft();
    deletedAgo(gone.id, JUST_OVER);
    enqueue("workspaces.purge");
    await waitFor(async () => tasksLeft() < all, Boolean, 60_000, 50);
    await killWorker();
    try {
      const left = tasksLeft();
      expect(left).toBeGreaterThan(0);
      expect(left).toBeLessThan(all);
      expect(bringBack(gone.id)).toBe("expired");
      expect(
        asRole(
          "SELECT restorable FROM app.own_deleted_workspaces()",
          people.owner,
        ),
      ).toBe("f");
      const still = sql(
        `SELECT id FROM app.task WHERE workspace_id = '${gone.id}' LIMIT 1`,
      );
      for (const path of [
        `/workspaces/${gone.id}/projects`,
        `/projects/${gone.ids.project}`,
        `/tasks/${still}`,
        `/pages/${gone.ids.page}`,
        `/files/${gone.ids.file}/content`,
        `/bases/${gone.ids.base}`,
        `/boards/${gone.ids.board}`,
      ]) {
        expect(await status(path), path).toBe(404);
      }
      expect(await status(`/tasks/${beside.ids.task}`)).toBe(200);
    } finally {
      // The killed one counts as running for minutes.
      admin(
        "UPDATE app.job SET locked_at = now() - interval '1 hour' WHERE type = 'workspaces.purge' AND status = 'running';",
      );
      await startWorker();
    }
    await waitFor(async () => !exists(gone.id), Boolean, 120_000, 200);
    expect(exists(gone.id)).toBe(false);

    // An upload may still be writing for a day.
    const waiting = () =>
      sql(
        `SELECT count(*) FROM app.file_removal WHERE storage_key IN (${list(its)})`,
      );
    admin(
      `UPDATE app.file_removal SET due_at = now() WHERE storage_key IN (${list(its)});`,
    );
    enqueue("files.cleanup");
    expect(
      await waitFor(
        async () => waiting(),
        (count) => count === "0",
        60_000,
        200,
      ),
    ).toBe("0");
    expect(Object.values(contents(its)).filter(Boolean)).toEqual([]);

    expect(
      Object.keys(namedIn(names)),
      "Rows of these tables still name something of the workspace. app.purge_workspace has to delete what no foreign key takes along.",
    ).toEqual(Object.keys(MAY_STAY));
    expect(
      sql(
        `SELECT string_agg(action || ' ' || (actor_id IS NOT NULL), ', ' ORDER BY id) FROM app.account_event WHERE workspace_id = '${gone.id}'`,
      ),
    ).toBe("workspace_deleted true, workspace_purged false");

    expect(look()).toEqual(before);
    expect(contents(others)).toEqual(stored);
    expect(
      sql(
        `SELECT count(*) FROM app.job WHERE type LIKE 'test.%' AND payload::text ~ '${beside.id}|${beside.ids.page}|${beside.ids.webhook}|${beside.ids.notification}'`,
      ),
    ).toBe("4");
  }, 300_000);

  it("leaves no token more than it could reach before", async () => {
    const scopes = JSON.parse(
      sql(
        `SELECT json_object_agg(name, json_build_array(workspace_ids, project_ids)) FROM app.api_token WHERE user_id = '${agent}'`,
      ),
    );
    // Those limited to the workspace are gone, not without a limit.
    expect(scopes).toEqual({
      everywhere: [null, null],
      both: [[beside.id], [beside.ids.project]],
      onlyBeside: [[beside.id], []],
    });
    const as = async (name: keyof typeof tokens) =>
      (
        await fetch(new URL(`/api/v1/tasks/${beside.ids.task}`, baseUrl), {
          headers: { Authorization: `Bearer ${tokens[name].token}` },
        })
      ).status;
    expect(await as("onlyGone")).toBe(401);
    expect(await as("onlyPlaceOfGone")).toBe(401);
    expect(await as("both")).toBe(200);
  });

  it("ends as well when nobody is left in it", () => {
    const { id, project } = smallWorkspace();
    deleteWorkspace(id, "31 days");
    admin(`DELETE FROM app.workspace_member WHERE workspace_id = '${id}';`);
    // One more week at the most, whoever is there to use it.
    expect(step(id)).toBe("f");
    expect(exists(id)).toBe(true);
    deletedAgo(id, JUST_OVER);
    purge(id);
    expect(exists(id)).toBe(false);
    expect(Object.keys(namedIn([id, project]))).toEqual(Object.keys(MAY_STAY));
  });
});

describe("the end of the time", () => {
  it("is not a moment too early: until then nothing is deleted and the owner takes it back", () => {
    const { id } = smallWorkspace();
    deleteWorkspace(id, "29 days 23 hours 59 minutes");
    const rows = rowsOf(id);
    expect(asRole("SELECT app.workspaces_to_purge()")).not.toContain(id);
    expect(step(id)).toBe("f");
    expect(rowsOf(id)).toEqual(rows);
    expect(bringBack(id)).toBe("restored");
    // Nothing deletes one that is not deleted, however long ago it was.
    expect(step(id)).toBe("f");
    expect(exists(id)).toBe(true);

    deleteWorkspace(id, "30 days 1 second");
    expect(asRole("SELECT app.workspaces_to_purge()")).toContain(id);
    expect(bringBack(id)).toBe("expired");
    expect(step(id)).toBe("t");
    // Begun is begun.
    deletedAgo(id, "1 day");
    expect(bringBack(id)).toBe("expired");
    expect(step(id)).toBe("t");
  });

  it("comes a week later with a new notice when the worker is late, but goes on where it has begun", () => {
    const { id } = smallWorkspace();
    const notices = () =>
      sql(
        `SELECT string_agg(id || ' ' || (actor_id IS NULL), ',') FROM app.notification WHERE workspace_id = '${id}' AND event = 'workspace_deleted' AND account_id = '${people.owner}'`,
      );
    deleteWorkspace(id, "30 days 7 hours");
    const old = notices();
    expect(old).toMatch(/^\S+ false$/);
    expect(bringBack(id)).toBe("expired");
    expect(step(id)).toBe("f");
    expect(
      sql(
        `SELECT app.workspace_deletion_until(deleted_at) - now() BETWEEN interval '6 days 23 hours' AND interval '7 days', purge_started_at IS NULL FROM app.deleted_workspace WHERE workspace_id = '${id}'`,
      ),
    ).toBe("t|t");
    expect(notices()).toMatch(/^\S+ true$/);
    expect(notices().split(" ")[0]).not.toBe(old.split(" ")[0]);
    // Not again and again.
    const told = notices();
    expect(step(id)).toBe("f");
    expect(notices()).toBe(told);
    expect(bringBack(id)).toBe("restored");

    deleteWorkspace(id, "31 days");
    expect(step(id)).toBe("f");
    deletedAgo(id, JUST_OVER);
    expect(step(id)).toBe("t");
    deletedAgo(id, "60 days");
    expect(step(id)).toBe("t");
    purge(id);
    expect(exists(id)).toBe(false);
  });

  it("has one winner when taking it back and deleting it meet", async () => {
    /** Holds the first in its transaction while the second waits. */
    async function meet(
      id: string,
      first: string,
      second: string,
    ): Promise<string> {
      const holder = psqlConnection("buketz_app");
      try {
        const held = new Promise<void>((resolve) =>
          holder.stdout!.on(
            "data",
            (chunk) => String(chunk).includes("@@") && resolve(),
          ),
        );
        holder.stdin!.write(`BEGIN;\n${first}\n\\echo @@\n`);
        await held;
        const waiter = psqlConnection("buketz_app");
        let said = "";
        waiter.stdout!.on("data", (chunk) => (said += String(chunk)));
        const done = new Promise((resolve) => waiter.on("close", resolve));
        waiter.stdin!.end(`BEGIN;\n${second}\nCOMMIT;\n`);
        // Until it waits for the lock.
        const waits = await waitFor(
          async () =>
            sql(
              `SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ~ '${id}'`,
            ),
          (count) => count === "1",
          10_000,
          100,
        );
        expect(waits).toBe("1");
        // The time ends meanwhile.
        await waitFor(
          async () =>
            sql(
              `SELECT app.workspace_deletion_until(deleted_at) < now() FROM app.deleted_workspace WHERE workspace_id = '${id}'`,
            ),
          (over) => over === "t",
          20_000,
          200,
        );
        holder.stdin!.end("COMMIT;\n");
        await done;
        return said.trim().split("\n").pop()!;
      } finally {
        holder.kill();
      }
    }
    const taken = (
      id: string,
    ) => `SELECT set_config('buketz.acting_account', '${people.owner}', true);
SELECT app.restore_workspace('${id}');`;

    const kept = smallWorkspace().id;
    deleteWorkspace(kept, "29 days 23 hours 59 minutes 50 seconds");
    // Looks for the time only after the wait, when nothing is left to delete.
    expect(
      await meet(
        kept,
        taken(kept),
        `SELECT app.purge_workspace('${kept}', 500);`,
      ),
    ).toBe("f");
    expect(exists(kept)).toBe(true);
    expect(
      sql(
        `SELECT count(*) FROM app.deleted_workspace WHERE workspace_id = '${kept}'`,
      ),
    ).toBe("0");

    const lost = smallWorkspace().id;
    deleteWorkspace(lost, "30 days 1 second");
    expect(
      await meet(
        lost,
        `SELECT app.purge_workspace('${lost}', 500);`,
        taken(lost),
      ),
    ).toBe("expired");
    purge(lost);
    expect(exists(lost)).toBe(false);
  });
});

describe("nobody but the worker", () => {
  it("deletes anything for good", () => {
    const { id } = smallWorkspace();
    const inUse = smallWorkspace().id;
    const functions = [
      `app.workspaces_to_purge()`,
      `app.purge_workspace('${id}', 500)`,
      `app.purge_workspace_jobs('${id}')`,
      `app.purge_workspace_tokens('${id}')`,
      `app.purge_rows('{{task,true}}', '{}', 500)`,
    ];
    deleteWorkspace(id, "31 days");
    const rows = rowsOf(id);
    for (const account of [people.owner, people.member, agent]) {
      for (const call of functions) {
        expect(asRole(`SELECT ${call}`, account), call).toMatch(
          /only the worker|permission denied/,
        );
      }
    }
    // The parts are closed to the worker too, and what it may call does nothing with one that is in use.
    for (const call of functions.slice(2))
      expect(asRole(`SELECT ${call}`), call).toContain("permission denied");
    expect(step(inUse)).toBe("f");
    // Nor can the runtime role make one look deleted or its time over.
    for (const write of [
      `UPDATE app.deleted_workspace SET purge_started_at = now()`,
      `UPDATE app.deleted_workspace SET emptied_at = now()`,
      `INSERT INTO app.deleted_workspace (workspace_id, deleted_at) VALUES ('${inUse}', 'epoch')`,
      `DELETE FROM app.account_event`,
    ]) {
      for (const account of ["", people.owner])
        expect(asRole(write, account), write).toContain("permission denied");
    }
    asRole(
      `DELETE FROM app.workspace WHERE id IN ('${id}', '${inUse}')`,
      people.owner,
    );
    asRole(`DELETE FROM app.workspace WHERE id IN ('${id}', '${inUse}')`);
    expect(rowsOf(id)).toEqual(rows);
    expect(exists(inUse)).toBe(true);
  });
});
