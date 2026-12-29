import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  compareInstructionsVersions,
  getInstructions,
  getInstructionsVersion,
  listInstructionsVersions,
  restoreInstructionsVersion,
  saveInstructions,
  type InstructionsTarget,
} from "@/lib/instructions";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  acting,
  admin,
  call,
  enter,
  get,
  ids,
  newPlace,
  ok,
  post,
  role,
  secure,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
  type Who,
} from "./ort-loeschen-daten";
import { changedBy, readLog } from "./protokoll-einstellungen-daten";
import { baseUrl } from "./stack";

// What agents are told: who writes and reads it, its versions, and what an agent gets. The operations run through
// psql-db.ts, what an agent gets comes from the API.
vi.mock("@/lib/db", async () => import("./psql-db"));

type Source = {
  source: string;
  id: string;
  name: string;
  workspace: { id: string; name: string } | null;
  version: number;
};
type Answer = {
  precedence: string;
  instructions: (Source & { text: string })[];
};

const person = (n: Name): Actor => ({ accountId: ids[n] });
const agentOf = (n: Name) =>
  sql(
    `SELECT agent_id FROM app.api_token WHERE user_id = '${ids[n]}' ORDER BY created_at LIMIT 1`,
  );
const tokenOf = (n: Name): Actor => ({
  accountId: ids[n],
  tokenId: sql(
    `SELECT id FROM app.api_token WHERE user_id = '${ids[n]}' ORDER BY created_at LIMIT 1`,
  ),
});
const versionOf = (id: string) =>
  Number(
    sql(
      `SELECT COALESCE((SELECT version FROM app.instructions WHERE id = '${id}'), 0)`,
    ),
  );
/** Writes over whatever is there. */
async function write(actor: Actor, target: InstructionsTarget, text: string) {
  const result = await saveInstructions(actor, target, {
    text,
    version: versionOf(target.id),
  });
  if (result.status !== "saved") throw new Error(result.status);
  return result.instructions;
}
const ME = "/me/instructions";
const told = async (who: Who, query = "") =>
  (await get<Answer>(`${ME}${query}`, who)).instructions;
const idsOf = (sources: Source[]) => sources.map(({ id }) => id);

const workspace: InstructionsTarget = { kind: "workspace", id: ws.own };
const project = {} as Record<"open" | "second" | "hidden" | "other", string>;
const at = (id: string): InstructionsTarget => ({ kind: "project", id });
const own = {} as Record<"manager" | "member", InstructionsTarget>;

beforeAll(async () => {
  await setUp();
  secure("owner", "outsider");
  project.open = (await newPlace("project", "Anfang")).id;
  project.second = (await newPlace("project", "Bestand")).id;
  project.hidden = (await newPlace("project", "Chefsache")).id;
  enter("project", project.open, "member");
  enter("project", project.second, "member");
  enter("project", project.open, "leaver", "viewer");
  // The manager works in another workspace as well.
  project.other = randomUUID();
  admin(`INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.other}', '${ids.manager}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project.other}', '${ws.other}', 'Drüben');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${project.other}', '${ws.other}', 'project', '${ids.manager}', ${role("project_manager")});`);
  own.manager = { kind: "agent", id: agentOf("manager") };
  own.member = { kind: "agent", id: agentOf("member") };
});
afterAll(tearDown);

