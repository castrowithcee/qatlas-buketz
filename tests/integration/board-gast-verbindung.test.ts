import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
} from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  openBoardClient,
  openClient,
  openGuestClient,
  openTaskClient,
  type BoardClient,
  type GuestClient,
} from "@/collab/test-client";
import {
  guestBoardPath,
  guestImagePath,
  guestImagesPath,
  guestJoinPath,
  guestSessionPath,
  pagePath,
} from "@/lib/auth/routes";
import type { BoardElement, Patch } from "@/lib/boards/format";
import { GUEST_LIMITS } from "@/lib/boards/guest-rules";
import {
  COLLAB_CLOSE,
  collabGuestPath,
  type CollabBoardPresence,
} from "@/lib/pages/collab-protocol";
import {
  allowGuests,
  changeGuestLink,
  createGuestLink,
  endGuestLink,
  type GuestLink,
} from "@/lib/shares";
import {
  actor,
  admin,
  call,
  ids,
  ok,
  setUp,
  sql,
  tearDown,
  team,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, compose, filesScanned, waitFor } from "./stack";

// Somebody without an account at the running stack: over the routes below /g/ and the connection of
// the service collab. The links are made in this process through psql-db.ts. What the functions of the
// database allow is in board-gast.test.ts.
vi.mock("@/lib/db", () => import("./psql-db"));

const origin = new URL(baseUrl).origin;
const owner = actor("owner");
const members = {} as Record<Name, string>;
const started = new Date().toISOString();
/** Everything a guest signs in with. None of it may be in a log. */
const secrets: string[] = [];

/** Each one from another address, so that the limits stay out of the way. */
const someAddress = () =>
  `10.${randomInt(200, 250)}.${randomInt(256)}.${randomInt(256)}`;
const http = (method: string, path: string, init: RequestInit = {}) =>
  fetch(new URL(path, baseUrl), {
    redirect: "manual",
    ...init,
    method,
    headers: {
      "X-Forwarded-For": someAddress(),
      ...(method === "GET" ? {} : { Origin: origin }),
      ...init.headers,
    },
  });

type Open = GuestLink & { secret: string };
const newBoard = (name = "Workshop", place = `projects/${team.project}`) =>
  ok(call("member", "POST", `/${place}/boards`, { name }), 201);
async function letIn(board: Doc, canDraw = true): Promise<Open> {
  const result = await createGuestLink(owner, board.id, { canDraw });
  if (result.status !== "created") throw new Error(result.status);
  const secret = result.path.split("#")[1]!;
  secrets.push(secret);
  return { ...result.link, secret };
}
const join = (
  { id, secret }: Pick<Open, "id" | "secret">,
  name = "Gustav",
  init: RequestInit = {},
) =>
  http("POST", guestJoinPath(id), {
    ...init,
    body: JSON.stringify({ secret, name }),
  });
/** Comes in as a browser does, and gives the cookie. */
async function enter(link: Open, name?: string): Promise<string> {
  const response = await join(link, name);
  expect(response.status, await response.clone().text()).toBe(200);
  const cookie = response.headers.getSetCookie()[0]!.split(";")[0]!;
  secrets.push(cookie.split("=")[1]!);
  return cookie;
}
async function visited(canDraw = true) {
  const board = await newBoard();
  const link = await letIn(board, canDraw);
  return { board, link, cookie: await enter(link) };
}
const linkVersion = ({ id }: Open) =>
  Number(sql(`SELECT version FROM app.board_guest_link WHERE id = '${id}'`));

const shape = (id: string, more: object = {}): Patch => {
  const element = { id, type: "rectangle", index: "a0", x: 0, y: 0, ...more };
  return { id, set: element, whole: element as BoardElement };
};
const clients: { destroy: () => void }[] = [];
function keep<T extends { destroy: () => void }>(client: T): T {
  clients.push(client);
  return client;
}
const headersOf = (Cookie: string) => ({
  Origin: origin,
  Cookie,
  "X-Forwarded-For": someAddress(),
});
const openAsGuest = (boardId: string, linkId: string, cookie: string) =>
  keep(openGuestClient(baseUrl, { boardId, linkId }, headersOf(cookie)));
