import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { hashPassword } from "better-auth/crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fromLocalTime } from "@/lib/tasks/local-time";
import { createApiTokenValue } from "@/lib/tokens/token";
import { withProof } from "./sign-in";
import { baseUrl, compose, psql, psqlConnection, psqlSession } from "./stack";

// Reminders of deadlines (app.tell_deadlines). The test gives the moment itself and never waits. All
// deadlines lie in 2090, so the worker of the stack, which asks with the real time, leaves them alone.
const origin = new URL(baseUrl).origin;
const run = randomBytes(4).toString("hex");
const names = [
  "anna", // manages projects a and b
  "ben", // edits projects a and b
  "rita", // reads project a
  "olga", // owns the workspace and reads project a
  "member", // of the workspace, without a project
  "outsider", // manages the project of another workspace
  "stranger", // without any workspace
] as const;
type Name = (typeof names)[number];
type Who = Name | { token: string };
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const sessions = byName(() => randomBytes(24).toString("hex"));
const cookies = {} as Record<Name, string>;
const narrow = createApiTokenValue(); // of ben, for project b only
const signer = {
  id: randomUUID(),
  email: `signer-deadline-${run}@qatlas-one.test`,
  password: randomBytes(18).toString("base64url"),
};
const ws = { own: randomUUID(), other: randomUUID() };
const projects = { a: randomUUID(), b: randomUUID(), foreign: randomUUID() };
const list = (values: readonly string[]) =>
  values.map((value) => `'${value}'`).join(",");
const accounts = list([...Object.values(ids), signer.id]);
const workspaces = list(Object.values(ws));
const sql = (text: string) => psql("postgres", text);

const DAY = "2090-05-10";
const EVE = "2090-05-09";
const NEXT = "2090-05-11";
/** The instant of a time on the clock of a zone. */
const at = (date: string, time: string, zone = "Europe/Berlin") =>
  fromLocalTime({ date, time }, zone)!;
const tell = (moment: string) => sql(`SELECT app.tell_deadlines('${moment}')`);

type Made = {
  date?: string;
  time?: string;
  assignee?: Name | null;
  project?: string;
};
function addTask(title: string, made: Made = {}) {
  const id = randomUUID();
  const { date = DAY, time, assignee = "ben", project = projects.a } = made;
  const out = psqlSession(
    "postgres",
    `BEGIN;
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${project}', '${ws.own}');
INSERT INTO app.task (id, workspace_id, title, status_id, assignee_id, deadline_date, deadline_at, deadline_time_zone)
  VALUES ('${id}', '${ws.own}', '${title}',
    (SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND category = 'open' LIMIT 1),
    ${assignee ? `'${ids[assignee]}'` : "NULL"},
    ${time ? `NULL, '${at(date, time)}', 'Europe/Berlin'` : `'${date}', NULL, NULL`});
COMMIT;`,
  );
  expect(out).not.toContain("ERROR");
  return id;
}
const watch = (n: Name, task: string, state = "watching") =>
  sql(
    `INSERT INTO app.watch (account_id, task_id, state) VALUES ('${ids[n]}', '${task}', '${state}')`,
  );
const zone = (n: Name, name: string) =>
  sql(
    `INSERT INTO app.account_time_zone (account_id, time_zone, chosen) VALUES ('${ids[n]}', '${name}', true)`,
  );
/** What the account has been told as "kind:title", sorted. */
const told = (n: Name) =>
  sql(
    `SELECT nt.kind || ':' || t.title FROM app.notification_task nt JOIN app.task t ON t.id = nt.task_id
      WHERE nt.account_id = '${ids[n]}' ORDER BY 1`,
  )
    .split("\n")
    .filter(Boolean);
const rows = (n: Name) =>
  Number(
    sql(`SELECT count(*) FROM app.notification WHERE account_id = '${ids[n]}'`),
  );