describe("the text", () => {
  it("has versions at every place, which can be compared and brought back", async () => {
    for (const [actor, target] of [
      [person("owner"), workspace],
      [person("manager"), at(project.open)],
      [person("manager"), own.manager],
    ] as const) {
      const save = (text: string, version: number) =>
        saveInstructions(actor, target, { text, version });
      expect(await getInstructions(actor, target), target.kind).toEqual({
        status: "ok",
        instructions: { text: "", version: 0 },
        changeDenied: null,
        seesVersions: true,
      });
      expect(await save("eins\r\nzwei\n", 0)).toEqual({
        status: "saved",
        instructions: { text: "eins\nzwei", version: 1 },
      });
      // Based on nothing, while there is something by now.
      expect(await save("überholt", 0)).toEqual({
        status: "version_conflict",
        currentVersion: 1,
      });
      expect(await save("eins\nzwei", 1)).toMatchObject({
        instructions: { version: 1 },
      });
      expect(await save("eins\ndrei", 1)).toMatchObject({
        instructions: { version: 2 },
      });

      const author = {
        id: actor.accountId,
        name: expect.stringContaining("Konto"),
      };
      const listed = await listInstructionsVersions(actor, target, {
        limit: 1,
        after: null,
      });
      expect(listed).toEqual({
        status: "ok",
        items: [{ number: 2, author, createdAt: expect.any(String) }],
        next: 2,
      });
      expect(
        await listInstructionsVersions(actor, target, { limit: 1, after: 2 }),
      ).toMatchObject({ items: [{ number: 1 }], next: null });
      expect(await getInstructionsVersion(actor, target, 1)).toMatchObject({
        status: "ok",
        version: { number: 1, text: "eins\nzwei" },
      });
      expect(await compareInstructionsVersions(actor, target, 1, 2)).toEqual({
        ...{ status: "ok", from: 1, to: 2 },
        unified: expect.stringContaining("-zwei\n+drei"),
        blocks: [expect.objectContaining({ oldStart: 1, newStart: 1 })],
      });

      expect(await restoreInstructionsVersion(actor, target, 1, 1)).toEqual({
        status: "version_conflict",
        currentVersion: 2,
      });
      expect(await restoreInstructionsVersion(actor, target, 1, 2)).toEqual({
        status: "saved",
        instructions: { text: "eins\nzwei", version: 3 },
      });
      for (const result of [
        await getInstructionsVersion(actor, target, 9),
        await compareInstructionsVersions(actor, target, 1, 9),
        await restoreInstructionsVersion(actor, target, 9, 3),
      ]) {
        expect(result).toEqual({ status: "not_found" });
      }
    }
  });

  it("is written once by several at the same time", async () => {
    const target = at(project.second);
    const saved = await Promise.all(
      ["a", "b", "c"].map((text) =>
        saveInstructions(person("manager"), target, { text, version: 0 }),
      ),
    );
    expect(saved.map(({ status }) => status).sort()).toEqual([
      "saved",
      "version_conflict",
      "version_conflict",
    ]);
  });

  it("is refused with control characters and beyond its length", async () => {
    const save = (text: string) =>
      saveInstructions(person("manager"), own.manager, {
        text,
        version: versionOf(own.manager.id),
      });
    expect(await save("a\u001bb")).toEqual({ status: "invalid_characters" });
    expect(await save("x".repeat(8001))).toEqual({ status: "too_long" });
    // Nor past the app.
    for (const text of ["'a' || chr(27)", "repeat('x', 8001)"]) {
      expect(
        acting(
          "manager",
          `UPDATE app.instructions SET text = ${text} WHERE id = '${own.manager.id}';`,
        ),
      ).toContain("violates check constraint");
    }
  });
});

