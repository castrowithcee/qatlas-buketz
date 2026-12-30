import { beforeEach, expect, it, vi } from "vitest";
import { getSessionActor } from "@/lib/auth/access";
import {
  changeGuestLink,
  createGuestLink,
  endGuestLink,
  listGuestLinks,
  type GuestLink,
} from "@/lib/shares";
import {
  changeGuestLinkAction,
  createGuestLinkAction,
  endGuestLinkAction,
} from "./guest-link-actions";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth/access", () => ({ getSessionActor: vi.fn() }));
vi.mock("@/lib/shares", () => ({
  allowGuests: vi.fn(),
  changeGuestLink: vi.fn(),
  createGuestLink: vi.fn(),
  endGuestLink: vi.fn(),
  listGuestLinks: vi.fn(),
}));
vi.stubEnv("PUBLIC_URL", "https://qatlas-one.test");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));

const boardId = "0197a000-0000-7000-8000-000000000001";
const linkId = "0197a000-0000-7000-8000-000000000002";
const DAY = 86_400_000;
const inDays = (days: number) =>
  new Date(Date.now() + days * DAY).toISOString();

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getSessionActor).mockResolvedValue({ accountId: "a" });
  vi.mocked(listGuestLinks).mockResolvedValue({
    status: "ok",
    links: [],
    refused: null,
  });
  vi.mocked(createGuestLink).mockResolvedValue({
    status: "created",
    link: {} as GuestLink,
    path: `/g/${linkId}#geheim`,
  });
});

const daysOf = (index: number) =>
  (vi.mocked(createGuestLink).mock.calls[index]![2]!.expiresAt!.getTime() -
    Date.now()) /
  DAY;

it("gives the whole address and takes the last day in full", async () => {
  const make = (days: number) =>
    createGuestLinkAction({ boardId, canDraw: true, expiresAt: inDays(days) });
  expect(await make(7)).toMatchObject({
    tone: "info",
    url: `https://qatlas-one.test/g/${linkId}#geheim`,
  });
  expect(daysOf(0)).toBeCloseTo(7, 2);
  // The evening of the ninetieth day.
  await make(90.9);
  expect(daysOf(1)).toBeLessThan(90);
  expect(daysOf(1)).toBeGreaterThan(89.9);
  // Anything later is for the operation to refuse.
  await make(92);
  expect(daysOf(2)).toBeGreaterThan(91);
});

it("says what was refused, with the links as they are", async () => {
  vi.mocked(createGuestLink).mockResolvedValue({ status: "too_many_links" });
  const input = { boardId, canDraw: false, expiresAt: inDays(1) };
  expect(await createGuestLinkAction(input)).toEqual({
    tone: "error",
    message: expect.stringContaining("Mehr als 10 Links"),
    state: { links: [], refused: null },
  });
  vi.mocked(changeGuestLink).mockResolvedValue({
    status: "version_conflict",
    currentVersion: 3,
  });
  expect(
    await changeGuestLinkAction({ ...input, linkId, version: 2 }),
  ).toMatchObject({ tone: "error", state: { links: [] } });
});

it("ends a link of a board that the owner does not see", async () => {
  vi.mocked(endGuestLink).mockResolvedValue({ status: "ended" });
  vi.mocked(listGuestLinks).mockResolvedValue({ status: "forbidden" });
  const link = { linkId, version: 1 };
  expect(await endGuestLinkAction({ ...link, boardId: null })).toMatchObject({
    tone: "info",
  });
  vi.mocked(getSessionActor).mockResolvedValue(null);
  expect(await endGuestLinkAction({ ...link, boardId })).toMatchObject({
    tone: "error",
  });
  expect(endGuestLink).toHaveBeenCalledOnce();
});