type Notification = {
  id: string;
  event: string;
  events: string[];
  count: number;
  workspaceId: string;
  projectId: string | null;
  taskId: string | null;
  taskTitle: string | null;
  actor: { account: { id: string } | null } | null;
  deadlines: { taskId: string; title: string; kind: string }[] | null;
};
const send = (method: string, path: string, who: Who) =>
  fetch(new URL(`/api/v1${path}`, baseUrl), {
    method,
    headers: {
      ...(typeof who === "string"
        ? { Cookie: cookies[who], Origin: origin }
        : { Authorization: `Bearer ${who.token}` }),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
    },
  });
async function notifications(who: Who) {
  const response = await send(
    "GET",
    "/notifications?fields=id,event,events,count,workspaceId,projectId,taskId,taskTitle,actor,deadlines&limit=100",
    who,
  );
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return JSON.parse(text) as { data: Notification[]; unread: number };
}

beforeAll(async () => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  for (const n of names) {
    const signature = createHmac("sha256", secret)
      .update(sessions[n])
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${sessions[n]}.${signature}`)}`;
  }
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const at = (place: string, n: Name, key: string) =>
    `('${place}', '${n === "outsider" ? ws.other : ws.own}', 'project', '${ids[n]}', ${role(`project_${key}`)})`;
  const inside = names.filter((n) => n !== "outsider" && n !== "stranger");
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-deadline-${run}@qatlas-one.test', true)`).join(",")},
  ('${signer.id}', 'Konto signer', '${signer.email}', true);
INSERT INTO app.auth_account (account_id, provider_id, user_id, password, updated_at) VALUES
  ('${signer.id}', 'credential', '${signer.id}', '${await hashPassword(signer.password)}', now());
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${names.map((n) => `('${randomUUID()}', now() + interval '1 hour', '${sessions[n]}', now(), '${ids[n]}')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Deadline 1 ${run}'), ('${ws.other}', 'Deadline 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${inside.map((n) => `('${ws.own}', '${ids[n]}', ${role(n === "olga" ? "owner" : "member")})`).join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${projects.a}', '${ws.own}', 'A'), ('${projects.b}', '${ws.own}', 'B'), ('${projects.foreign}', '${ws.other}', 'F');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    at(projects.a, "anna", "manager"),
    at(projects.b, "anna", "manager"),
    at(projects.a, "ben", "editor"),
    at(projects.b, "ben", "editor"),
    at(projects.a, "rita", "viewer"),
    at(projects.a, "olga", "viewer"),
    at(projects.foreign, "outsider", "manager"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ('${ids.ben}', 'eng', '${narrow.hash}', '${narrow.displayPrefix}', ARRAY[]::uuid[], ARRAY['${projects.b}']::uuid[]);`,
  );
  expect(out).not.toContain("ERROR");
});