describe("the rights", () => {
  const cases: [string, Actor, () => InstructionsTarget, string, boolean][] = [
    ["a member", person("manager"), () => workspace, "forbidden", true],
    [
      "an admin without",
      person("admin"),
      () => workspace,
      "totp_required",
      true,
    ],
    [
      "the other owner",
      person("outsider"),
      () => workspace,
      "not_found",
      false,
    ],
    ["an editor", person("member"), () => at(project.open), "forbidden", true],
    ["a viewer", person("leaver"), () => at(project.open), "forbidden", true],
    [
      "nobody of it",
      person("plain"),
      () => at(project.open),
      "not_found",
      false,
    ],
    ["another person", person("member"), () => own.manager, "not_found", false],
    ["the owner", person("owner"), () => own.manager, "not_found", false],
  ];
  it.each(cases)("of %s", async (_name, actor, target, refused, reads) => {
    const version = versionOf(target().id);
    expect(
      await saveInstructions(actor, target(), { text: "Fremd", version }),
    ).toEqual({ status: refused });
    expect(
      await restoreInstructionsVersion(actor, target(), 1, version),
    ).not.toHaveProperty("status", "saved");
    expect(versionOf(target().id)).toBe(version);
    expect((await getInstructions(actor, target())).status).toBe(
      reads ? "ok" : "not_found",
    );
  });

  it("of a token are to read, never to write", async () => {
    for (const [n, target] of [
      ["owner", workspace],
      ["manager", at(project.open)],
      ["manager", own.manager],
    ] as const) {
      const actor = tokenOf(n);
      const version = versionOf(target.id);
      expect(
        await saveInstructions(actor, target, { text: "Vom Agent", version }),
        `${n} ${target.kind}`,
      ).toEqual({ status: "forbidden" });
      expect(await getInstructions(actor, target)).toMatchObject({
        status: "ok",
        changeDenied: "forbidden",
      });
    }
  });

  it("show the versions of a project with its history, the others only to whoever writes them", async () => {
    const seen = async (actor: Actor, target: InstructionsTarget) =>
      (await listInstructionsVersions(actor, target, { limit: 5, after: null }))
        .status;
    expect(await seen(person("member"), at(project.open))).toBe("ok");
    expect(await seen(person("leaver"), at(project.open))).toBe("forbidden");
    expect(await seen(person("plain"), at(project.open))).toBe("not_found");
    expect(await seen(person("manager"), workspace)).toBe("forbidden");
    expect(await seen(person("outsider"), workspace)).toBe("not_found");
    expect(await seen(person("owner"), own.manager)).toBe("not_found");
    expect(await seen(tokenOf("manager"), own.manager)).toBe("forbidden");
  });

  it("hold in the database without the app as well", () => {
    const rows = (who: Who, statement: string) =>
      acting(
        who,
        `WITH u AS (${statement} RETURNING 1) SELECT 'rows ' || count(*) FROM u;`,
      );
    const change = (id: string) =>
      `UPDATE app.instructions SET text = 'x' WHERE id = '${id}'`;
    for (const [who, id] of [
      ["manager", ws.own],
      ["admin", ws.own],
      ["ownerAgent", ws.own],
      ["member", project.open],
      ["managerAgent", project.open],
      ["managerAgent", own.manager.id],
      ["member", own.manager.id],
      ["owner", own.manager.id],
    ] as const) {
      expect(rows(who, change(id)), `${who} ${id}`).toContain("rows 0");
    }
    for (const [who, columns, values] of [
      ["member", "workspace_id", `'${ws.own}'`],
      [
        "managerAgent",
        "workspace_id, project_id",
        `'${ws.own}', '${project.hidden}'`,
      ],
      [
        "member",
        "workspace_id, project_id",
        `'${ws.own}', '${project.hidden}'`,
      ],
      ["owner", "agent_id", `'${own.member.id}'`],
      ["memberAgent", "agent_id", `'${own.member.id}'`],
    ] as const) {
      expect(
        acting(
          who,
          `INSERT INTO app.instructions (${columns}) VALUES (${values});`,
        ),
        who,
      ).toContain("row-level security");
    }
    const count = (who: Who, table: string, column: string, id: string) =>
      acting(
        who,
        `SELECT count(*) > 0 FROM app.${table} WHERE ${column} = '${id}';`,
      );
    const sees = (who: Who, id: string) =>
      [
        count(who, "instructions", "id", id),
        count(who, "instructions_version", "instructions_id", id),
      ].join();
    expect(sees("manager", own.manager.id)).toBe("t,t");
    expect(sees("managerAgent", own.manager.id)).toBe("t,f");
    expect(sees("owner", own.manager.id)).toBe("f,f");
    expect(sees("leaver", project.open)).toBe("t,f");
    expect(sees("plain", project.open)).toBe("f,f");
    expect(sees("plain", ws.own)).toBe("t,f");
    expect(sees("owner", ws.own)).toBe("t,t");
    expect(sees("ownerAgent", ws.own)).toBe("t,f");
    expect(sees("stranger", ws.own)).toBe("f,f");
    for (const statement of [
      "UPDATE app.instructions_version SET text = 'x'",
      "DELETE FROM app.instructions_version",
      "DELETE FROM app.instructions",
      "UPDATE app.instructions SET version = 9",
    ]) {
      expect(acting("owner", `${statement};`), statement).toContain(
        "permission denied",
      );
    }
  });
});

