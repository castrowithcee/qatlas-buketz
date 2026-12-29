// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { pageToHtml, type HtmlOptions, type LinkCard } from "./html";

const href = "https://example.org/a";
const base =
  "/api/v1/workspaces/11111111-1111-4111-8111-111111111111/link-previews/22222222-2222-4222-8222-222222222222";
const preview: LinkCard = {
  title: "<b>Titel</b>",
  description: "Beschreibung",
  siteName: "Seite",
  image: `${base}/image`,
  icon: `${base}/icon`,
};
const id = "abcdefab-cdef-4abc-8def-abcdefabcdef";

function render(content: unknown[], options: HtmlOptions = {}) {
  const root = document.createElement("div");
  root.innerHTML = pageToHtml({ type: "doc", content }, options);
  return root;
}
const chip = (attrs: object) => ({
  type: "paragraph",
  content: [{ type: "weblink", attrs }],
});
const card = (attrs: object) => ({ type: "bookmark", attrs });

describe("foreign chips and cards", () => {
  const options: HtmlOptions = { previews: () => preview };

  it("shows the stored preview, its text as text", () => {
    const root = render([card({ href }), chip({ href })], options);
    const bookmark = root.querySelector("[data-block=bookmark]")!;
    expect(bookmark.querySelector("b")).toBeNull();
    expect(bookmark.textContent).toContain("<b>Titel</b>");
    expect(bookmark.textContent).toContain("Beschreibung");
    expect(bookmark.textContent).toContain("Seite · example.org");
    expect(
      [...bookmark.querySelectorAll("img")].map((it) => it.getAttribute("src")),
    ).toEqual([preview.image, preview.icon]);
    const link = root.querySelector("a[data-kind=web]")!;
    expect(link.getAttribute("title")).toBe("example.org");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.querySelector("img")!.getAttribute("src")).toBe(preview.icon);
  });

  it("shows the address without a preview and the host next to a given title", () => {
    const root = render([card({ href }), chip({ href, title: "Bank" })]);
    expect(root.querySelector("[data-part=title]")!.textContent).toBe(href);
    expect(root.querySelector("[data-part=site]")!.textContent).toBe(
      "example.org",
    );
    const link = root.querySelector("a[data-kind=web]")!;
    expect(link.textContent).toBe("Bank");
    expect(link.getAttribute("title")).toBe("example.org");
  });

  it("takes pictures only from this instance", () => {
    const root = render([card({ href })], {
      previews: () => ({ ...preview, image: href, icon: "data:image/png," }),
    });
    expect(root.querySelector("img[src]")).toBeNull();
  });
});

describe("cards of objects of the instance", () => {
  const options: HtmlOptions = {
    titles: () => "Planen",
    href: () => `/workspaces/x/projekte/y/aufgaben/${id}`,
    places: () => "Büro",
    statuses: () => "Offen",
  };

  it("shows title, place and the status of a task", () => {
    const root = render([card({ kind: "task", target: id })], options);
    expect(root.querySelector("a")!.textContent).toBe("Planen");
    expect(root.querySelector("a")!.getAttribute("target")).toBeNull();
    expect(root.querySelector("[data-part=site]")!.textContent).toBe(
      "Büro · Offen",
    );
  });

  it("shows the status as a label with its colour and sign", () => {
    const root = render([card({ kind: "task", target: id })], {
      ...options,
      statusLooks: () => ({ statusColor: "green", statusMark: "done" }),
    });
    const status = root.querySelector("[data-status]")!;
    expect(status.getAttribute("data-status")).toBe("green");
    expect(status.getAttribute("data-mark")).toBe("done");
  });

  it("says nothing about a hidden target", () => {
    const root = render([card({ kind: "task", target: id })], {
      ...options,
      titles: () => undefined,
    });
    expect(root.textContent).toBe("Keine Berechtigung");
    expect(root.querySelector("a")).toBeNull();
    expect(root.innerHTML).not.toContain(id);
  });
});
