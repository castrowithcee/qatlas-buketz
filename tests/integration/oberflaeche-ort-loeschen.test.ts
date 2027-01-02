import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callWithValues } from "./forms";
import {
  cookies,
  KINDS,
  place,
  post,
  setUp,
  sql,
  tearDown,
  versionOf,
  ws,
  type Kind,
  type Name,
} from "./ort-loeschen-daten";
import { baseUrl } from "./stack";

// Deleting a place on its pages and bringing it back from the page of the trash: what the pages
// offer, and the server actions behind them.

beforeAll(setUp);
afterAll(tearDown);

const TRASH = "/papierkorb";
const OFFER = "im Papierkorb und lässt sich dort zurückholen.";
const AREA = { project: "projekte", teamspace: "wissen", base: "bases" };
const LABEL = { project: "Projekt", teamspace: "Teamspace", base: "Base" };
/** Whoever does not see the place: of the workspace, of none, and of another one. */
const WITHOUT: Name[] = ["plain", "admin", "stranger", "outsider"];

const overview = (kind: Kind) => `/workspaces/${ws.own}/${AREA[kind]}`;
const page = (kind: Kind, id: string, part = "") =>
  `${overview(kind)}/${id}${part}`;
/** The visible text without the comments that React puts between its parts. */
async function open(path: string, who: Name): Promise<[number, string]> {
  const response = await fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who] },
  });
  return [response.status, (await response.text()).replaceAll("<!-- -->", "")];
}
const act = (name: string, who: Name, input: object) =>
  callWithValues(name, TRASH, cookies[who], [input]);
const isTrashed = (id: string) =>
  sql(`SELECT count(*) FROM app.trashed_place WHERE place_id = '${id}'`) ===
  "1";
/** As the manager confirms it after the question. */
async function deletion(kind: Kind, id: string) {
  const question = await act("previewPlaceDeletionAction", "manager", {
    kind,
    id,
  });
  const seen = question.match(/"seen":("(?:[^"\\]|\\.)*")/)![1]!;
  return {
    kind,
    id,
    seen: JSON.parse(seen) as string,
    version: versionOf(kind, id),
    leaves: true,
  };
}

