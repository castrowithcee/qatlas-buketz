import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  acting,
  admin,
  ids,
  place,
  setUp,
  sql,
  tearDown,
  ws,
  type Who,
} from "./ort-loeschen-daten";
import {
  lines,
  loggedBy,
  loggedSince,
  position,
  type Logged,
} from "./protokoll-daten";
import { psqlConnection, psqlSession } from "./stack";

// How the audit log makes lines of what happens, and that nobody but the database writes it.

let first: string;
let second: string;
beforeAll(async () => {
  await setUp();
  first = await place("project", "Erstes", "member");
  second = await place("project", "Zweites", "member");
});
afterAll(tearDown);

const newBoard = (project = first): string => {
  const id = randomUUID();
  admin(
    `INSERT INTO app.board (id, workspace_id, place_id, name) VALUES ('${id}', '${ws.own}', '${project}', 'Skizze ${id}');`,
  );
  return id;
};
// With the trash open, which shows the row that the statement leaves.
const setDeleted = (id: string, isDeleted: boolean) =>
  `SELECT set_config('buketz.board_trash', 'on', true) \\g /dev/null
UPDATE app.board SET deleted_at = ${isDeleted ? "clock_timestamp()" : "NULL"} WHERE id = '${id}';`;
const trash = async (id: string, who: Who = "manager") => {
  expect(acting(who, setDeleted(id, true))).not.toContain("ERROR");
  expect(
    sql(`SELECT deleted_at IS NOT NULL FROM app.board WHERE id = '${id}'`),
  ).toBe("t");
};
const told = (fn: () => unknown) => loggedBy(ws.own, fn);
/**
 * As if all that is in the log had happened earlier. A line gets another id, because the time goes into that of a
 * new one.
 */
const longAgo = (interval: string) =>
  admin(
    `UPDATE app.audit_entry SET at = at - interval '${interval}', line_id = md5(line_id::text)::uuid WHERE workspace_id = '${ws.own}';`,
  );
const lineOf = (id: string): string =>
  sql(
    `SELECT e.line_id FROM app.audit_entry e JOIN app.audit_item i ON i.entry_id = e.id WHERE i.object_id = '${id}' ORDER BY e.id DESC LIMIT 1`,
  );

describe("a line", () => {
  it("is what one actor does in one way at one place", async () => {
    const boards = [newBoard(), newBoard(), newBoard(), newBoard()];
    const elsewhere = newBoard(second);
    const logged = await told(async () => {
      await trash(boards[0]!);
      await trash(boards[1]!);
      await trash(boards[2]!, "managerAgent");
      await trash(boards[3]!, "member");
      await trash(elsewhere);
      expect(acting("manager", setDeleted(boards[0]!, false))).not.toContain(
        "ERROR",
      );
    });
    const line = (n: number) => logged[n]!.line;
    expect(line(1)).toBe(line(0));
    expect(
      logged.map(({ action, actor, account, place }: Logged) => [
        ...[action, actor, account, place],
      ]),
    ).toEqual([
      ["deleted", "person", ids.manager, first],
      ["deleted", "person", ids.manager, first],
      ["deleted", "token", ids.manager, first],
      ["deleted", "person", ids.member, first],
      ["deleted", "person", ids.manager, second],
      ["restored", "person", ids.manager, first],
    ]);
    expect(lines(logged).size).toBe(5);
  });

  it("goes on for as long as less than ten minutes pass", async () => {
    const boards = [newBoard(), newBoard(), newBoard()];
    await trash(boards[0]!);
    longAgo("9 minutes 30 seconds");
    await trash(boards[1]!);
    expect(lineOf(boards[1]!)).toBe(lineOf(boards[0]!));
    longAgo("10 minutes");
    await trash(boards[2]!);
    expect(lineOf(boards[2]!)).not.toBe(lineOf(boards[1]!));
  });

  it("is one also for requests at the same time, which do not wait for each other", async () => {
    longAgo("1 hour");
    const boards = [newBoard(), newBoard()];
    const before = position();
    const { stdin, stdout } = psqlConnection("buketz_app");
    stdout!.setEncoding("utf8");
    let output = "";
    const until = (mark: string) =>
      new Promise<void>((resolve) => {
        const look = () => output.includes(mark) && resolve();
        stdout!.on("data", (chunk: string) => {
          output += chunk;
          look();
        });
        look();
      });
    const token = sql(
      `SELECT id FROM app.api_token WHERE user_id = '${ids.manager}'`,
    );
    const heldBy = `SELECT set_config('buketz.acting_account', '${ids.manager}', true), set_config('buketz.acting_token', '${token}', true) \\g /dev/null`;
    const deleted = until("held");
    stdin!.write(
      `BEGIN;\n${heldBy}\n${setDeleted(boards[0]!, true)}\n\\echo held\n`,
    );
    await deleted;
    // The first one is not over: this one would give up instead of waiting.
    const other = acting(
      "managerAgent",
      `SET LOCAL lock_timeout = '100ms';\n${setDeleted(boards[1]!, true)}`,
    );
    expect(other).not.toContain("ERROR");
    expect(loggedSince(ws.own, before)).toHaveLength(1);
    const over = until("over");
    stdin!.write("COMMIT;\n\\echo over\n");
    await over;
    stdin!.end();
    const logged = loggedSince(ws.own, before);
    expect(logged.map(({ id }) => id).sort()).toEqual(boards.sort());
    // At worst two, when the clock passes a multiple of ten minutes just then.
    const [a, b] = JSON.parse(
      sql(
        `SELECT json_agg(floor(extract(epoch FROM at) / 600) ORDER BY id) FROM app.audit_entry WHERE id > ${before} AND workspace_id = '${ws.own}'`,
      ),
    );
    expect(lines(logged).size).toBe(a === b ? 1 : 2);
  });

  it("does not come from a transaction that is broken off", async () => {
    const id = newBoard();
    expect(
      await told(() =>
        psqlSession(
          "buketz_app",
          `BEGIN;
SELECT set_config('buketz.acting_account', '${ids.manager}', true) \\g /dev/null
${setDeleted(id, true)}
ROLLBACK;`,
        ),
      ),
    ).toEqual([]);
  });

  it("does not come from a change that deletes nothing", async () => {
    const id = newBoard();
    expect(
      await told(() =>
        acting(
          "manager",
          `UPDATE app.board SET name = 'Anders' WHERE id = '${id}';`,
        ),
      ),
    ).toEqual([]);
  });
});

