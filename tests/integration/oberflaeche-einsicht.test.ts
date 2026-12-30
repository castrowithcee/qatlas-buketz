import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { inspectionPath } from "@/lib/auth/routes";
import {
  changeInspectionSettings,
  endInspection,
  startInspection,
} from "@/lib/inspection";
import { openPersonal } from "@/lib/personal";
import {
  actor,
  admin,
  ids,
  pageRows,
  role,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, compose } from "./stack";

// The pages around looking into a personal area, as the server sends them. The operations that begin
// and end one run against the runtime role through psql-db.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

const cookies = {} as Record<Name, string>;
const TITLE = "Zitherprobe";
const REASON = "Vertretung für die Probe";
const page = randomUUID();
const settings = `/workspaces/${ws.own}/persoenliche-bereiche`;
const mine = `/workspaces/${ws.own}/persoenlich/zugriffe`;
let secret = "";
let area = "";
let inspection = "";

const get = (path: string, who: Name) =>
  fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
async function html(path: string, who: Name): Promise<string> {
  const response = await get(path, who);
  expect(response.status, `${who} ${path}`).toBe(200);
  return response.text();
}
const inspected = (kind?: "page") =>
  inspectionPath(ws.own, inspection, kind && { kind, id: page });
const opened = () =>
  sql(
    `SELECT string_agg(object_kind, ',' ORDER BY seq) FROM app.inspection_event WHERE inspection_id = '${inspection}' AND kind = 'object_opened'`,
  );
const isOpen = async (who: Name) => {
  const path = `/api/inspections/${inspection}?workspace=${ws.own}`;
  return (await (await get(path, who)).json()) as { open: boolean };
};

/** Turning on the second factor ends all sessions of an account, so it signs in again after that. */
function signIn(...who: Name[]) {
  const sessions = who.map((n) => {
    const token = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(token)
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids[n]}')`;
  });
  admin(
    `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};`,
  );
}
function turnOnSecondFactor(...who: Name[]) {
  const accounts = who.map((n) => `'${ids[n]}'`).join(",");
  admin(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) SELECT 's', 'b', id, true FROM app.auth_user WHERE id IN (${accounts});
UPDATE app.auth_user SET two_factor_enabled = true WHERE id IN (${accounts});`);
  signIn(...who);
}

beforeAll(async () => {
  setUp();
  secret = compose(["exec", "-T", "app", "printenv", "BETTER_AUTH_SECRET"]);
  secret = secret.trim();
  signIn(...(Object.keys(ids) as Name[]));
  const own = await openPersonal(actor("member"), ws.own);
  if (own.status !== "open") throw new Error(own.status);
  area = own.personal.id;
  admin(pageRows(ws.own, [{ id: page, place: area, title: TITLE }]));
});
afterAll(tearDown);

describe("the pages around an inspection", () => {
  it("ask an owner for the second factor first", async () => {
    for (const path of [settings, `${settings}/protokoll`]) {
      const response = await get(path, "owner");
      expect(response.status, path).toBe(307);
      expect(response.headers.get("location")).toContain("/konto/zwei-faktor");
    }
    turnOnSecondFactor("owner", "admin");
    expect(await html(settings, "owner")).toContain("Zugriff bei Ausfall");
  });

  it("show what is opened to whoever opened it, noted once each", async () => {
    const started = await startInspection(actor("owner"), ws.own, {
      memberId: ids.member,
      reason: REASON,
      until: null,
    });
    if (started.status !== "open") throw new Error(started.status);
    inspection = started.id;
    const overview = await html(inspected(), "owner");
    expect(overview).toContain(TITLE);
    expect(overview).toContain("Nur zum Lesen, bis auf Widerruf");
    expect(opened()).toBe("area");
    expect(await html(inspected("page"), "owner")).toContain(TITLE);
    expect(opened()).toBe("area,page");
    expect(await isOpen("owner")).toEqual({ open: true });
    for (const path of [settings, `/workspaces/${ws.own}/mitglieder`]) {
      expect(await html(path, "owner"), path).toContain(
        "Zugriff auf den persönlichen Bereich von Konto member",
      );
    }
    expect(opened()).toBe("area,page");
  });

  it("are not found for everybody else, also for the member itself", async () => {
    for (const who of [
      "member",
      "friend",
      "colleague",
      "admin",
      "outsider",
      "instance",
    ] as const) {
      for (const path of [
        inspected(),
        inspected("page"),
        settings,
        `${settings}/protokoll`,
      ]) {
        const response = await get(path, who);
        expect(response.status, `${who} ${path}`).toBe(404);
        const text = await response.text();
        expect(text, `${who} ${path}`).not.toContain(TITLE);
        expect(text, `${who} ${path}`).not.toContain(REASON);
      }
      expect(await isOpen(who), who).toEqual({ open: false });
    }
    expect(opened()).toBe("area,page");
  });

  it("tell the member and whoever has the right, each in their log", async () => {
    const log = await html(`${settings}/protokoll`, "owner");
    expect(log).toContain(
      `hat den persönlichen Bereich von Konto member geöffnet, bis auf Widerruf. Begründung: ${REASON}`,
    );
    // The owner no longer sees the title without the inspection.
    expect(log).not.toContain(TITLE);
    const own = await html(mine, "member");
    expect(own).toContain("hat deinen persönlichen Bereich geöffnet");
    expect(own).toContain(TITLE);
    expect(await html(mine, "colleague")).toContain("Noch keine Einträge.");
    expect((await get(mine, "outsider")).status).toBe(404);
  });

  it("are neutral once it is over, and for a made-up one", async () => {
    await endInspection(actor("owner"), inspection);
    expect(await isOpen("owner")).toEqual({ open: false });
    const before = opened();
    for (const path of [
      inspected(),
      inspected("page"),
      inspectionPath(ws.own, randomUUID()),
      inspectionPath(ws.own, "x"),
    ]) {
      const text = await html(path, "owner");
      expect(text, path).toContain("Dieser Bereich ist nicht offen");
      expect(text, path).not.toContain(TITLE);
      expect(text, path).not.toContain("Konto member");
    }
    expect(opened()).toBe(before);
  });

  it("say what counts, in the area and in the log of the member", async () => {
    await changeInspectionSettings(actor("owner"), ws.own, {
      second_person: "on",
      notice: "Siehe unsere Vereinbarung",
    });
    await changeInspectionSettings(actor("owner"), ws.own, {
      notify: "after_end",
    });
    const rules = await html(mine, "member");
    expect(rules).toContain("Zustimmung einer zweiten Person");
    expect(rules).toContain("Siehe unsere Vereinbarung");
    expect(rules).toMatch(
      /Ab \d\d\.\d\d\.\d{4} erfährst du davon erst, wenn der Zugriff endet/,
    );
    const shown = await html(settings, "owner");
    expect(shown).toMatch(/Vorgemerkt: Ab \d\d\.\d\d\.\d{4} gilt/);
    expect(shown).toContain("Zurücknehmen");
  });

  it("tell an owner who runs the instance why it opens nothing", async () => {
    admin(
      `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${ids.instance}', ${role("owner")});`,
    );
    expect(await html(settings, "instance")).toContain("ein zweiter Owner");
    expect((await get(`${settings}/protokoll`, "instance")).status).toBe(404);
    expect((await get(inspected(), "instance")).status).toBe(404);
  });
});