describe.each(KINDS)("a %s", (kind) => {
  it("offers its deletion only to who manages it", async () => {
    const id = await place(kind, "Angebot", "member");
    const settings = page(kind, id, "/einstellungen");
    for (const [who, offers] of [
      ["manager", true],
      ["owner", true],
      ["member", false],
    ] as const) {
      const [status, html] = await open(settings, who);
      expect(status).toBe(200);
      expect(html.includes(OFFER), who).toBe(offers);
    }
    for (const who of WITHOUT) {
      expect((await open(settings, who))[0], who).toBe(404);
    }
  });

  it("is deleted only by who manages it, as it was shown", async () => {
    const name = `Bleibt ${randomUUID()}`;
    const id = await place(kind, name, "member");
    const input = await deletion(kind, id);
    for (const who of ["member", ...WITHOUT] as const) {
      for (const answer of [
        await act("previewPlaceDeletionAction", who, { kind, id }),
        await act("deletePlaceAction", who, input),
        await act("deletePlaceAction", who, { ...input, seen: "" }),
      ]) {
        expect(answer, who).toContain('"status":"refused"');
        expect(answer, who).not.toContain(name);
      }
    }
    for (const changed of [
      { seen: "" },
      { version: input.version + 1 },
      { kind: KINDS.find((other) => other !== kind)! },
      { kind: "personal" },
      { id: "keine-id" },
    ]) {
      expect(
        await act("deletePlaceAction", "manager", { ...input, ...changed }),
        JSON.stringify(changed),
      ).toContain('"status":"refused"');
    }
    expect(isTrashed(id)).toBe(false);
  });

  it("goes into the trash and comes back with one click", async () => {
    const name = `Geht ${randomUUID()}`;
    const id = await place(kind, name, "member");
    const input = await deletion(kind, id);
    const { version } = input;
    const answer = await act("deletePlaceAction", "manager", input);
    expect(answer).toContain('"status":"deleted"');
    expect(answer).toContain(`"href":"${overview(kind)}"`);
    expect(isTrashed(id)).toBe(true);
    expect((await open(page(kind, id), "manager"))[0]).toBe(404);
    const [, others] = await open(overview(kind), "manager");
    expect(others).not.toContain(name);

    const [, trash] = await open(`${TRASH}?art=orte`, "manager");
    for (const text of [
      name,
      LABEL[kind],
      "Noch 30 Tage",
      "Gelöscht von Konto manager, Heute",
    ]) {
      expect(trash).toContain(text);
    }
    const restoration = { kind, id, version, workspaceId: ws.own };
    for (const who of ["member", ...WITHOUT] as const) {
      expect((await open(TRASH, who))[1], who).not.toContain(name);
      expect(await act("restoreAction", who, restoration), who).toContain(
        '"status":"refused"',
      );
      expect(await act("restorePlaceAction", who, restoration)).toContain(
        '"ok":false',
      );
    }
    for (const changed of [
      { version: version + 1 },
      // It has no other place to go to.
      { targetId: await place("teamspace", "Ziel") },
    ]) {
      expect(
        await act("restoreAction", "manager", { ...restoration, ...changed }),
      ).toContain('"status":"refused"');
    }
    expect(isTrashed(id)).toBe(true);

    expect(await act("restoreAction", "manager", restoration)).toContain(
      '"status":"restored"',
    );
    expect(isTrashed(id)).toBe(false);
    const [status, html] = await open(page(kind, id), "member");
    expect(status).toBe(200);
    expect(html).toContain(name);

    // Restored by accident, for example with a swipe.
    for (const who of ["member", ...WITHOUT] as const) {
      expect(await act("takeBackRestoreAction", who, restoration)).toContain(
        '"ok":false',
      );
    }
    expect(isTrashed(id)).toBe(false);
    expect(
      await act("takeBackRestoreAction", "manager", restoration),
    ).toContain('"ok":true');
    expect(isTrashed(id)).toBe(true);
  });

  it("comes back from the message about its deletion, once", async () => {
    const id = await place(kind, "Rückgängig");
    const input = await deletion(kind, id);
    await act("deletePlaceAction", "manager", input);
    expect(await act("restorePlaceAction", "manager", input)).toContain(
      '"ok":true',
    );
    expect(isTrashed(id)).toBe(false);
    expect(await act("restorePlaceAction", "manager", input)).toContain(
      '"ok":false',
    );
  });
});

it("says how much goes and what stays in another project", async () => {
  const id = await place("project", "Voll");
  const other = await place("project", "Zweites");
  await post(`/projects/${id}/tasks`, { title: "Nur hier" });
  const shared = await post(`/projects/${id}/tasks`, { title: "Auch dort" });
  sql(
    `INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${shared.id}', '${other}', '${ws.own}')`,
  );
  const answer = await act("previewPlaceDeletionAction", "manager", {
    kind: "project",
    id,
  });
  expect(answer).toContain('"tasks":2,"tasksElsewhere":1');

  const input = await deletion("project", id);
  await post(`/projects/${id}/tasks`, { title: "Inzwischen" });
  const late = await act("deletePlaceAction", "manager", input);
  expect(late).toContain('"status":"refused"');
  expect(late).toContain('"tasks":3,"tasksElsewhere":1');
  expect(isTrashed(id)).toBe(false);
  const current = await deletion("project", id);
  sql(
    `UPDATE app.project SET name = 'Umbenannt', version = version + 1 WHERE id = '${id}'`,
  );
  const renamed = await act("deletePlaceAction", "manager", current);
  expect(renamed).toContain('"status":"refused"');
  expect(renamed).toContain("Umbenannt");
  expect(isTrashed(id)).toBe(false);
});
