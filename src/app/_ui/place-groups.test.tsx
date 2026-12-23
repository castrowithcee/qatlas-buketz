// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { listPlaceGroups } from "@/lib/groups";
import { PlaceGroups } from "./place-groups";

vi.mock("@/lib/groups", () => ({
  listGroupCandidates: vi.fn(),
  listPlaceGroups: vi.fn(),
}));
vi.mock("./place-group-actions", () => ({}));

afterEach(cleanup);

it("marks the responsible group only", async () => {
  const group = (id: string, responsible: boolean) => ({
    id,
    name: id,
    memberCount: 1,
    roleId: "r",
    roleName: "Leser",
    responsible,
    version: 1,
  });
  vi.mocked(listPlaceGroups).mockResolvedValue({
    status: "ok",
    groups: [group("Team", true), group("Gäste", false)],
    next: null,
    roles: [],
    canManage: false,
  });
  render(
    await PlaceGroups({
      kind: "teamspace",
      actor: { accountId: "a" },
      placeId: "p",
    }),
  );
  const [team, guests] = screen.getAllByRole("listitem");
  expect(team!.textContent).toContain("Verantwortlich");
  expect(guests!.textContent).not.toContain("Verantwortlich");
});