async function until(what: string, done: () => boolean, seconds = 30) {
  const met = await waitFor(async () => done(), Boolean, seconds * 1_000, 25);
  expect(met, `${what} within ${seconds} seconds`).toBe(true);
}
async function ready<T extends BoardClient>(client: T): Promise<T> {
  await until("the board is open and saved", client.isSaved);
  return client;
}
const drawing = (board: Doc, link: Open, cookie: string) =>
  ready(openAsGuest(board.id, link.id, cookie));
const asMember = (board: Doc, who: Name = "member") =>
  ready(keep(openBoardClient(baseUrl, board.id, headersOf(members[who]))));
async function endedWith(client: { closed: object[] }, close: object) {
  await until("the connection ends", () => client.closed.length > 0, 5);
  expect(client.closed).toEqual([close]);
}
const presenceOf = ({ provider }: BoardClient) =>
  [...provider.awareness!.getStates()]
    .filter(([id]) => id !== provider.document.clientID)
    .map(([, state]) => state as CollabBoardPresence);
const namesIn = ({ messages }: BoardClient) =>
  messages.flatMap((it) => (it.type === "names" ? [it.names] : []));
const revisionOf = ({ id }: Doc) =>
  Number(sql(`SELECT revision FROM app.board_head WHERE board_id = '${id}'`));
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

beforeAll(() => {
  setUp();
  admin(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.owner}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.owner}';`);
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const rows = (Object.keys(ids) as Name[]).map((who) => {
    const value = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(value)
      .digest("base64");
    members[who] =
      `qatlas-one.session_token=${encodeURIComponent(`${value}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${value}', now(), '${ids[who]}')`;
  });
  admin(
    `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${rows.join(",")};`,
  );
});
afterEach(() => {
  for (const client of clients.splice(0)) client.destroy();
});
afterAll(tearDown);

