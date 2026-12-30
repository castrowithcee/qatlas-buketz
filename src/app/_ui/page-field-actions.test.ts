import { beforeEach, expect, it, vi } from "vitest";
import { createField, createOption, listPageFields } from "@/lib/fields";
import { changePage, getPageView } from "@/lib/pages";
import {
  createPageFieldAction,
  savePageFieldAction,
} from "./page-field-actions";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth/access", () => ({ getSessionActor: async () => ({}) }));
vi.mock("@/lib/pages", () => ({
  changePage: vi.fn(),
  getPageView: vi.fn(),
  getPageCreation: async () => ({ workspaceId: "w" }),
}));
vi.mock("@/lib/fields", async () => ({
  ...(await vi.importActual<object>("@/lib/fields")),
  createField: vi.fn(),
  createOption: vi.fn(),
  listPageFields: vi.fn(),
}));

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const at = { place: { kind: "project" as const, id: id(9) }, pageId: id(8) };
const save = (value: string[], base: string[]) =>
  savePageFieldAction({ ...at, fieldId: id(1), value, base });
const offered = (type: string, selectable = true) =>
  vi.mocked(listPageFields).mockResolvedValue({
    items: [{ id: id(1), name: "Etat", type, selectable }],
    next: null,
  } as never);
const stored = (value: unknown, version = 8) =>
  vi.mocked(getPageView).mockResolvedValue({
    customFields: value === null ? {} : { [id(1)]: value },
    version,
  } as never);

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(changePage).mockImplementation(
    async (_, __, { customFields }) =>
      ({ status: "changed", page: { customFields, version: 9 } }) as never,
  );
});

it("stores the texts as a value of the type of the field, and none as nothing", async () => {
  offered("number");
  stored(7);
  expect(await save(["12.50"], ["7"])).toEqual({
    status: "saved",
    value: ["12.5"],
    version: 9,
  });
  expect(changePage).toHaveBeenCalledWith({}, id(8), {
    version: 8,
    customFields: { [id(1)]: 12.5 },
  });
  expect(await save([], ["7"])).toMatchObject({ value: [] });
});

it("takes several options for the same whatever their order", async () => {
  offered("multi_select");
  stored([id(3), id(2)]);
  expect(await save([id(4), id(3)], [id(2), id(3)])).toMatchObject({
    status: "saved",
    value: [id(3), id(4)],
  });
});

it("tells what somebody else has made of the same value", async () => {
  offered("text");
  stored("Mira");
  expect(await save(["Jan"], [])).toMatchObject({
    status: "refused",
    message: expect.stringContaining("„Etat“ inzwischen geändert"),
    current: ["Mira"],
  });
  expect(changePage).not.toHaveBeenCalled();
});

it("goes on when others changed something else at the same moment", async () => {
  offered("text");
  stored(null);
  vi.mocked(changePage).mockImplementationOnce(async () => {
    stored(null, 9);
    return { status: "version_conflict", currentVersion: 9 } as never;
  });
  expect(await save(["Jan"], [])).toMatchObject({ status: "saved" });
  expect(changePage).toHaveBeenLastCalledWith(
    {},
    id(8),
    expect.objectContaining({ version: 9 }),
  );
});

it("says why a value is not taken", async () => {
  stored(null);
  vi.mocked(changePage).mockResolvedValue({ status: "invalid" } as never);
  offered("number");
  expect(await save(["x"], [])).toMatchObject({
    message: expect.stringContaining("keine Zahl"),
  });
  offered("number", false);
  expect(await save(["1"], [])).toMatchObject({
    message: expect.stringContaining("nur noch entfernen"),
  });
  vi.mocked(listPageFields).mockResolvedValue({ items: [], next: null });
  expect(await save(["1"], [])).toMatchObject({
    message: expect.stringContaining("gibt es nicht mehr"),
  });
});

it("defines a field with its options, without a value", async () => {
  offered("single_select");
  vi.mocked(createField).mockResolvedValue({
    status: "created",
    field: { id: id(1), name: "Etat" },
  } as never);
  vi.mocked(createOption).mockResolvedValue({ status: "created" } as never);
  const create = (more: object) =>
    createPageFieldAction({
      ...{ ...at, name: "Stand", type: "single_select" },
      ...{ options: ["Offen", " ", "Offen ", "Fertig"], scope: "project" },
      ...more,
    });
  expect(await create({})).toEqual({
    status: "created",
    field: expect.objectContaining({ id: id(1) }),
  });
  expect(createField).toHaveBeenCalledWith({}, "w", {
    ...{ name: "Stand", type: "single_select", projectId: id(9) },
  });
  expect(
    vi.mocked(createOption).mock.calls.map(([, , , option]) => option),
  ).toEqual([
    { name: "Offen", color: "red" },
    { name: "Fertig", color: "orange" },
  ]);
  await create({ scope: "workspace", type: "text" });
  expect(createField).toHaveBeenLastCalledWith(
    {},
    "w",
    expect.objectContaining({ projectId: null }),
  );
  expect(createOption).toHaveBeenCalledTimes(2);

  vi.mocked(createField).mockClear();
  for (const wrong of [
    { options: [" "] },
    { options: ["x".repeat(101)] },
    { place: { kind: "teamspace", id: id(9) } },
  ]) {
    expect(await create(wrong)).toMatchObject({ status: "refused" });
  }
  expect(createField).not.toHaveBeenCalled();
});
