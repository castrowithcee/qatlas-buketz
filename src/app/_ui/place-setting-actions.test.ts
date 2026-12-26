import { beforeEach, expect, it, vi } from "vitest";
import { getSessionActor } from "@/lib/auth/access";
import { changeProject, getProject, type Project } from "@/lib/projects";
import { changeTeamspace, getTeamspace } from "@/lib/teamspaces";
import { linksText } from "./link-text";
import { saveSettingAction } from "./place-setting-actions";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth/access", () => ({ getSessionActor: vi.fn() }));
vi.mock("@/lib/db", () => ({}));
vi.mock("@/lib/projects", async (original) => ({
  ...(await original<typeof import("@/lib/projects")>()),
  changeProject: vi.fn(),
  getProject: vi.fn(),
}));
vi.mock("@/lib/teamspaces", async (original) => ({
  ...(await original<typeof import("@/lib/teamspaces")>()),
  changeTeamspace: vi.fn(),
  getTeamspace: vi.fn(),
}));

const project = {
  name: "Alt",
  version: 3,
  description: "",
  webLinks: [{ url: "https://a.example", label: "A" }],
  sharing: "editors",
} as Project;
const send = (fields: Record<string, string>) => {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return saveSettingAction(null, form);
};

beforeEach(() => {
  vi.mocked(changeProject).mockReset();
  vi.mocked(getSessionActor).mockResolvedValue({ accountId: "a" });
  vi.mocked(getProject).mockResolvedValue(project);
});

it("changes one setting on the version it finds, again after another change", async () => {
  vi.mocked(changeProject)
    .mockResolvedValueOnce({ status: "version_conflict", currentVersion: 4 })
    .mockResolvedValueOnce({
      status: "changed",
      project: { ...project, name: "Neu", version: 5 },
    });
  vi.mocked(getProject)
    .mockResolvedValueOnce(project)
    .mockResolvedValueOnce({ ...project, version: 4 });
  expect(
    await send({ projectId: "p", setting: "name", value: "Neu", base: "Alt" }),
  ).toEqual({ status: "saved", value: "Neu", version: 5 });
  expect(vi.mocked(changeProject).mock.calls.map(([, , c]) => c)).toEqual([
    { name: "Neu", version: 3 },
    { name: "Neu", version: 4 },
  ]);
});

it("does not overwrite what somebody else stored in the same setting", async () => {
  expect(
    await send({
      projectId: "p",
      setting: "name",
      value: "Neu",
      base: "Uralt",
    }),
  ).toMatchObject({ status: "refused", entered: "Neu", current: "Alt" });
  expect(changeProject).not.toHaveBeenCalled();
});

it("refuses what no input offers, a lost place and a signed-out account", async () => {
  const refused = { status: "refused" };
  const entered = { projectId: "p", value: "x", base: "editors" };
  for (const setting of ["sharing", "none", "constructor"]) {
    expect(await send({ ...entered, setting })).toMatchObject(refused);
  }
  vi.mocked(getProject).mockResolvedValue(null);
  expect(await send({ ...entered, setting: "name" })).toMatchObject(refused);
  vi.mocked(getSessionActor).mockResolvedValue(null);
  expect(await send({ ...entered, setting: "name" })).toMatchObject(refused);
  expect(changeProject).not.toHaveBeenCalled();
});

it("adds a link that a browser sends without JavaScript", async () => {
  vi.mocked(changeProject).mockResolvedValue({ status: "changed", project });
  const base = linksText(project.webLinks);
  await send({
    projectId: "p",
    setting: "webLinks",
    value: base,
    base,
    linkLabel: "B",
    linkUrl: " https://b.example ",
  });
  expect(vi.mocked(changeProject).mock.calls[0]![2].webLinks).toEqual([
    { label: "A", url: "https://a.example" },
    { label: "B", url: "https://b.example" },
  ]);
});

it("changes a teamspace through its own operation", async () => {
  const teamspace = {
    version: 1,
    responsibleGroup: null,
  } as Awaited<ReturnType<typeof getTeamspace>>;
  vi.mocked(getTeamspace).mockResolvedValue(teamspace);
  vi.mocked(changeTeamspace).mockResolvedValue({ status: "last_manager" });
  expect(
    await send({
      teamspaceId: "t",
      setting: "responsibleGroupId",
      value: "g",
      base: "",
    }),
  ).toMatchObject({ status: "refused" });
  expect(changeTeamspace).toHaveBeenCalledWith({ accountId: "a" }, "t", {
    responsibleGroupId: "g",
    version: 1,
  });
});
