// @vitest-environment happy-dom
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTENT_ID } from "../content-id";
import {
  findItem,
  findPage,
  keepItem,
  keepPage,
  keptPages,
  MAX_ELEMENTS,
  MAX_PAGES,
  useForgetPages,
} from "./kept-pages";

const uuid = (n: number) =>
  `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;
const W = uuid(0);
const project = (n: number) => `/workspaces/${W}/projekte/${uuid(n)}`;

type Listener = {
  changed: (change: object) => void;
  missed: () => void;
  connection: (connection: string) => void;
};
const stream = vi.hoisted(() => ({
  isConnected: true,
  listener: null as unknown as Listener,
}));
vi.mock("../follow-changes", async (original) => ({
  ...(await original<object>()),
  isStreamConnected: () => stream.isConnected,
  joinStream(_: string, listener: Listener) {
    stream.listener = listener;
    return () => {};
  },
}));

const show = (html: string) =>
  (document.body.innerHTML = `<div id="${CONTENT_ID}"><main>${html}</main></div>`);
function visit(address: string, html = "<p>Content</p>") {
  show(html);
  keepPage(address, null);
}
const isKept = (address: string) => findPage(address) !== undefined;

let unmount: () => void;
beforeEach(() => {
  stream.isConnected = true;
  ({ unmount } = renderHook(() => useForgetPages("me", W)));
});
afterEach(() => {
  unmount();
  // The next page is not the one of a loss any more.
  visit("/konto");
  vi.useRealTimers();
});

it("keeps a copy that neither loads anything nor is found in place of the page", () => {
  visit(
    project(1),
    `<p id="a">Text</p><input type="radio" name="b" checked><video src="/x"></video><dialog open>Open</dialog><svg><g id="c"></g></svg>`,
  );
  const { content } = findPage(project(1))!;
  expect(content.textContent).toBe("Text");
  expect(content.querySelector("p[id], [name], video[src], dialog")).toBeNull();
  expect(content.querySelector("#c")).not.toBeNull();
});

it("keeps only what is allowed", () => {
  for (const path of [
    `/workspaces/${W}/einsicht/${uuid(1)}/seiten/${uuid(2)}`,
    `/workspaces/${W}/geteilt/${uuid(1)}`,
    `/workspaces/${W}/einstellungen`,
    `${project(1)}/einstellungen/personen`,
    `${project(1)}/boards/${uuid(2)}`,
    `/workspaces/${W}/chat`,
    "/suche?q=a",
    "/wissen",
    "/konto",
  ]) {
    visit(path);
    expect.soft(isKept(path), path).toBe(false);
  }
});

it("finds a page by what led to it", () => {
  const table = `/workspaces/${W}/bases/${uuid(1)}/tabellen/${uuid(2)}`;
  show("<p>Table</p>");
  keepPage(table, `/workspaces/${W}/bases/${uuid(1)}`);
  expect(findPage(`/workspaces/${W}/bases/${uuid(1)}`)?.address).toBe(table);
});

it("is limited in number, size and age", () => {
  vi.useFakeTimers();
  for (let n = 1; n <= MAX_PAGES + 1; n++) visit(project(n));
  expect(keptPages()).toHaveLength(MAX_PAGES);
  expect(isKept(project(1))).toBe(false);
  expect(isKept(project(2))).toBe(true);

  for (let n = 30; n < 36; n++) {
    visit(project(n), "<i></i>".repeat(MAX_ELEMENTS));
  }
  expect(keptPages()).toHaveLength(5);
  visit(project(40), "<i></i>".repeat(MAX_ELEMENTS + 1));
  expect(isKept(project(40))).toBe(false);

  vi.advanceTimersByTime(31 * 60_000);
  expect(isKept(project(35))).toBe(false);
});

describe("forgetting", () => {
  beforeEach(() => {
    visit(project(1));
    visit(`${project(2)}?darstellung=kanban`);
    visit(`/workspaces/${W}/aufgaben`);
  });

  it("drops everything with a loss, and does not take the shown page after it", () => {
    stream.listener.changed({ kind: "access_lost", type: "page", id: "x" });
    expect(keptPages()).toEqual([]);
    visit(project(1));
    expect(keptPages()).toEqual([]);
    visit(project(2));
    expect(isKept(project(2))).toBe(true);
  });

  it("drops what may list something that was deleted", () => {
    const change = { type: "task", id: "x", projectId: uuid(1) };
    stream.listener.changed({ ...change, kind: "upsert" });
    expect(keptPages()).toHaveLength(3);
    stream.listener.changed({ ...change, kind: "delete" });
    expect(keptPages().map(({ address }) => address)).toEqual([
      `${project(2)}?darstellung=kanban`,
    ]);
  });

  it("drops a task with its deletion in any of its projects, and with another way to show tasks", () => {
    const task = (n: number) => `${project(3)}/aufgaben/${uuid(n)}`;
    const open = (n: number, shape: string) => {
      document.body.innerHTML = `<div id="${CONTENT_ID}"><main></main><dialog data-open-as="${shape}">Task</dialog></div>`;
      keepItem(task(n));
    };
    open(7, "side");
    open(8, "side");
    stream.listener.changed({
      kind: "delete",
      type: "task",
      id: uuid(7),
      projectId: uuid(9),
    });
    expect(isKept(task(7))).toBe(false);
    expect(isKept(task(8))).toBe(true);
    open(7, "popup");
    expect(isKept(task(8))).toBe(false);
    expect(isKept(project(1))).toBe(true);
  });

  it("shows nothing while the tab does not hear of losses, and nothing after the session", () => {
    stream.isConnected = false;
    expect(isKept(project(1))).toBe(false);
    stream.isConnected = true;
    expect(isKept(project(1))).toBe(true);
    stream.listener.connection("signed_out");
    expect(keptPages()).toEqual([]);
    visit(project(1));
    visit(project(2));
    expect(isKept(project(2))).toBe(false);
  });

  it.each([
    ["qatlas-one-signed-out", "me"],
    ["qatlas-one-shown-account", "somebody else"],
  ])("hears on %s of another tab", async (name, account) => {
    const other = new BroadcastChannel(name);
    other.postMessage(name.endsWith("out") ? "somebody else" : "me");
    await new Promise((done) => setTimeout(done, 20));
    expect(keptPages()).toHaveLength(3);
    other.postMessage(account);
    await vi.waitFor(() => expect(keptPages()).toEqual([]));
    other.close();
  });

  it("shows no task of a workspace whose losses it does not hear", () => {
    const other = (id: string) =>
      `/workspaces/${id}/projekte/${uuid(1)}/aufgaben/${uuid(2)}`;
    for (const id of [W, uuid(9)]) {
      show('<dialog open data-open-as="side">Task</dialog>');
      keepItem(other(id));
    }
    expect(findItem(other(W))).toBeDefined();
    expect(findItem(other(uuid(9)))).toBeUndefined();
  });

  it("drops everything when the document is left", () => {
    window.dispatchEvent(new Event("pagehide"));
    expect(keptPages()).toEqual([]);
  });
});