describe("the runtime role", () => {
  it.each([
    [
      "adds an entry",
      `INSERT INTO app.audit_entry (line_id, line_key, workspace_id, action, actor, channel, object_kind, is_final, objects, at)
       VALUES (gen_random_uuid(), gen_random_uuid(), 'WS', 'deleted', 'system', 'app', 'task', true, 1, now());`,
    ],
    [
      "adds an object",
      "INSERT INTO app.audit_item (entry_id, workspace_id, object_id) VALUES (1, 'WS', gen_random_uuid());",
    ],
    ["changes an entry", "UPDATE app.audit_entry SET at = now();"],
    ["changes an object", "UPDATE app.audit_item SET title = 'Anders';"],
    ["deletes entries", "DELETE FROM app.audit_entry;"],
    ["deletes objects", "DELETE FROM app.audit_item;"],
    ["empties the log", "TRUNCATE app.audit_entry, app.audit_item;"],
    [
      "tells of a restoration",
      "INSERT INTO app.audit_restored (object_kind, ids) VALUES ('task', '{}');",
    ],
    ["reads what goes into the ids", "SELECT * FROM app.audit_salt;"],
    [
      "reads entries past the functions for it",
      "SELECT * FROM app.audit_entry;",
    ],
    [
      "reads objects past the functions for it",
      "SELECT * FROM app.audit_item;",
    ],
    [
      "writes with the function",
      "SELECT app.write_audit('deleted', 'task', false, NULL, '{}');",
    ],
    [
      "uses a source for a table of its own",
      `CREATE TEMP TABLE pg_temp.own (id uuid, deleted_at timestamptz);
CREATE TRIGGER t BEFORE DELETE ON pg_temp.own FOR EACH ROW EXECUTE FUNCTION app.audit_row('deleted', 'task', 'final');`,
    ],
  ])("never %s", async (_, statement) => {
    expect(
      await told(() =>
        expect(acting("owner", statement.replaceAll("WS", ws.own))).toContain(
          "permission denied",
        ),
      ),
    ).toEqual([]);
  });

  it("may run none of the functions of the log but those that check who asks", () => {
    expect(
      sql(
        `SELECT string_agg(p.proname, ',' ORDER BY p.proname) FROM pg_proc p
          WHERE p.pronamespace = 'app'::regnamespace AND p.proname ~ 'audit'
            AND has_function_privilege('buketz_app', p.oid, 'EXECUTE')`,
      ),
    ).toBe(
      [
        "audit_export",
        ...["audit_notice", "change_audit_alert", "change_audit_months"],
        ...["check_audit_alert", "count_audit_entry", "mute_audit_alert"],
        "purge_audit_log",
        ...["read_audit_contents", "read_audit_filters", "read_audit_line"],
        ...["read_audit_line_alerts", "read_audit_lines"],
        ...["read_audit_mutes", "read_mutable_audit_alerts"],
        ...["read_open_audit_alerts", "unmute_audit_alert"],
      ].join(","),
    );
  });
});
