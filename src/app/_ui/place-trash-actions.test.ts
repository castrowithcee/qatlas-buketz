import { refresh } from "next/cache";
import { beforeEach, expect, it, vi } from "vitest";
import { getSessionActor } from "@/lib/auth/access";
import {
  deletePlace,
  previewPlaceDeletion,
  restorePlace,
  type TrashedPlace,
} from "@/lib/places";
import { getProject, type Project } from "@/lib/projects";
import { countGuestLinks } from "@/lib/shares";
import {
  deletePlaceAction,
  previewPlaceDeletionAction,
  restorePlaceAction,
} from "./place-trash-actions";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth/access", () => ({ getSessionActor: vi.fn() }));
vi.mock("@/lib/db", () => ({}));
vi.mock("@/lib/places", () => ({
  deletePlace: vi.fn(),
  previewPlaceDeletion: vi.fn(),
  restorePlace: vi.fn(),
}));
vi.mock("@/lib/projects", () => ({ getProject: vi.fn() }));
vi.mock("@/lib/shares", () => ({ countGuestLinks: vi.fn() }));
vi.mock("@/lib/bases", () => ({ getBase: vi.fn() }));
vi.mock("@/lib/teamspaces", () => ({ getTeamspace: vi.fn() }));

const id = "0197a000-0000-7000-8000-000000000001";
const actor = { accountId: "a" };
const place = { kind: "project" as const, id };
const contents = {
  tasks: 2,
  tasksElsewhere: 1,
  pages: 0,
  files: 0,
  boards: 0,
  tables: 0,
  entries: 0,
};
const seen = JSON.stringify({ contents, shownOn: null, guestLinks: 2 });
const deletion = { ...place, version: 3, seen, leaves: false };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getSessionActor).mockResolvedValue(actor);
  vi.mocked(getProject).mockResolvedValue({
    workspaceId: "w",
    name: "Dach neu",
    version: 3,
  } as Project);
  vi.mocked(previewPlaceDeletion).mockResolvedValue({
    status: "ok",
    restorableUntil: null,
    shownOn: null,
    ...contents,
  });
  vi.mocked(countGuestLinks).mockResolvedValue(2);
  vi.mocked(deletePlace).mockResolvedValue({
    status: "deleted",
    place: { version: 3 } as TrashedPlace,
  });
});

it("deletes a place as it was shown, and says where the others are", async () => {
  expect(await deletePlaceAction(deletion)).toEqual({
    status: "deleted",
    message: "Projekt „Dach neu“ gelöscht.",
    version: 3,
    href: "/workspaces/w/projekte",
  });
  expect(deletePlace).toHaveBeenCalledExactlyOnceWith("project", actor, id, 3);
  expect(refresh).toHaveBeenCalledOnce();
  // The shown address would have no page any more.
  await deletePlaceAction({ ...deletion, leaves: true });
  expect(refresh).toHaveBeenCalledOnce();
});

it("leads from an own project back to the personal area", async () => {
  vi.mocked(getProject).mockResolvedValue({
    workspaceId: "w",
    name: "Dach neu",
    version: 3,
    personalAreaId: "area",
  } as Project);
  expect(await deletePlaceAction(deletion)).toMatchObject({
    href: "/workspaces/w/persoenlich/area",
  });
});

it("deletes nothing once more would go than was shown", async () => {
  vi.mocked(previewPlaceDeletion).mockResolvedValue({
    status: "ok",
    restorableUntil: null,
    shownOn: null,
    ...contents,
    tasks: 3,
  });
  expect(await deletePlaceAction(deletion)).toMatchObject({
    status: "refused",
    now: { version: 3, preview: { contents: { tasks: 3 } } },
  });
  expect(deletePlace).not.toHaveBeenCalled();
});

it("tells the name and version there are now after a change", async () => {
  vi.mocked(deletePlace).mockResolvedValue({
    status: "version_conflict",
    currentVersion: 3,
  });
  expect(await deletePlaceAction({ ...deletion, version: 2 })).toMatchObject({
    status: "refused",
    now: { name: "Dach neu", version: 3, preview: { seen } },
  });
});

it("refuses without a session, a place or the right, and what is no place", async () => {
  const refused = { status: "refused" };
  vi.mocked(deletePlace).mockResolvedValueOnce({ status: "forbidden" });
  expect(await deletePlaceAction(deletion)).toMatchObject(refused);
  vi.mocked(previewPlaceDeletion).mockResolvedValue({ status: "forbidden" });
  expect(await previewPlaceDeletionAction(place)).toMatchObject(refused);
  vi.mocked(deletePlace).mockClear();
  vi.mocked(getProject).mockResolvedValueOnce(null);
  expect(await deletePlaceAction(deletion)).toMatchObject(refused);
  expect(
    await deletePlaceAction({ ...deletion, kind: "personal" as "project" }),
  ).toMatchObject(refused);
  vi.mocked(getSessionActor).mockResolvedValue(null);
  expect(await deletePlaceAction(deletion)).toMatchObject(refused);
  expect(await previewPlaceDeletionAction(place)).toMatchObject(refused);
  const { version } = deletion;
  expect(await restorePlaceAction({ ...place, version })).toMatchObject({
    ok: false,
  });
  expect(deletePlace).not.toHaveBeenCalled();
  expect(restorePlace).not.toHaveBeenCalled();
});

it("shows what is in the place", async () => {
  expect(await previewPlaceDeletionAction(place)).toEqual({
    status: "ok",
    contents,
    shownOn: null,
    guestLinks: 2,
    until: null,
    seen,
  });
});

it("takes a deletion back, once", async () => {
  vi.mocked(restorePlace)
    .mockResolvedValueOnce({
      status: "restored",
      place: { ...place, name: "Dach neu", version: 3 },
    })
    .mockResolvedValueOnce({ status: "not_found" });
  const input = { ...place, version: 3 };
  expect(await restorePlaceAction(input)).toMatchObject({ ok: true });
  expect(await restorePlaceAction(input)).toMatchObject({ ok: false });
  expect(restorePlace).toHaveBeenCalledWith("project", actor, id, 3);
});
