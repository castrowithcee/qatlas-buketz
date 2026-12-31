import { beforeEach, expect, it, vi } from "vitest";
import { GUEST_LIMITS } from "@/lib/boards/guest-rules";

const boards = vi.hoisted(() => ({
  joinBoard: vi.fn(),
  getGuest: vi.fn(),
  readGuestBoardFrame: vi.fn(),
  storeGuestImage: vi.fn(),
}));
vi.mock("@/lib/boards", async () => ({
  ...boards,
  GUEST_LIMITS: (await import("@/lib/boards/guest-rules")).GUEST_LIMITS,
}));
const attempt = vi.hoisted(() => ({ refusedFor: 0, giveBack: vi.fn() }));
vi.mock("@/lib/rate-limit/attempts", async (original) => ({
  ...(await original<object>()),
  takeAttempt: async () => attempt,
}));
const logged = vi.spyOn(console, "log").mockImplementation(() => {});
vi.stubEnv("PUBLIC_URL", "https://qatlas-one.test");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));

const { POST: join } = await import("./[linkId]/beitritt/route");
const { GET: look, DELETE: leave } = await import("./[linkId]/sitzung/route");
const { POST: upload } = await import("./[linkId]/bilder/route");

const linkId = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const guest = {
  linkId,
  boardId: "board",
  workspaceId: "workspace",
  name: "Gustav",
  canDraw: true,
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
};
const look1 = { background: "#ffffff", gridSize: null, gridEnabled: false };
const SECRET = "geheim";
const context = { params: Promise.resolve({ linkId }) };
const ask = (method: string, init: RequestInit = {}) =>
  new Request("https://qatlas-one.test/g/x", {
    method,
    headers: { cookie: "qatlas-one-gast=sitzung" },
    ...init,
  });
const answer = async (response: Promise<Response>) => {
  const it = await response;
  return [it.status, it.status === 204 ? null : await it.json()] as const;
};

beforeEach(() => {
  attempt.refusedFor = 0;
  attempt.giveBack.mockClear();
  logged.mockClear();
  boards.getGuest.mockReset().mockResolvedValue(guest);
  boards.joinBoard
    .mockReset()
    .mockResolvedValue({ status: "joined", session: "sitzung", guest });
  boards.readGuestBoardFrame
    .mockReset()
    .mockResolvedValue({ name: "Workshop", look: look1, canDraw: true });
  boards.storeGuestImage
    .mockReset()
    .mockResolvedValue({ status: "stored", fileId: "file" });
});

it("comes in with cookies and without a word about the place", async () => {
  const body = JSON.stringify({ secret: SECRET, name: "Gustav" });
  const response = await join(ask("POST", { body }), context);
  expect(boards.joinBoard).toHaveBeenCalledWith(linkId, SECRET, "Gustav");
  expect(response.headers.getSetCookie()).toHaveLength(2);
  const state = {
    name: "Gustav",
    canDraw: true,
    board: { id: "board", name: "Workshop", look: look1 },
  };
  expect(await response.json()).toEqual(state);
  expect(await answer(look(ask("GET"), context))).toEqual([200, state]);
  const left = await leave(ask("DELETE"), context);
  expect([left.status, left.headers.getSetCookie().length]).toEqual([204, 2]);
});

it("counts only attempts that let nobody in", async () => {
  const body = JSON.stringify({ secret: SECRET, name: "" });
  const tried = () => answer(join(ask("POST", { body }), context));
  for (const [status, answered, counts] of [
    ["not_found", [404, { error: "not_found" }], true],
    ["busy", [429, { error: "busy" }], true],
    ["invalid_name", [400, { error: "invalid_name" }], false],
  ] as const) {
    attempt.giveBack.mockClear();
    boards.joinBoard.mockResolvedValue({ status });
    expect(await tried()).toEqual(answered);
    expect(attempt.giveBack).toHaveBeenCalledTimes(counts ? 0 : 1);
  }
  boards.joinBoard.mockRejectedValue(new Error(SECRET));
  expect(await tried()).toEqual([500, { error: "internal" }]);
  expect(JSON.stringify(logged.mock.calls)).not.toContain(SECRET);
  attempt.refusedFor = 7;
  boards.joinBoard.mockClear();
  expect(await tried()).toEqual([
    429,
    { error: "rate_limited", retryAfter: 7 },
  ]);
  expect(boards.joinBoard).not.toHaveBeenCalled();
});

it("knows nobody without a session of this link", async () => {
  const nobody = [404, { error: "not_found" }];
  for (const [init, found] of [
    [{ headers: {} }, guest],
    [{}, null],
    [{}, { ...guest, linkId: "other" }],
  ] as const) {
    boards.getGuest.mockResolvedValue(found);
    expect(await answer(look(ask("GET", init), context))).toEqual(nobody);
    expect(await answer(upload(ask("POST", init), context))).toEqual(nobody);
  }
  expect(boards.storeGuestImage).not.toHaveBeenCalled();
});

it("reads no more of an image than it may have, and nothing of who only looks", async () => {
  let sent = 0;
  const stream = () => ({
    duplex: "half",
    body: new ReadableStream({
      pull(controller) {
        sent += 100_000;
        controller.enqueue(new Uint8Array(100_000));
      },
    }),
  });
  const tooLarge = [413, { error: "image_too_large" }];
  const send = (init: object) => answer(upload(ask("POST", init), context));
  expect(await send(stream())).toEqual(tooLarge);
  expect(sent).toBeLessThan(GUEST_LIMITS.imageBytes + 500_000);
  const headers = {
    cookie: "qatlas-one-gast=sitzung",
    "content-length": String(GUEST_LIMITS.imageBytes + 1),
  };
  sent = 0;
  expect(await send({ ...stream(), headers })).toEqual(tooLarge);
  boards.getGuest.mockResolvedValue({ ...guest, canDraw: false });
  expect(await send(stream())).toEqual([403, { error: "view_only" }]);
  // What a stream holds ready by itself.
  expect(sent).toBeLessThanOrEqual(400_000);
  boards.getGuest.mockResolvedValue(guest);
  const body = new Uint8Array(3);
  expect(await send({ body })).toEqual([201, { fileId: "file" }]);
  expect(boards.storeGuestImage).toHaveBeenCalledExactlyOnceWith(
    "sitzung",
    Buffer.from(body),
  );
});
