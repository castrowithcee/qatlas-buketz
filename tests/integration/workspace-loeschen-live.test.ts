import { randomInt, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  openBoardClient,
  openClient,
  openGuestClient,
  openTaskClient,
} from "@/collab/test-client";
import { guestJoinPath } from "@/lib/auth/routes";
import type { BoardElement } from "@/lib/boards/format";
import { COLLAB_CLOSE } from "@/lib/pages/collab-protocol";
import { createGuestLink } from "@/lib/shares";
import {
  actor,
  call,
  ids,
  newPage,
  ok,
  sql,
  team,
  tokens,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, waitFor } from "./stack";
import {
  bringBack,
  cookies,
  near,
  remove,
  setUpDeletion,
  tearDownDeletion,
} from "./workspace-loeschen-daten";

// What is open while the workspace is deleted: pages, descriptions and boards over the service collab, for
// members and a guest, and the stream of changes. All of it ends at once and does not come back by itself,
// and what was confirmed before is there again once the workspace is back.
vi.mock("@/lib/db", () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => ({
  getSessionFor: async (headers: Headers) => ({
    user: { id: headers.get("x-account") },
  }),
}));
vi.mock("@/lib/auth/confirm-code", () => ({
  confirmTotpCode: async () => ({ status: "confirmed" }),
}));

const origin = new URL(baseUrl).origin;
const headersOf = (Cookie: string) => ({
  Origin: origin,
  Cookie,
  "X-Forwarded-For": `10.${randomInt(200, 250)}.${randomInt(256)}.${randomInt(256)}`,
});
const clients: { destroy: () => void }[] = [];
function keep<T extends { destroy: () => void }>(client: T): T {
  clients.push(client);
  return client;
}
async function until(what: string, done: () => boolean, seconds = 30) {
  const met = await waitFor(async () => done(), Boolean, seconds * 1_000, 25);
  expect(met, `${what} within ${seconds} seconds`).toBe(true);
}
const openPage = (page: string, who: Name) =>
  keep(openClient(baseUrl, page, headersOf(cookies[who])));

/** The changes that a stream has told of, until it ends. */
function follow(workspace: string) {
  const left = new AbortController();
  const stream = { text: "", closed: false };
  keep({ destroy: () => left.abort() });
  void (async () => {
    const response = await fetch(
      new URL(`/api/v1/workspaces/${workspace}/changes/stream`, baseUrl),
      {
        headers: { Authorization: `Bearer ${tokens.member.token}` },
        signal: left.signal,
      },
    );
    for await (const chunk of response.body!.pipeThrough(
      new TextDecoderStream(),
    )) {
      stream.text += chunk;
    }
  })()
    .catch(() => {})
    .finally(() => (stream.closed = true));
  return stream;
}

beforeAll(setUpDeletion);
afterEach(() => {
  for (const client of clients.splice(0)) client.destroy();
});
afterAll(tearDownDeletion);

it("ends every open connection at once and keeps what was confirmed", async () => {
  const made = (path: string, body: object) =>
    ok(call("member", "POST", path, body), 201);
  const page = await made(
    `/teamspaces/${team.teamspace}/pages`,
    newPage("Gemeinsam", "Start"),
  );
  const board = await made(`/projects/${team.project}/boards`, {
    name: "Workshop",
  });
  const beside = await made(`/projects/${near.project}/boards`, {
    name: "Nebenan",
  });
  const result = await createGuestLink(actor("owner"), board.id, {
    canDraw: true,
  });
  if (result.status !== "created") throw new Error(result.status);
  const linkId = result.link.id;
  const joined = await fetch(new URL(guestJoinPath(linkId), baseUrl), {
    method: "POST",
    headers: headersOf(""),
    body: JSON.stringify({ secret: result.path.split("#")[1], name: "Gustav" }),
  });
  expect(joined.status, await joined.clone().text()).toBe(200);
  const guestCookie = joined.headers.getSetCookie()[0]!.split(";")[0]!;

  const member = openPage(page.id, "member");
  const owner = openPage(page.id, "owner");
  const task = keep(
    openTaskClient(baseUrl, team.task, headersOf(cookies.member)),
  );
  const drawing = keep(
    openBoardClient(baseUrl, board.id, headersOf(cookies.member)),
  );
  const guest = keep(
    openGuestClient(
      baseUrl,
      { boardId: board.id, linkId },
      headersOf(guestCookie),
    ),
  );
  const neighbour = keep(
    openBoardClient(baseUrl, beside.id, headersOf(cookies.member)),
  );
  const inside = [member, owner, task, drawing];
  await until("everything is open", () =>
    [...inside, guest, neighbour].every((it) => it.isSaved()),
  );
  const [stream, other] = [follow(ws.own), follow(near.id)];
  await until(
    "the streams are open",
    () => stream.text !== "" && other.text !== "",
  );

  member.text.insert(member.text.length, " und weiter");
  const element = { id: "a", type: "rectangle", index: "a0", x: 0, y: 0 };
  guest.edit({
    id: element.id,
    set: element,
    whole: element as BoardElement,
  });
  await until("it is confirmed", () => member.isSaved() && guest.isSaved());

  expect(await remove()).toEqual({ status: "deleted" });
  await until(
    "every connection ends",
    () =>
      [...inside, guest].every((it) => it.closed.length > 0) && stream.closed,
    5,
  );
  for (const { closed } of inside) {
    expect(closed).toEqual([COLLAB_CLOSE.notFound]);
  }
  expect(guest.closed).toEqual([COLLAB_CLOSE.guestEnded]);
  expect(stream.text).toContain("access_lost");
  expect(neighbour.closed).toEqual([]);
  expect(other.closed).toBe(false);

  // Whoever tries again is refused, and nothing that is typed now gets in.
  const again = openPage(page.id, "member");
  const guestAgain = keep(
    openGuestClient(
      baseUrl,
      { boardId: board.id, linkId },
      headersOf(guestCookie),
    ),
  );
  await until(
    "they are refused",
    () => again.closed.length > 0 && guestAgain.closed.length > 0,
  );
  expect(again.closed).toEqual([COLLAB_CLOSE.notFound]);
  expect(guestAgain.closed).toEqual([COLLAB_CLOSE.guestEnded]);

  expect(await bringBack()).toEqual({ status: "restored" });
  const back = openPage(page.id, "member");
  const guestBack = keep(
    openGuestClient(
      baseUrl,
      { boardId: board.id, linkId },
      headersOf(guestCookie),
    ),
  );
  await until(
    "both are open again",
    () => back.isSaved() && guestBack.isSaved(),
  );
  expect(back.text.toString()).toBe("Start und weiter");
  expect(guestBack.ids()).toEqual(["a"]);
  expect(neighbour.closed).toEqual([]);
});

it("tells whoever follows again from where it was that it is back", async () => {
  const head = Number(
    sql(
      `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
    ),
  );
  const stored = (who: Name) =>
    sql(
      `SELECT string_agg(kind, ',' ORDER BY seq) FROM app.change
        WHERE workspace_id = '${ws.own}' AND seq > ${head} AND account_id = '${ids[who]}'`,
    );
  expect(await remove()).toEqual({ status: "deleted" });
  expect(await bringBack()).toEqual({ status: "restored" });
  for (const who of ["owner", "member", "guest"] as const) {
    expect(stored(who), who).toBe("access_lost,access_gained");
  }
  expect(stored("outsider")).toBe("");
  // A write counts as before.
  const task = await call("member", "POST", `/projects/${team.project}/tasks`, {
    title: `Danach ${randomUUID()}`,
  });
  expect(task.status, await task.text()).toBe(201);
});