describe("the routes for guests", () => {
  /** What an answer says, without what differs with every request or repeats its address. */
  async function said(response: Response, address = "") {
    const policy = response.headers.get("content-security-policy") ?? "";
    const nonce = /'nonce-([^']+)'/.exec(policy)?.[1] ?? "none";
    const plain = (text: string) => {
      const same = text.replaceAll(nonce, "NONCE");
      return address ? same.replaceAll(address, "ADDRESS") : same;
    };
    const text = await response.text();
    const shown = [/<title>[^<]*/, /<main[\s\S]*<\/main>/].map(
      (part) => part.exec(text)?.[0],
    );
    return {
      status: response.status,
      headers: [...response.headers]
        .filter(
          ([name]) =>
            !["date", "link", "connection", "keep-alive"].includes(name),
        )
        .map(([name, value]) => `${name}: ${plain(value)}`),
      body: shown[1] ? shown : plain(text),
    };
  }

  it("have a page that is the same for every link", async () => {
    const { link, cookie } = await visited();
    const page = async (id: string, init?: RequestInit) =>
      said(await http("GET", guestBoardPath(id), init), id);
    const known = await page(link.id);
    expect(known.status).toBe(200);
    for (const header of [
      "cache-control: no-store",
      "referrer-policy: no-referrer",
      "x-content-type-options: nosniff",
      "x-robots-tag: noindex, nofollow",
    ]) {
      expect(known.headers).toContain(header);
    }
    expect(known.headers.join()).toContain("frame-ancestors 'none'");
    for (const id of [randomUUID(), "nicht-da"])
      expect(await page(id)).toEqual(known);
    for (const Cookie of [cookie, members.owner]) {
      expect(await page(link.id, { headers: { Cookie } })).toEqual(known);
    }
    for (const method of ["POST", "PUT", "DELETE"]) {
      const response = await http(method, guestBoardPath(link.id));
      expect(response.status, method).toBe(405);
    }
  });

  it("let somebody in with the secret, and say no more than the board shows", async () => {
    const board = await newBoard("Ideen <3");
    const link = await letIn(board);
    const response = await join(link, " Konto\u202e  member ");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const state = await response.json();
    expect(state).toEqual({
      name: "Konto member",
      canDraw: true,
      board: {
        id: board.id,
        name: "Ideen <3",
        look: { background: "#ffffff", gridSize: null, gridEnabled: false },
      },
    });
    const cookies = response.headers.getSetCookie();
    const paths = [guestBoardPath(link.id), collabGuestPath(board.id, link.id)];
    expect(cookies).toHaveLength(2);
    const pair = cookies[0]!.split(";")[0]!;
    secrets.push(pair.split("=")[1]!);
    cookies.forEach((it, n) => {
      expect(it).toMatch(/^qatlas-one-gast=[\w-]{43}; /);
      expect(it.startsWith(`${pair}; Path=${paths[n]}; Max-Age=`)).toBe(true);
      expect(it).toContain("; HttpOnly; SameSite=Strict");
    });

    const session = guestSessionPath(link.id);
    const again = await http("GET", session, { headers: { Cookie: pair } });
    expect(await again.json()).toEqual(state);
    // It is the session of this link.
    const other = await letIn(board);
    const elsewhere = guestSessionPath(other.id);
    expect(
      (await http("GET", elsewhere, { headers: { Cookie: pair } })).status,
    ).toBe(404);
    // Nobody is a guest for being signed in: members, somebody of the workspace and of another one.
    for (const who of ["member", "colleague", "friend", "outsider"] as const) {
      const headers = { Cookie: members[who] };
      expect((await http("GET", session, { headers })).status, who).toBe(404);
    }
    const left = await http("DELETE", session, { headers: { Cookie: pair } });
    expect(left.status).toBe(204);
    expect(
      left.headers.getSetCookie().map((it) => it.split("; ").slice(0, 3)),
    ).toEqual(
      paths.map((it) => ["qatlas-one-gast=", `Path=${it}`, "Max-Age=0"]),
    );
  });

  it("answer the same for a link that is wrong, unknown, over or rests", async () => {
    const board = await newBoard();
    const [link, ended, expired, resting] = [
      await letIn(board),
      await letIn(board),
      await letIn(board),
      await letIn(board),
    ];
    const cookies = {
      ended: await enter(ended),
      expired: await enter(expired),
      resting: await enter(resting),
    };
    const nothing = await said(
      await join({ id: randomUUID(), secret: link.secret }),
    );
    expect(nothing).toMatchObject({
      status: 404,
      body: '{"error":"not_found"}',
    });
    await endGuestLink(owner, ended.id, 1);
    sql(
      `UPDATE app.board_guest_link SET expires_at = now() WHERE id = '${expired.id}'`,
    );
    const answers = async (it: Pick<Open, "id" | "secret">, Cookie = "") => {
      expect(await said(await join(it))).toEqual(nothing);
      const headers = { Cookie };
      for (const [method, path] of [
        ["GET", guestSessionPath(it.id)],
        ["GET", guestImagePath(it.id, team.file)],
        ["POST", guestImagesPath(it.id)],
      ] as const) {
        const response = await http(method, path, { headers });
        expect(await said(response), path).toEqual(nothing);
      }
    };
    const guess = randomBytes(32).toString("base64url");
    await answers({ id: link.id, secret: guess }, `qatlas-one-gast=${guess}`);
    await answers({ id: "x", secret: link.secret }, "qatlas-one-gast=x");
    await answers(ended, cookies.ended);
    await answers(expired, cookies.expired);
    await whileOff(() => answers(resting, cookies.resting));
    // A name nobody can read is found before the link is.
    for (const it of [link, { id: randomUUID(), secret: guess }]) {
      const response = await join(it, "\u200b");
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_name" });
    }
  });

  it("take nothing that another page sends, and nothing large", async () => {
    const { board, link, cookie } = await visited();
    const targets = [
      ["POST", guestJoinPath(link.id)],
      ["POST", guestImagesPath(link.id)],
      ["DELETE", guestSessionPath(link.id)],
    ] as const;
    const body = JSON.stringify({ secret: link.secret, name: "Fremd" });
    for (const [method, path] of targets) {
      for (const Origin of ["https://other.test", "null", ""]) {
        const headers = { Cookie: cookie, Origin };
        const init = method === "POST" ? { body, headers } : { headers };
        const response = await http(method, path, init);
        expect(response.status, `${method} ${path} ${Origin}`).toBe(403);
        expect(response.headers.getSetCookie()).toEqual([]);
      }
    }
    for (const wrong of ["", "x", "[]", "{}", '{"secret":1,"name":"a"}']) {
      const response = await http("POST", guestJoinPath(link.id), {
        body: wrong,
      });
      expect(response.status, wrong).toBe(400);
    }
    /** Without saying before how much there is. */
    const stream = (bytes: number) => ({
      duplex: "half",
      body: new ReadableStream({
        start(controller) {
          for (let sent = 0; sent < bytes; sent += 64_000) {
            controller.enqueue(new Uint8Array(64_000));
          }
          controller.close();
        },
      }),
    });
    const large = GUEST_LIMITS.imageBytes + 200_000;
    for (const [path, init] of [
      [guestJoinPath(link.id), stream(64_000)],
      [guestImagesPath(link.id), stream(large)],
      [guestImagesPath(link.id), { body: new Uint8Array(large) }],
    ] as const) {
      const headers = { Cookie: cookie };
      const response = await http("POST", path, {
        ...(init as RequestInit),
        headers,
      });
      expect(response.status, path).toBe(413);
    }
    expect(
      sql(
        `SELECT count(*) FROM app.board_guest_file WHERE board_id = '${board.id}'`,
      ),
    ).toBe("0");
  });
});