describe("what an agent gets", () => {
  beforeAll(async () => {
    await write(person("owner"), workspace, "Schreib Deutsch.");
    await write(person("manager"), at(project.open), "Kurz fassen.");
    await write(person("manager"), at(project.second), "Lang fassen.");
    await write(person("manager"), at(project.hidden), "Niemandem sagen.");
    await write(
      person("outsider"),
      { kind: "workspace", id: ws.other },
      "Write English.",
    );
    await write(person("manager"), own.manager, "Sei freundlich.");
    await write(person("member"), own.member, "Sei genau.");
  });

  it("is ordered from the general to the specific, with its source and version", async () => {
    const answer = await get<Answer>(
      `${ME}?project=${project.open}`,
      "memberAgent",
    );
    expect(answer.precedence).toContain(
      "those of the agent before those of a project, those of a project before those of its workspace",
    );
    const inWorkspace = { id: ws.own, name: expect.any(String) };
    expect(answer.instructions).toEqual([
      {
        ...{ source: "workspace", id: ws.own, name: inWorkspace.name },
        ...{ workspace: inWorkspace, text: "Schreib Deutsch." },
        version: versionOf(ws.own),
      },
      {
        ...{ source: "project", id: project.open, name: "Anfang" },
        ...{ workspace: inWorkspace, text: "Kurz fassen." },
        version: versionOf(project.open),
      },
      {
        ...{ source: "agent", id: own.member.id, name: "Agent member" },
        ...{ workspace: null, text: "Sei genau." },
        version: versionOf(own.member.id),
      },
    ]);
  });

  it("has every workspace it reaches, or those of the work that is named", async () => {
    const both = await told("managerAgent");
    expect(new Set(idsOf(both).slice(0, 2))).toEqual(
      new Set([ws.own, ws.other]),
    );
    expect(idsOf(both).slice(2)).toEqual([own.manager.id]);
    for (const { id, workspace: its } of both.slice(0, 2)) {
      expect(its!.id).toBe(id);
    }
    expect(idsOf(await told("managerAgent", `?workspace=${ws.own}`))).toEqual([
      ws.own,
      own.manager.id,
    ]);
    expect(
      idsOf(await told("managerAgent", `?project=${project.open}`)),
    ).toEqual([ws.own, project.open, own.manager.id]);
    // Without a text of its own it still brings its workspace along.
    expect(
      idsOf(await told("managerAgent", `?project=${project.other}`)),
    ).toEqual([ws.other, own.manager.id]);
    const named = await told(
      "managerAgent",
      `?project=${project.second},${project.open}&workspace=${ws.other}`,
    );
    expect(named.map(({ source }) => source)).toEqual([
      ...["workspace", "workspace", "project", "project", "agent"],
    ]);
    expect(named.map((it) => it.workspace?.id ?? null).slice(2)).toEqual([
      ...[ws.own, ws.own, null],
    ]);
  });

  it("keeps a token to its places", async () => {
    const { token, hash, displayPrefix } = createApiTokenValue();
    admin(`INSERT INTO app.api_token (user_id, agent_id, name, token_hash, prefix, workspace_ids, project_ids)
  VALUES ('${ids.manager}', '${own.manager.id}', 'Eng', '${hash}', '${displayPrefix}', '{}', '{${project.open}}');`);
    const narrow = async (query = "") => {
      const answer = await ok<Answer>(
        await fetch(new URL(`/api/v1${ME}${query}`, baseUrl), {
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
      return idsOf(answer.instructions);
    };
    expect(await narrow()).toEqual([ws.own, own.manager.id]);
    expect(
      await narrow(
        `?project=${project.open},${project.second},${project.other}&workspace=${ws.other}`,
      ),
    ).toEqual([ws.own, project.open, own.manager.id]);
  });

  it("does not tell of a project it may not see", async () => {
    const read = async (id: string) =>
      (
        await call("GET", `${ME}?project=${project.open},${id}`, "memberAgent")
      ).text();
    const answer = await read(project.hidden);
    expect(answer).toBe(await read(randomUUID()));
    expect(answer).not.toContain(project.hidden);
    expect(answer).not.toContain("Chefsache");
    expect(
      await (
        await call("GET", `${ME}?project=${project.hidden}`, "memberAgent")
      ).text(),
    ).toBe(
      await (
        await call("GET", `${ME}?project=${randomUUID()}`, "memberAgent")
      ).text(),
    );
  });

  it("has nothing of other agents, also not of those of the same account", async () => {
    const other = randomUUID();
    admin(`INSERT INTO app.agent (id, user_id, name) VALUES ('${other}', '${ids.manager}', 'Zweiter');
INSERT INTO app.instructions (agent_id) VALUES ('${other}');
UPDATE app.instructions SET text = 'Geheim' WHERE id = '${other}';`);
    expect(idsOf(await told("managerAgent"))).not.toContain(other);
    expect(
      await getInstructions(tokenOf("manager"), { kind: "agent", id: other }),
    ).toEqual({ status: "not_found" });
    expect(
      await getInstructions(person("manager"), { kind: "agent", id: other }),
    ).toMatchObject({ instructions: { text: "Geheim" } });
    // In person there is no acting agent.
    expect((await told("manager")).map(({ source }) => source)).not.toContain(
      "agent",
    );
  });

  it("is not sent again while nothing changed", async () => {
    const ask = (held?: string, who: Who = "memberAgent") =>
      call(
        "GET",
        `${ME}?project=${project.open}`,
        who,
        undefined,
        held ? { "If-None-Match": held } : {},
      );
    const first = await ask();
    const etag = first.headers.get("etag")!;
    expect(etag).toMatch(/^"[\w-]+"$/);
    for (const held of [etag, `W/${etag}`, `"x", ${etag}`]) {
      const same = await ask(held);
      expect(same.status, held).toBe(304);
      expect(await same.text()).toBe("");
      expect(same.headers.get("etag")).toBe(etag);
    }
    expect((await ask(etag, "managerAgent")).status).toBe(200);
    await write(person("manager"), at(project.open), "Sehr kurz fassen.");
    const changed = await ask(etag);
    expect(changed.status).toBe(200);
    expect(await changed.text()).toContain("Sehr kurz fassen.");
  });

  it("is named with its version by the next task, for each of its projects", async () => {
    const task = await post(
      `/projects/${project.open}/tasks`,
      { title: "In dreien" },
      "managerAgent",
    );
    let { version } = task;
    for (const id of [project.second, project.hidden]) {
      ({ version } = await ok(
        await call("PUT", `/tasks/${task.id}/projects/${id}`, "managerAgent", {
          version,
        }),
      ));
    }
    type Next = { task: { id: string }; instructions: Source[] };
    const next = await get<Next>(
      `/next-task?project=${project.open}`,
      "memberAgent",
    );
    expect(next.task.id).toBe(task.id);
    expect(
      next.instructions.map(({ source, id, version }) => [source, id, version]),
    ).toEqual(
      (
        [
          ["workspace", ws.own],
          ["project", project.open],
          ["project", project.second],
          ["agent", own.member.id],
        ] as const
      ).map(([source, id]) => [source, id, versionOf(id)]),
    );
    expect(JSON.stringify(next.instructions)).not.toContain("text");
    const claimed = await ok<Next>(
      await call("POST", "/next-task", "managerAgent", {
        project: [project.open],
      }),
    );
    expect(idsOf(claimed.instructions)).toEqual([
      ...[ws.own, project.open, project.second, project.hidden],
      own.manager.id,
    ]);
  });

  it("is named by a project until the text is taken back", async () => {
    const named = async () =>
      (
        await get<{ instructionsVersion: number | null }>(
          `/projects/${project.second}`,
          "memberAgent",
        )
      ).instructionsVersion;
    expect(await named()).toBe(versionOf(project.second));
    await write(person("manager"), at(project.second), "");
    expect(await named()).toBeNull();
    expect(
      idsOf(await told("memberAgent", `?project=${project.second}`)),
    ).not.toContain(project.second);
  });
});

describe("the traces", () => {
  it("in the audit log say that it changed, never what, and nothing of an agent", async () => {
    const TEXT = "Streng vertraulich";
    const logged = await changedBy(async () => {
      await write(person("owner"), workspace, "");
      await write(person("owner"), workspace, TEXT);
      await write(person("owner"), workspace, `${TEXT}!`);
      await write(person("manager"), at(project.open), "");
      await write(person("manager"), own.manager, TEXT);
    });
    const change = (kind: string, id: string, instructions: string) => ({
      ...{ action: "settings", kind, id, before: {}, after: { instructions } },
    });
    expect(logged).toMatchObject([
      change("workspace", ws.own, "removed"),
      change("workspace", ws.own, "set"),
      change("workspace", ws.own, "changed"),
      change("project", project.open, "removed"),
    ]);
    const read = await readLog("owner");
    expect(read).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ after: { instructions: "changed" } }),
      ]),
    );
    expect(JSON.stringify(read)).not.toContain(TEXT);
    expect(JSON.stringify(read)).not.toContain(own.manager.id);
  });

  it("reach the clients of a workspace, but not those of an agent", async () => {
    const changes = () =>
      sql(
        `SELECT COALESCE(string_agg(object_id::text, ',' ORDER BY seq), '') FROM app.change WHERE object_type = 'instructions' AND workspace_id = '${ws.own}'`,
      ).split(",");
    const before = changes().length;
    await write(person("owner"), workspace, "Neu");
    await write(person("manager"), at(project.open), "Neu");
    await write(person("manager"), own.manager, "Neu");
    expect(changes().slice(before)).toEqual([ws.own, project.open]);
  });

  it("of an agent end with it", async () => {
    const id = randomUUID();
    admin(
      `INSERT INTO app.agent (id, user_id, name) VALUES ('${id}', '${ids.member}', 'Kurzlebig');`,
    );
    const target: InstructionsTarget = { kind: "agent", id };
    await write(person("member"), target, "Bald weg");
    const left = () =>
      sql(
        `SELECT (SELECT count(*) FROM app.instructions WHERE id = '${id}') + (SELECT count(*) FROM app.instructions_version WHERE instructions_id = '${id}')`,
      );
    expect(left()).toBe("2");
    expect(
      acting(
        "member",
        `UPDATE app.agent SET deleted_at = now() WHERE id = '${id}';`,
      ),
    ).not.toContain("ERROR");
    expect(left()).toBe("0");
    expect(await getInstructions(person("member"), target)).toEqual({
      status: "not_found",
    });
  });
});