beforeEach(() => {
  sql(`DELETE FROM app.task WHERE workspace_id IN (${workspaces})`);
  sql(`DELETE FROM app.notification WHERE account_id IN (${accounts})`);
  sql(`DELETE FROM app.account_time_zone WHERE account_id IN (${accounts})`);
  sql(
    `UPDATE app.project SET archived_at = NULL WHERE workspace_id IN (${workspaces})`,
  );
  sql(`DELETE FROM app.watch WHERE account_id IN (${accounts})`);
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN (${workspaces});
DELETE FROM app.auth_user WHERE id IN (${accounts});
SELECT 'left ' || (SELECT count(*) FROM app.notification WHERE account_id IN (${accounts}))
  + (SELECT count(*) FROM app.deadline_told WHERE account_id IN (${accounts}));`,
  );
  expect(out).toBe("left 0");
});

describe("when a deadline is told", () => {
  it("tells an all-day deadline once the morning before and once the morning after", () => {
    watch("rita", addTask("Dach"));
    tell(at(EVE, "07:59"));
    expect(told("ben")).toEqual([]);

    tell(at(EVE, "08:00"));
    tell(at(EVE, "08:01"));
    expect(told("ben")).toEqual(["tomorrow:Dach"]);
    expect(told("rita")).toEqual(["tomorrow:Dach"]);
    expect(told("anna")).toEqual([]);

    // Once also after the notification is gone.
    sql(`DELETE FROM app.notification WHERE account_id IN (${accounts})`);
    tell(at(EVE, "20:00"));
    tell(at(DAY, "09:00"));
    tell(at(NEXT, "07:59"));
    expect(rows("ben")).toBe(0);

    tell(at(NEXT, "08:00"));
    tell(at(NEXT, "08:01"));
    tell(at("2090-05-12", "08:00"));
    expect(told("ben")).toEqual(["overdue:Dach"]);
    expect(rows("ben")).toBe(1);
  });

  it("tells a deadline with a time the day before, an hour before and the morning after", () => {
    addTask("Spät", { time: "15:00" });
    addTask("Früh", { time: "06:00", assignee: "anna" });
    tell(at(EVE, "08:00"));
    expect(told("ben")).toEqual(["tomorrow:Spät"]);
    expect(told("anna")).toEqual(["tomorrow:Früh"]);

    tell(at(DAY, "05:00"));
    // Before eight: the same morning.
    tell(at(DAY, "08:00"));
    expect(told("anna")).toEqual([
      "hour:Früh",
      "overdue:Früh",
      "tomorrow:Früh",
    ]);

    tell(at(DAY, "13:59"));
    expect(told("ben")).toEqual(["tomorrow:Spät"]);
    tell(at(DAY, "14:00"));
    tell(at(DAY, "14:30"));
    expect(told("ben")).toEqual(["hour:Spät", "tomorrow:Spät"]);

    tell(at(NEXT, "08:00"));
    expect(told("ben")).toEqual(["hour:Spät", "overdue:Spät", "tomorrow:Spät"]);
  });

  it("drops what is outdated after a pause and catches up for three days only", () => {
    addTask("Spät", { time: "15:00" });
    tell(at(DAY, "16:00"));
    expect(told("ben")).toEqual([]);

    tell(at("2090-05-12", "11:00"));
    tell(at("2090-05-12", "11:01"));
    expect(told("ben")).toEqual(["overdue:Spät"]);
    expect(rows("ben")).toBe(1);

    addTask("Alt", { date: "2090-05-01" });
    tell(at("2090-05-12", "11:02"));
    expect(told("ben")).toEqual(["overdue:Spät"]);
  });

  it("tells once when two calls run at the same time", async () => {
    addTask("Dach");
    const calls = [psqlConnection("postgres"), psqlConnection("postgres")];
    await Promise.all(
      calls.map((call) => {
        const done = once(call, "exit");
        call.stdout!.resume();
        call.stdin!.end(`SELECT app.tell_deadlines('${at(EVE, "08:00")}');\n`);
        return done;
      }),
    );
    expect(told("ben")).toEqual(["tomorrow:Dach"]);
    expect(rows("ben")).toBe(1);
  });

  it("forgets the old value of a moved deadline and tells the new one", () => {
    const task = addTask("Dach");
    tell(at(EVE, "08:00"));
    sql(
      `UPDATE app.task SET deadline_date = '2090-05-17' WHERE id = '${task}'`,
    );
    sql(`DELETE FROM app.notification WHERE account_id IN (${accounts})`);
    tell(at(NEXT, "08:00"));
    expect(rows("ben")).toBe(0);
    tell(at("2090-05-16", "08:00"));
    expect(told("ben")).toEqual(["tomorrow:Dach"]);
  });

  // The clocks go forward on 26 March 2090 and back on 29 October.
  it("follows the change to and from summer time", () => {
    addTask("März", { date: "2090-03-26" });
    tell("2090-03-25T05:59:00Z");
    expect(told("ben")).toEqual([]);
    tell("2090-03-25T06:00:00Z");
    expect(told("ben")).toEqual([]);
    tell("2090-03-25T07:00:00Z");
    expect(told("ben")).toEqual(["tomorrow:März"]);
    tell("2090-03-27T05:59:00Z");
    expect(told("ben")).toEqual(["tomorrow:März"]);
    tell("2090-03-27T06:00:00Z");
    expect(told("ben")).toEqual(["overdue:März", "tomorrow:März"]);

    addTask("Oktober", { date: "2090-10-29", assignee: "anna" });
    tell("2090-10-28T05:59:00Z");
    expect(told("anna")).toEqual([]);
    tell("2090-10-28T06:00:00Z");
    expect(told("anna")).toEqual(["tomorrow:Oktober"]);
    tell("2090-10-30T06:59:00Z");
    expect(told("anna")).toEqual(["tomorrow:Oktober"]);
    tell("2090-10-30T07:00:00Z");
    expect(told("anna")).toEqual(["overdue:Oktober", "tomorrow:Oktober"]);
  });

  it("takes the morning of each recipient", () => {
    watch("rita", addTask("Dach"));
    zone("ben", "Pacific/Auckland");
    tell(at(EVE, "08:00", "Pacific/Auckland"));
    expect(told("ben")).toEqual(["tomorrow:Dach"]);
    expect(told("rita")).toEqual([]);
    tell(at(EVE, "08:00"));
    expect(told("rita")).toEqual(["tomorrow:Dach"]);
    expect(rows("ben")).toBe(1);
  });
});

describe("who is told", () => {
  it("takes who is responsible at that moment", () => {
    const task = addTask("Dach");
    tell(at(EVE, "08:00"));
    sql(`UPDATE app.task SET assignee_id = '${ids.anna}' WHERE id = '${task}'`);
    tell(at(NEXT, "08:00"));
    expect(told("ben")).toEqual(["tomorrow:Dach"]);
    expect(told("anna")).toEqual(["overdue:Dach"]);
  });

  it("leaves out what is done, discarded, in the trash, archived or muted", () => {
    for (const category of ["done", "discarded"]) {
      const task = addTask(category);
      sql(
        `UPDATE app.task SET status_id = (SELECT id FROM app.task_status
           WHERE workspace_id = '${ws.own}' AND category = '${category}' LIMIT 1) WHERE id = '${task}'`,
      );
    }
    sql(
      `UPDATE app.task SET deleted_at = now() WHERE id = '${addTask("Korb")}'`,
    );
    watch("ben", addTask("Stumm"), "muted");
    addTask("Archiv", { project: projects.b });
    sql(
      `UPDATE app.project SET archived_at = now() WHERE id = '${projects.b}'`,
    );
    tell(at(EVE, "08:00"));
    expect(told("ben")).toEqual([]);

    addTask("Projekt stumm");
    sql(
      `INSERT INTO app.watch (account_id, project_id, state) VALUES ('${ids.ben}', '${projects.a}', 'muted')`,
    );
    tell(at(EVE, "08:00"));
    expect(told("ben")).toEqual([]);
  });

  it("tells nobody who does not see the task", async () => {
    const task = addTask("Geheim");
    for (const n of ["member", "outsider", "stranger"] as const) watch(n, task);
    tell(at(EVE, "08:00"));
    const [own] = (await notifications("ben")).data;
    for (const n of ["member", "outsider", "stranger"] as const) {
      expect(rows(n)).toBe(0);
      expect((await notifications(n)).data).toEqual([]);
      const read = await send("PUT", `/notifications/${own!.id}/read`, n);
      expect(read.status).toBe(404);
    }
  });
});

describe("the notification", () => {
  it("gathers one morning and does not merge with others about the task", async () => {
    const task = addTask("Eins");
    addTask("Zwei", { date: "2090-05-08" });
    sql(
      `INSERT INTO app.notification (account_id, event, events, task_id)
       VALUES ('${ids.ben}', 'status', '{status}', '${task}')`,
    );
    tell(at(EVE, "08:00"));
    addTask("Drei");
    tell(at(EVE, "14:00"));
    expect(rows("ben")).toBe(2);

    const all = (await notifications("ben")).data;
    const digest = all.find((n) => n.deadlines)!;
    expect(digest).toMatchObject({
      count: 3,
      workspaceId: ws.own,
      taskId: null,
      projectId: null,
    });
    expect(digest.events.sort()).toEqual(["deadline_near", "deadline_overdue"]);
    expect(digest.deadlines!.map((d) => `${d.kind}:${d.title}`).sort()).toEqual(
      ["overdue:Zwei", "tomorrow:Drei", "tomorrow:Eins"],
    );
  });

  it("names nobody, unlike an event of a deleted account", async () => {
    const task = addTask("Dach", { assignee: "anna" });
    for (const n of ["rita", "olga"] as const) watch(n, task);
    sql(
      `INSERT INTO app.notification (account_id, event, events, task_id)
       VALUES ('${ids.anna}', 'status', '{status}', '${task}')`,
    );
    for (const [moment, event] of [
      [at(EVE, "08:00"), "deadline_near"],
      [at(NEXT, "08:00"), "deadline_overdue"],
    ] as const) {
      tell(moment);
      for (const n of ["anna", "rita", "olga"] as const) {
        const { data } = await notifications(n);
        const notice = data.find((d) => d.event === event);
        expect(notice, n).toMatchObject({ actor: null });
      }
    }
    const { data } = await notifications("anna");
    expect(data.find((n) => n.event === "status")!.actor).toMatchObject({
      account: null,
    });
  });

  it("shows only the tasks the account and its token still see", async () => {
    addTask("Offen");
    addTask("Verborgen", { project: projects.b });
    tell(at(EVE, "08:00"));
    const narrowed = await notifications({ token: narrow.token });
    expect(narrowed.data).toMatchObject([
      { count: 1, taskTitle: "Verborgen", projectId: projects.b },
    ]);
    expect(JSON.stringify(narrowed.data)).not.toContain("Offen");

    const gone = `FROM app.place_member WHERE user_id = '${ids.ben}' AND place_id =`;
    const role = sql(`SELECT role_id ${gone} '${projects.b}'`);
    sql(`DELETE ${gone} '${projects.b}'`);
    const left = await notifications("ben");
    expect(left.data).toMatchObject([
      { count: 1, taskTitle: "Offen", events: ["deadline_near"] },
    ]);
    expect(JSON.stringify(left.data)).not.toContain("Verborgen");

    sql(`DELETE ${gone} '${projects.a}'`);
    expect(await notifications("ben")).toMatchObject({ data: [], unread: 0 });
    sql(
      `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
       SELECT id, '${ws.own}', 'project', '${ids.ben}', '${role}' FROM app.project
        WHERE id IN (${list([projects.a, projects.b])})`,
    );
  });
});

describe("the time zone of the browser", () => {
  const signIn = async (timeZone: string) => {
    const response = await withProof((proof) =>
      fetch(new URL("/api/auth/sign-in/email", baseUrl), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: origin,
          Cookie: `qatlas-one.time_zone=${timeZone}`,
        },
        body: JSON.stringify({
          ...{ email: signer.email, password: signer.password },
          ...proof,
        }),
      }),
    );
    expect(response.status).toBe(200);
  };
  const stored = () =>
    sql(
      `SELECT time_zone FROM app.account_time_zone WHERE account_id = '${signer.id}'`,
    );

  it("is taken at sign-in until the person has chosen one", async () => {
    await signIn("Mars/Olympus_Mons");
    expect(stored()).toBe("");
    await signIn("America/New_York");
    expect(stored()).toBe("America/New_York");
    await signIn("Asia/Tokyo");
    expect(stored()).toBe("Asia/Tokyo");
    sql(
      `UPDATE app.account_time_zone SET chosen = true WHERE account_id = '${signer.id}'`,
    );
    await signIn("Europe/London");
    expect(stored()).toBe("Asia/Tokyo");
  });
});