/** Without guests in the workspace. */
async function whileOff(work: () => Promise<void>) {
  const change = (allowed: boolean, confirmed: number | null = null) =>
    allowGuests(owner, ws.own, {
      allowed,
      confirmed,
      version: Number(
        sql(
          `SELECT version FROM app.workspace_setting WHERE workspace_id = '${ws.own}'`,
        ),
      ),
    });
  expect(await change(false)).toEqual({ status: "changed" });
  try {
    await work();
  } finally {
    const asked = await change(true);
    if (asked.status === "confirmation_required") {
      await change(true, asked.links);
    }
  }
}

describe("a guest on the connection", () => {
  it("draws with a member, known to be a guest whatever the name", async () => {
    const { board, link } = await visited();
    const cookie = await enter(link, "Konto member");
    const [member, guest] = [
      await asMember(board),
      await drawing(board, link, cookie),
    ];
    guest.edit(shape("g"));
    member.edit(shape("m"));
    for (const client of [member, guest]) {
      await ready(client);
      await until("it arrives", () => client.ids().join() === "g,m");
    }
    const forged = { user: { kind: "account" }, pointer: { x: 1, y: 2 } };
    for (const client of [member, guest]) {
      client.provider.awareness!.setLocalState({ ...forged, selection: ["g"] });
    }
    await until("both see each other", () =>
      [member, guest].every((it) => presenceOf(it).length === 1),
    );
    const [seen] = presenceOf(member);
    expect(seen).toEqual({
      user: { ...seen!.user, kind: "guest" },
      pointer: { x: 1, y: 2 },
      selection: ["g"],
    });
    expect(namesIn(member)).toContainEqual(
      expect.objectContaining({ [seen!.user.key]: "Konto member" }),
    );
    const [other] = presenceOf(guest);
    expect(other).toEqual({
      user: { ...other!.user, kind: "account" },
      pointer: { x: 1, y: 2 },
      selection: ["g"],
    });
    expect(Object.keys(other!.user).toSorted()).toEqual([
      "color",
      "key",
      "kind",
    ]);
    expect(Object.assign({}, ...namesIn(guest))).toEqual({
      [other!.user.key]: "Konto member",
    });
    for (const hidden of [
      ...Object.values(ids),
      ws.own,
      team.project,
      "@qatlas-one.test",
      "Projekt",
      "Privat",
    ]) {
      expect(guest.received(), hidden).not.toContain(hidden);
    }
  });

  it("reaches no other board, page or task", async () => {
    const { board, link, cookie } = await visited();
    const other = await visited();
    const nothing = async (
      client: BoardClient | ReturnType<typeof openClient>,
      close: object,
    ) => {
      await endedWith(client, close);
      expect(client.provider.isSynced).toBe(false);
    };
    for (const [boardId, linkId, value] of [
      [other.board.id, link.id, cookie],
      [other.board.id, other.link.id, cookie],
      [board.id, other.link.id, cookie],
      [board.id, link.id, other.cookie],
      [board.id, link.id, ""],
      [board.id, link.id, members.member],
      [board.id, link.id, members.outsider],
      [board.id, randomUUID(), cookie],
    ] as const) {
      const client = openAsGuest(boardId, linkId, value);
      await nothing(client, COLLAB_CLOSE.guestEnded);
      expect(client.messages).toEqual([]);
    }
    const headers = headersOf(cookie);
    const { unauthenticated } = COLLAB_CLOSE;
    await nothing(
      keep(openBoardClient(baseUrl, board.id, headers)),
      unauthenticated,
    );
    for (const id of [team.page, board.id]) {
      await nothing(keep(openClient(baseUrl, id, headers)), unauthenticated);
    }
    await nothing(
      keep(openTaskClient(baseUrl, team.task, headers)),
      unauthenticated,
    );
  });

  it("only looks with such a link, and draws from the moment it allows that", async () => {
    const { board, link, cookie } = await visited(false);
    const guest = await drawing(board, link, cookie);
    expect(guest.provider.authorizedScope).toBe("readonly");
    guest.edit(shape("no"));
    await pause(300);
    expect(revisionOf(board)).toBe(0);
    const headers = { Cookie: cookie };
    const refused = await http("POST", guestImagesPath(link.id), {
      headers,
      body: PNG,
    });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: "view_only" });

    const second = await drawing(board, link, await enter(link));
    const scope = (scope: string) =>
      until(
        `it is ${scope}`,
        () => second.provider.authorizedScope === scope,
        5,
      );
    const change = (canDraw: boolean) =>
      changeGuestLink(owner, link.id, { version: linkVersion(link), canDraw });
    await change(true);
    await scope("read-write");
    second.edit(shape("yes"));
    await ready(second);
    expect(revisionOf(board)).toBe(1);
    await change(false);
    await scope("readonly");
    second.edit(shape("late"));
    await pause(300);
    expect(revisionOf(board)).toBe(1);
    expect(second.closed).toEqual([]);
  });

  it("sees no title behind a link on the board", async () => {
    const { board, link, cookie } = await visited();
    const place = { kind: "teamspace", id: team.teamspace } as const;
    const href = new URL(pagePath(ws.own, place, team.page), baseUrl).href;
    await ok(
      call("member", "POST", `/boards/${board.id}/elements`, {
        add: [{ type: "rectangle", link: href }],
      }),
    );
    // Only who sees the target makes the reference. Whoever moves the element later leaves it.
    await followed(board);
    const guest = await drawing(board, link, cookie);
    const [id] = guest.ids();
    guest.edit({ id: id!, set: { x: 7 } });
    await ready(guest);
    await followed(board);
    expect(guest.received()).not.toContain("Teamseite");
    const references = () =>
      sql(
        `SELECT string_agg(element_id, ',') FROM app.board_reference WHERE board_id = '${board.id}'`,
      );
    expect(references()).toBe(id);
    // Nobody puts one there without an account, and no browser of the app tries to.
    guest.edit(shape("g", { link: href }));
    await endedWith(guest, COLLAB_CLOSE.invalidChange);
    await followed(board);
    expect(references()).toBe(id);
  });

  it("draws in the same tab after an interruption, and in the new document of the board", async () => {
    const { board, link, cookie } = await visited();
    const guest = await drawing(board, link, cookie);
    guest.edit(
      ...Array.from({ length: 500 }, (_, n) =>
        shape(`p${n}`, n ? {} : { text: "Entwurf" }),
      ),
    );
    await ready(guest);
    guest.socket.disconnect();
    await until("it is away", () => guest.closed.length === 1);
    guest.edit({ id: "p0", set: { text: "Neu" } });
    void guest.socket.connect();
    await until("it is back and saved", guest.isSaved);

    // Whoever comes through another link starts with what the board shows now.
    const member = await asMember(board);
    const second = await letIn(board);
    for (const client of [guest, member]) {
      await until("it is told", () =>
        client.closed.some(({ code }) => code === COLLAB_CLOSE.generation.code),
      );
    }
    const again = await drawing(board, link, cookie);
    again.edit({ id: "p1", set: { x: 3 } });
    await ready(again);
    const other = await drawing(board, second, await enter(second));
    expect(other.ids()).toHaveLength(500);
    expect(other.get("p0")).toMatchObject({ text: "Neu" });
    expect(other.received()).not.toContain("Entwurf");
    expect(other.get("p1")).toMatchObject({ x: 3 });
  });

  it("is out for good after some changes that no browser sends", async () => {
    const { board, link, cookie } = await visited();
    const member = await asMember(board);
    member.edit(shape("m"));
    await ready(member);
    for (let n = 1; n <= GUEST_LIMITS.refusals; n++) {
      const guest = await drawing(board, link, cookie);
      // Under the client ID of somebody else, whose next change this would replace.
      guest.provider.document.clientID = member.provider.document.clientID;
      guest.edit({ id: "m", set: { x: n } });
      await endedWith(
        guest,
        n < GUEST_LIMITS.refusals
          ? COLLAB_CLOSE.invalidChange
          : COLLAB_CLOSE.guestEnded,
      );
    }
    await endedWith(
      openAsGuest(board.id, link.id, cookie),
      COLLAB_CLOSE.guestEnded,
    );
    member.edit({ id: "m", set: { x: 40 } });
    await ready(member);
    const later = await drawing(board, link, await enter(link));
    expect(later.get("m")).toMatchObject({ x: 40 });
  });

  it("ends with a file that is not for guests", async () => {
    const { board, link, cookie } = await visited();
    for (const file of [team.file, randomUUID()]) {
      const guest = await drawing(board, link, cookie);
      guest.edit(shape("i", { type: "image", customData: { file } }));
      await endedWith(guest, COLLAB_CLOSE.unknownFile);
    }
    expect(revisionOf(board)).toBe(0);
  });
});

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
/** Until the worker has followed the content. */
async function followed({ id }: Doc) {
  sql(
    `UPDATE app.job SET run_at = 'epoch' WHERE status = 'queued' AND type = 'board_content' AND key = '${id}'`,
  );
  const open = await waitFor(
    async () =>
      sql(`SELECT count(*) FROM app.board_head h WHERE h.board_id = '${id}'
        AND NOT EXISTS (SELECT 1 FROM app.board_content c WHERE c.board_id = h.board_id AND c.revision >= h.revision)`),
    (count) => count === "0",
    60_000,
    200,
  );
  expect(open).toBe("0");
}

