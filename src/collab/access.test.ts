import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { accountActor } from "@/lib/auth/actor";
import type { LiveAccess } from "@/lib/pages";
import { COLLAB_CLOSE } from "@/lib/pages/collab-protocol";
import { AccessWatch } from "./access";
import type { OpenConnection } from "./documents";
import { Peer } from "./peer";

vi.mock("@/lib/log", () => ({ log: vi.fn(), errorFields: () => ({}) }));

const everything: LiveAccess = {
  isSignedIn: true,
  workspaceId: "w",
  canView: true,
  canEdit: true,
  canSeeHistory: true,
};
const check = vi.fn<(asked: OpenConnection[]) => Promise<LiveAccess[]>>();
const answer = async (asked: OpenConnection[]) => asked.map(() => everything);
let watch: AccessWatch;
beforeEach(() => {
  vi.useFakeTimers();
  check.mockReset().mockImplementation(answer);
  watch = new AccessWatch(check, () => {});
});
afterEach(() => {
  watch.stop();
  vi.useRealTimers();
});

function join(accountId: string) {
  const socket = { readyState: 1, send: vi.fn(), close: vi.fn() };
  const peer: Peer = new Peer(
    { kind: "page", id: "page", name: "page" },
    socket,
    () => {},
    () => watch.delete(peer),
  );
  peer.account = {
    actor: accountActor(accountId),
    sessionId: accountId,
    name: accountId,
  };
  peer.canEdit = true;
  watch.add(peer);
  return { peer, socket };
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const bytes = Uint8Array.of(1);

it("asks about many in few queries, one after the other", async () => {
  let running = 0;
  check.mockImplementation(async (asked) => {
    expect(++running).toBe(1);
    await new Promise((done) => setTimeout(done, 10));
    running--;
    return answer(asked);
  });
  const all = Array.from({ length: 1_000 }, (_, n) => join(`${n}`));
  await pass(200);
  check.mockClear();
  watch.changed("w");
  watch.changed("w");
  all.forEach(({ peer }) => peer.send(bytes));
  await pass(200);
  expect(check.mock.calls.map(([asked]) => asked.length)).toEqual([
    250, 250, 250, 250,
  ]);
  for (const { socket } of all) expect(socket.send).toHaveBeenCalledOnce();
});

it("asks only about who is named", async () => {
  const [anna, ben] = [join("anna"), join("ben")];
  await pass(1);
  check.mockClear();
  watch.changed("ben");
  anna.peer.send(bytes);
  ben.peer.send(bytes);
  expect(anna.socket.send).toHaveBeenCalled();
  expect(ben.socket.send).not.toHaveBeenCalled();
  await pass(1);
  expect(ben.socket.send).toHaveBeenCalled();
  expect(check.mock.calls.flat(2)).toMatchObject([{ accountId: "ben" }]);
  watch.changed("other");
  await pass(1);
  expect(check).toHaveBeenCalledOnce();
});

it("asks again when it is told of a change meanwhile", async () => {
  const { peer, socket } = join("anna");
  await pass(1);
  let first = () => {};
  check.mockImplementationOnce(
    (asked) => new Promise((done) => (first = () => done(answer(asked)))),
  );
  watch.changed("anna");
  await pass(1);
  watch.changed("anna");
  check.mockResolvedValue([{ ...everything, canView: false }]);
  peer.send(bytes);
  first();
  await pass(1);
  expect(socket.send).not.toHaveBeenCalled();
  const { code, reason } = COLLAB_CLOSE.notFound;
  expect(socket.close).toHaveBeenCalledExactlyOnceWith(code, reason);
});

it("notices within 30 seconds what nobody told", async () => {
  const { socket } = join("anna");
  await pass(1);
  check.mockResolvedValue([{ ...everything, isSignedIn: false }]);
  await pass(29_000);
  const { code, reason } = COLLAB_CLOSE.unauthenticated;
  expect(socket.close).toHaveBeenCalledExactlyOnceWith(code, reason);
});

it.each([
  ["does not answer", () => new Promise<never>(() => {})],
  ["fails", () => Promise.reject(new Error("gone"))],
])("ends all when the database %s for 30 seconds", async (_, fail) => {
  const [anna, ben] = [join("anna"), join("ben")];
  await pass(60_000);
  expect(anna.socket.close).not.toHaveBeenCalled();
  check.mockImplementation(fail);
  await pass(24_000);
  expect(anna.socket.close).not.toHaveBeenCalled();
  await pass(7_000);
  const { code, reason } = COLLAB_CLOSE.later;
  for (const { socket } of [anna, ben]) {
    expect(socket.close).toHaveBeenCalledExactlyOnceWith(code, reason);
  }
});

it("ends a guest by the clock, whatever the database last said or says", async () => {
  const { peer, socket } = join("anna");
  peer.account = undefined;
  peer.guest = {
    id: "g",
    session: "s",
    name: "Gast",
    linkId: "l",
    boardId: "b",
    workspaceId: "w",
    ip: "",
  };
  const until = (ms: number) => [{ ...everything, endsAt: Date.now() + ms }];
  check.mockResolvedValue(until(20_000));
  await pass(1);
  expect(check).toHaveBeenLastCalledWith([
    expect.objectContaining({ guestSession: "s" }),
  ]);
  // Told of another end meanwhile.
  check.mockResolvedValue(until(10_000));
  watch.changed("w");
  await pass(1);
  check.mockImplementation(() => new Promise(() => {}));
  await pass(9_990);
  peer.send(bytes);
  expect(socket.send).toHaveBeenCalledOnce();
  await pass(10);
  peer.send(bytes);
  expect(socket.send).toHaveBeenCalledOnce();
  const { code, reason } = COLLAB_CLOSE.guestEnded;
  expect(socket.close).toHaveBeenCalledExactlyOnceWith(code, reason);
});

it("goes on when the database is back in time", async () => {
  const { peer, socket } = join("anna");
  await pass(1);
  check.mockRejectedValue(new Error("gone"));
  await pass(20_000);
  watch.changed();
  peer.send(bytes);
  await pass(5_000);
  expect(socket.send).not.toHaveBeenCalled();
  check.mockImplementation(answer);
  await pass(60_000);
  expect(socket.send).toHaveBeenCalledOnce();
  expect(socket.close).not.toHaveBeenCalled();
});
