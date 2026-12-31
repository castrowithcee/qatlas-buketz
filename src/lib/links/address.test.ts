import { describe, expect, it } from "vitest";
import {
  boardPath,
  fileFolderPath,
  filePath,
  pagePath,
  projectDocumentationPath,
  projectPath,
  projectSettingsPath,
  taskPath,
  teamspacePath,
} from "@/lib/auth/routes";
import {
  parseAnyAddress,
  parseInstanceAddress,
  parseOwnAddress,
} from "./address";

const instance = new URL("https://qatlas-one.example.com:8443");
const w = "11111111-1111-4111-8111-111111111111";
const p = "22222222-2222-4222-8222-222222222222";
const id = "abcdefab-cdef-4abc-8def-abcdefabcdef";
const at = (path: string) => `${instance.origin}${path}`;
const withUser = (href: string, name: string) =>
  Object.assign(new URL(href), { username: name }).href;
const parse = (href: string) => parseInstanceAddress(href, instance);

describe("addresses of the instance", () => {
  it("reads the forms of routes.ts, absolute or from the root", () => {
    const cases = [
      [taskPath(w, p, id), "task", id],
      [pagePath(w, { kind: "project", id: p }, id), "page", id],
      [pagePath(w, { kind: "teamspace", id: p }, id), "page", id],
      [boardPath(w, { kind: "project", id: p }, id), "board", id],
      [boardPath(w, { kind: "teamspace", id: p }, id), "board", id],
      [boardPath(w, { kind: "personal", id: p }, id), "board", id],
      [projectPath(w, p), "project", p],
      // Former addresses of board and table, which links in content still use.
      [`${projectPath(w, p)}/board`, "project", p],
      [`${projectPath(w, p)}/tabelle`, "project", p],
      [projectDocumentationPath(w, p), "project", p],
    ] as const;
    for (const [path, kind, object] of cases) {
      const expected = { kind, id: object };
      expect(parse(at(path)), path).toEqual(expected);
      expect(parse(path), path).toEqual(expected);
      expect(parse(at(`${path}/?a=1#b`)), path).toEqual(expected);
    }
    expect(parse(at(taskPath(w, p, id.toUpperCase())))?.id).toBe(id);
  });

  it("counts no other host, scheme or port and no other path", () => {
    const path = taskPath(w, p, id);
    for (const href of [
      `https://other.example.com:8443${path}`,
      `https://qatlas-one.example.com.evil.test:8443${path}`,
      `https://evil.test/https://qatlas-one.example.com:8443${path}`,
      `http://qatlas-one.example.com:8443${path}`,
      `https://qatlas-one.example.com${path}`,
      withUser(at(path), "someone"),
      withUser(`https://evil.test${path}`, instance.host),
      `//qatlas-one.example.com:8443${path}`,
      `//evil.test${path}`,
      path.slice(1),
      `.${path}`,
      `/\\evil.test${path}`,
      `mailto:${path}`,
      at(teamspacePath(w, p)),
      at(projectSettingsPath(w, p)),
      at(pagePath(w, { kind: "project", id: p }, "neu")),
      at(`${path}/x`),
      at(`/x${path}`),
    ]) {
      expect(parse(href), href).toBeNull();
    }
  });
});

describe("parseOwnAddress", () => {
  const own = (href: string) => parseOwnAddress(href, instance);

  it("reads teamspaces and files besides pages, tasks and projects", () => {
    expect(own(at(taskPath(w, p, id)))).toEqual({ kind: "task", id });
    expect(own(at(teamspacePath(w, id)))).toEqual({ kind: "teamspace", id });
    expect(own(`/api/v1/files/${id}/content`)).toEqual({ kind: "file", id });
    for (const place of [
      null,
      { kind: "project" as const, id: p },
      { kind: "teamspace" as const, id: p },
      { kind: "personal" as const, id: p },
      { kind: "base" as const, id: p },
    ]) {
      expect(own(filePath(w, place, id))).toEqual({ kind: "file", id });
      expect(own(fileFolderPath(w, place, id))).toBeNull();
    }
  });

  it("turns nothing else into a target", () => {
    for (const href of [
      `https://other.example.com${taskPath(w, p, id)}`,
      `http://qatlas-one.example.com:8443${teamspacePath(w, id)}`,
      `ftp://qatlas-one.example.com:8443${teamspacePath(w, id)}`,
      at(`/workspaces/${w}/wissen/neu`),
      at(projectSettingsPath(w, p)),
      // No reference names one.
      at(boardPath(w, { kind: "project", id: p }, id)),
      at(`/api/v1/files/${id}`),
    ]) {
      expect(own(href), href).toBeNull();
    }
  });
});

it("reads everything with an address for the links on a board", () => {
  const any = (href: string) => parseAnyAddress(href, instance);
  const place = { kind: "teamspace" as const, id: p };
  expect(any(at(boardPath(w, place, id)))).toEqual({ kind: "board", id });
  expect(any(at(teamspacePath(w, id)))).toEqual({ kind: "teamspace", id });
  expect(any(filePath(w, place, id))).toEqual({ kind: "file", id });
  expect(any(taskPath(w, p, id))).toEqual({ kind: "task", id });
  expect(any(`https://other.example.com${boardPath(w, place, id)}`)).toBeNull();
});