it("an image of a guest is shown on the board once the virus scan has released it", async () => {
  const { board, link, cookie } = await visited();
  const other = await visited();
  const headers = { Cookie: cookie };
  const svg = "<svg xmlns='http://www.w3.org/2000/svg'/>";
  const refused = await http("POST", guestImagesPath(link.id), {
    headers: { ...headers, "Content-Type": "image/png" },
    body: svg,
  });
  expect(refused.status).toBe(415);
  const uploaded = await http("POST", guestImagesPath(link.id), {
    headers,
    body: PNG,
  });
  expect(uploaded.status).toBe(201);
  const { fileId } = (await uploaded.json()) as { fileId: string };
  const image = (Cookie = cookie, method = "GET") =>
    http(method, guestImagePath(link.id, fileId), { headers: { Cookie } });
  // Released or not, the board does not show it yet.
  await filesScanned(ws.own);
  expect((await image()).status).toBe(404);

  const guest = await drawing(board, link, cookie);
  guest.edit(shape("i", { type: "image", customData: { file: fileId } }));
  await ready(guest);
  await followed(board);
  const shown = await image();
  expect(shown.status).toBe(200);
  const header = (name: string) => shown.headers.get(name);
  expect(header("content-type")).toBe("image/png");
  expect(header("cache-control")).toBe("no-store");
  expect(header("x-content-type-options")).toBe("nosniff");
  expect(header("content-security-policy")).toContain("sandbox");
  expect(header("content-disposition")).toContain("inline");
  expect(Buffer.from(await shown.arrayBuffer())).toEqual(PNG);
  expect((await image(cookie, "HEAD")).status).toBe(200);
  for (const wrong of [other.cookie, members.member, ""]) {
    expect((await image(wrong)).status).toBe(404);
  }
  const scan = (state: string) =>
    admin(
      `UPDATE app.file_version SET scan_state = '${state}', scanned_at = ${state === "pending" ? "NULL" : "now()"} WHERE file_id = '${fileId}';`,
    );
  scan("pending");
  try {
    expect((await image()).status).toBe(404);
  } finally {
    scan("clean");
  }
  expect((await image()).status).toBe(200);
  await endGuestLink(owner, link.id, 1);
  expect((await image()).status).toBe(404);
});

