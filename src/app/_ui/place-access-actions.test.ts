import { beforeEach, expect, it, vi } from "vitest";
import { getSessionActor } from "@/lib/auth/access";
import { listGroupCandidates, listPlaceGroups } from "@/lib/groups";
import { checkPeople } from "@/lib/people";
import { findAddCandidate } from "@/lib/places";
import { addAccessAction } from "./place-access-actions";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth/access", () => ({ getSessionActor: vi.fn() }));
vi.mock("@/lib/people", () => ({ checkPeople: vi.fn() }));
vi.mock("@/lib/groups", () => ({
  listGroupCandidates: vi.fn(),
  listPlaceGroups: vi.fn(),
}));
vi.mock("@/lib/places", () => ({ findAddCandidate: vi.fn() }));

const id = (n: number) => `0197a000-0000-7000-8000-00000000000${n}`;
const actor = { accountId: "me" };
const roles = [{ id: "r", name: "Leser" }];
const ask = (who: string) => {
  const form = new FormData();
  form.set("projectId", id(1));
  form.set("who", who);
  return addAccessAction(null, form);
};
const candidate = (email: string | null, external = false) => ({
  status: "ok" as const,
  candidate: {
    ...{ userId: id(2), name: "Anna", email, external },
    defaultRoleId: "r",
  },
  roles,
});
const anna = { id: id(2), name: "Anna", email: null, external: false };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getSessionActor).mockResolvedValue(actor);
  vi.mocked(listGroupCandidates).mockResolvedValue([]);
});

it("tells of a chosen person only if a search finds them there, and an address only who may see it", async () => {
  vi.mocked(checkPeople).mockResolvedValueOnce([]);
  expect((await ask(id(2)))!.notice!.message).toContain("nicht mehr");
  expect(findAddCandidate).not.toHaveBeenCalled();

  vi.mocked(findAddCandidate).mockResolvedValue(candidate(null, true));
  const groups = [{ id: "g", name: "Einkauf" }];
  vi.mocked(checkPeople).mockResolvedValueOnce([{ ...anna, groups }]);
  expect((await ask(id(2)))!.candidate).toEqual({
    kind: "user",
    id: id(2),
    message:
      "Anna (Einkauf) erhält Zugriff. Achtung: Das Konto ist ein Gast und damit extern.",
    roles,
    roleId: "r",
  });
  expect(checkPeople).toHaveBeenLastCalledWith(
    actor,
    { kind: "place_access", placeId: id(1) },
    [id(2)],
  );
  expect(findAddCandidate).toHaveBeenLastCalledWith("project", actor, id(1), {
    accountId: id(2),
  });

  const email = "anna@example.org";
  vi.mocked(checkPeople).mockResolvedValueOnce([
    { ...anna, email, groups: [] },
  ]);
  expect((await ask(id(2)))!.candidate!.message).toContain(
    `Anna <${email}> erhält Zugriff.`,
  );
});

it("still takes an address, and says why it finds nobody", async () => {
  vi.mocked(findAddCandidate).mockResolvedValueOnce(
    candidate("anna@example.org"),
  );
  expect((await ask("anna@example.org"))!.candidate!.message).toBe(
    "Anna <anna@example.org> erhält Zugriff.",
  );
  vi.mocked(findAddCandidate).mockResolvedValueOnce({
    status: "not_workspace_member",
  });
  expect(await ask("fremd@example.org")).toMatchObject({
    notice: { message: expect.stringContaining("kein Mitglied") },
    entered: "fremd@example.org",
  });
  expect(checkPeople).not.toHaveBeenCalled();
});

it("takes a chosen group even if another has its name", async () => {
  vi.mocked(listPlaceGroups).mockResolvedValue({
    ...{ status: "ok", groups: [], next: null, canManage: true },
    roles,
  });
  vi.mocked(listGroupCandidates).mockResolvedValue(
    [3, 4].map((n) => ({
      ...{ id: id(n), name: "Einkauf", description: "" },
      ...{ memberCount: 2, externalCount: 0 },
    })),
  );
  expect((await ask("Einkauf"))!.notice!.message).toContain("Mehrere Gruppen");
  expect((await ask(`group:${id(4)}`))!.candidate).toMatchObject({
    kind: "group",
    id: id(4),
  });
  expect((await ask(`group:${id(5)}`))!.notice!.message).toContain(
    "nicht mehr",
  );
});
