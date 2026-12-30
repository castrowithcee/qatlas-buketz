// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const reload = vi.fn();
let Page: () => React.JSX.Element;
beforeEach(async () => {
  // Each test is a document of its own.
  vi.resetModules();
  const { useOwnDocument } = await import("./own-document");
  Page = function Page() {
    return <p>{useOwnDocument() ? "ready" : "again"}</p>;
  };
  sessionStorage.clear();
  vi.stubGlobal("location", { pathname: "/schutz", reload });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  reload.mockReset();
});

async function loaded() {
  const container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderToString(<Page />);
  await act(async () => {
    render(<Page />, { container, hydrate: true });
  });
}

it("leaves a page as it is that was loaded, and all that follow in it", async () => {
  await loaded();
  expect(screen.getByText("ready")).toBeTruthy();
  cleanup();
  render(<Page />);
  expect(screen.getByText("ready")).toBeTruthy();
  expect(reload).not.toHaveBeenCalled();
});

it("loads a page once that a link has led to", async () => {
  render(<Page />);
  expect(screen.getByText("again")).toBeTruthy();
  expect(reload).toHaveBeenCalledOnce();
  await loaded();
  expect(reload).toHaveBeenCalledOnce();
  expect(sessionStorage).toHaveLength(0);
});

it("never loads it again and again", () => {
  sessionStorage.setItem("qatlas-one-own-document", "/schutz");
  render(<Page />);
  expect(screen.getByText("ready")).toBeTruthy();
  expect(reload).not.toHaveBeenCalled();
});