describe("the end while somebody draws", () => {
  const ways: [string, (board: Doc, link: Open) => Promise<unknown>][] = [
    [
      "the link is ended",
      (_, link) => endGuestLink(owner, link.id, linkVersion(link)),
    ],
    [
      "the link expires",
      (_, link) =>
        changeGuestLink(owner, link.id, {
          version: linkVersion(link),
          expiresAt: new Date(Date.now() + 1_500),
        }),
    ],
    [
      "the board goes into the trash",
      (board) =>
        ok(
          call("member", "DELETE", `/boards/${board.id}`, undefined, {
            "If-Match": "1",
          }),
        ),
    ],
    [
      "the board moves",
      (board) =>
        ok(
          call("member", "PUT", `/boards/${board.id}/place`, {
            version: 1,
            teamspaceId: team.teamspace,
          }),
        ),
    ],
  ];

  /**
   * Draws until the connection ends, and nothing of it passes after that. running: how many changes may still be stored
   * then, because they were let in before the end.
   */
  async function endsBy(
    end: (board: Doc, link: Open) => Promise<unknown>,
    running = 0,
  ) {
    const { board, link, cookie } = await visited();
    const [member, guest] = [
      await asMember(board),
      await drawing(board, link, cookie),
    ];
    let isDrawing = true;
    const strokes = (async () => {
      for (let n = 0; isDrawing; n++) {
        guest.edit(shape(`g${n}`));
        guest.provider.awareness!.setLocalState({
          pointer: { x: n, y: n },
          selection: [],
        });
        await pause(20);
      }
    })();
    try {
      await until("it arrives", () => member.ids().length > 1);
      await until("it is there", () => presenceOf(member).length === 1);
      await end(board, link);
      // A change that is stored in this very moment may fail, and then the browser comes back once.
      const ends = () =>
        guest.closed.filter(({ code }) => code !== COLLAB_CLOSE.later.code);
      await until("the guest is out", () => ends().length > 0, 5);
      expect(ends()).toEqual([COLLAB_CLOSE.guestEnded]);
      const atEnd = revisionOf(board);
      if (running > 0) await pause(1_000);
      const last = revisionOf(board);
      expect(last - atEnd).toBeLessThanOrEqual(running);
      await pause(300);
      expect(revisionOf(board)).toBe(last);
    } finally {
      isDrawing = false;
      await strokes;
    }
    const session = await http("GET", guestSessionPath(link.id), {
      headers: { Cookie: cookie },
    });
    expect(session.status).toBe(404);
    const back = openAsGuest(board.id, link.id, cookie);
    await endedWith(back, COLLAB_CLOSE.guestEnded);
    return { board, member, guest };
  }
  async function goesOn({
    member,
    guest,
  }: {
    member: BoardClient;
    guest: GuestClient;
  }) {
    member.edit(shape("afterwards"));
    await ready(member);
    await until("only the member is left", () => !presenceOf(member).length);
    expect(guest.get("afterwards")).toBeUndefined();
    expect(guest.received()).not.toContain("afterwards");
    expect(member.closed).toEqual([]);
  }

  it.each(ways)("comes at once when %s", async (what, end) => {
    // Nothing waits for a change that is being stored when the time is over, and a board stores one after the other.
    const left = await endsBy(end, what.includes("expires") ? 1 : 0);
    if (!what.includes("trash")) await goesOn(left);
  });

  it("comes at once when the workspace allows no guests any more", async () => {
    let done = () => {};
    const isOver = new Promise<void>((resolve) => (done = resolve));
    let off: Promise<void> = Promise.resolve();
    try {
      const left = await endsBy(async () => {
        await new Promise<void>((isOff) => {
          off = whileOff(() => {
            isOff();
            return isOver;
          });
          void off.catch(() => isOff());
        });
      });
      await goesOn(left);
    } finally {
      done();
      await off;
    }
  });
});

