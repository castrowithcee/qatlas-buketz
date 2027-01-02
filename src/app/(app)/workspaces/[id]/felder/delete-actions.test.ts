import { beforeEach, expect, it, vi } from "vitest";
import {
  deleteField,
  previewFieldDeletion,
  restoreField,
  restoreOption,
} from "@/lib/fields";
import { deleteFieldAction, restoreFieldTrashAction } from "./delete-actions";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("@/app/_ui/field-actions", () => ({
  actor: async () => ({ accountId: "a" }),
  field: (form: FormData, name: string) => String(form.get(name) ?? ""),
  MESSAGES: { forbidden: "Dafür fehlt dir die Berechtigung." },
}));
vi.mock("@/lib/fields", () => ({
  deleteField: vi.fn(),
  deleteOption: vi.fn(),
  previewFieldDeletion: vi.fn(),
  previewOptionDeletion: vi.fn(),
  restoreField: vi.fn(),
  restoreOption: vi.fn(),
}));
vi.mock("./field-trash-data", () => ({}));

beforeEach(() => {
  vi.resetAllMocks();
});

const form = (key: string) => {
  const data = new FormData();
  data.set("workspaceId", "w");
  data.set("key", key);
  data.set("version", "3");
  return data;
};

it("deletes a used field only once confirmed", async () => {
  vi.mocked(previewFieldDeletion).mockResolvedValue({
    status: "ok",
    inUse: true,
  } as never);
  vi.mocked(deleteField).mockResolvedValue({
    status: "deleted",
    field: { version: 2 },
  } as never);
  expect(await deleteFieldAction("w", "f", 1, false)).toMatchObject({
    status: "used",
  });
  expect(deleteField).not.toHaveBeenCalled();
  expect(await deleteFieldAction("w", "f", 1, true)).toEqual({
    status: "deleted",
    version: 2,
  });
});

it("says why a field is not deleted", async () => {
  vi.mocked(previewFieldDeletion).mockResolvedValue({ status: "forbidden" });
  expect(await deleteFieldAction("w", "f", 1, false)).toMatchObject({
    status: "refused",
    message: "Dafür fehlt dir die Berechtigung.",
  });
});

it("restores a field or an option from the trash", async () => {
  vi.mocked(restoreField).mockResolvedValue({
    status: "restored",
    field: { name: "Ort" },
  } as never);
  vi.mocked(restoreOption).mockResolvedValue({ status: "not_found" } as never);
  expect(await restoreFieldTrashAction(null, form("field:f"))).toMatchObject({
    status: "restored",
    title: "Ort",
    gone: ["field:f"],
  });
  expect(restoreField).toHaveBeenCalledWith({ accountId: "a" }, "w", "f", {
    version: 3,
  });
  expect(await restoreFieldTrashAction(null, form("option:f:o"))).toMatchObject(
    { status: "refused", gone: ["option:f:o"] },
  );
  expect(restoreOption).toHaveBeenCalledWith(
    { accountId: "a" },
    "w",
    "f",
    "o",
    {
      version: 3,
    },
  );
});