describe("the limits", () => {
  it("end guessing links, for the address that does it", async () => {
    const { board, link, cookie } = await visited();
    const address = someAddress();
    const statuses: number[] = [];
    for (let round = 0; round < 20; round++) {
      const guesses = Array.from({ length: 50 }, async (_, n) => {
        const secret = randomBytes(32).toString("base64url");
        const id = n % 2 ? link.id : randomUUID();
        const headers = { "X-Forwarded-For": address };
        const response = await join({ id, secret }, "Rate", { headers });
        await response.body?.cancel();
        return response.status;
      });
      statuses.push(...(await Promise.all(guesses)));
    }
    const refused = statuses.filter((it) => it === 429).length;
    expect(new Set(statuses)).toEqual(new Set([404, 429]));
    // One more every 15 seconds.
    expect(statuses.length - refused).toBeLessThan(
      GUEST_LIMITS.failedJoins + 10,
    );
    const right = await join(link, "Rate", {
      headers: { "X-Forwarded-For": address },
    });
    expect(right.status).toBe(429);
    // Neither somebody else nor who is in already, nor the sign-in from there.
    await enter(link);
    for (const [path, Cookie] of [
      [guestSessionPath(link.id), cookie],
      ["/anmelden", ""],
    ] as const) {
      const headers = { "X-Forwarded-For": address, Cookie };
      expect((await http("GET", path, { headers })).status, path).toBe(200);
    }
    expect(
      sql(
        `SELECT count(*) FROM app.board_guest WHERE link_id = '${link.id}' AND name = 'Rate'`,
      ),
    ).toBe("0");

    // The same for connections, each with a session that is made up.
    const url =
      baseUrl.replace(/^http/, "ws").replace(/\/$/, "") +
      collabGuestPath(board.id, link.id);
    const attempts: string[] = [];
    for (let round = 0; round < 10; round++) {
      const tries = Array.from({ length: 50 }, () => {
        const guess = randomBytes(32).toString("base64url");
        const headers = {
          ...headersOf(`qatlas-one-gast=${guess}`),
          "X-Forwarded-For": address,
        };
        const socket = new WebSocket(url, { headers } as never);
        return new Promise<string>((done) => {
          socket.onopen = () => {
            socket.close();
            done("open");
          };
          socket.onerror = () => done("refused");
        });
      });
      attempts.push(...(await Promise.all(tries)));
    }
    expect(attempts).toContain("refused");
    await drawing(board, link, cookie);
  });

  it("hold for the guests of a link, and leave members their place", async () => {
    const { board, link, cookie } = await visited();
    const more = Array.from({ length: GUEST_LIMITS.guestsAtOnce }, () =>
      randomBytes(32).toString("base64url"),
    );
    secrets.push(...more);
    sql(`INSERT INTO app.board_guest (link_id, session_hash, name, expires_at) VALUES
  ${more
    .map(
      (it) =>
        `('${link.id}', '${createHash("sha256").update(it).digest("hex")}', 'Menge', now() + interval '1 hour')`,
    )
    .join(",")}`);
    const [last, ...others] = more;
    await drawing(board, link, cookie);
    for (let from = 0; from < others.length; from += 10) {
      await Promise.all(
        others
          .slice(from, from + 10)
          .map((it) => drawing(board, link, `qatlas-one-gast=${it}`)),
      );
    }
    const refused = openAsGuest(board.id, link.id, `qatlas-one-gast=${last}`);
    await endedWith(refused, COLLAB_CLOSE.full);
    // Another tab of somebody who is there, a guest of another link and a member.
    await drawing(board, link, cookie);
    const beside = await letIn(board);
    await drawing(board, beside, await enter(beside));
    const member = await asMember(board);
    member.edit(shape("m"));
    await ready(member);
  });
});

it("neither secrets nor sessions are in a log", async () => {
  const { link, cookie } = await visited();
  // An error on the way, whose text could hold them.
  await http("POST", guestJoinPath(link.id), {
    body: `{"secret":"${link.secret}","name":`,
  });
  await http("GET", guestSessionPath(link.id), { headers: { Cookie: cookie } });
  const logs = compose([
    ...["logs", "--no-color", "--since", started],
    ...["app", "collab", "worker"],
  ]);
  expect(logs).not.toBe("");
  expect(secrets.length).toBeGreaterThan(20);
  expect(secrets.filter((it) => logs.includes(it))).toEqual([]);
});
