import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getPublicSite = vi.fn();
const getPublicDownload = vi.fn();
vi.mock("@/lib/shares/public", () => ({ getPublicSite, getPublicDownload }));
const getDomainLink = vi.fn();
vi.mock("@/lib/shares/domain-serving", () => ({ getDomainLink }));
const { PublicPage, publicMetadata } = await import("./[token]/public-page");
const { GET } = await import("./[token]/[seite]/dateien/[dateiId]/route");
const { domainPage } = await import("../eigene-domain/[host]/address");
const domainFile =
  await import("../eigene-domain/[host]/dateien/[seite]/[dateiId]/route");

const address = { token: "abc", pageId: null };
const page = (id: string, title: string, depth: number) => ({
  id,
  title,
  depth,
  parentId: null,
  symbol: null,
});

beforeEach(() => void getPublicSite.mockReset());

it("shows the pages around the one that is open", async () => {
  getPublicSite.mockResolvedValue({
    name: "Hilfe",
    pages: [page("1", "Start", 0), page("2", "Bruch", 1)],
    page: {
      id: "2",
      title: "Bruch",
      body: { status: "ok", html: "<p>Text</p>", headings: [] },
    },
  });
  const html = renderToStaticMarkup(await PublicPage(address));
  expect(html).toMatch(/<a href="\/s\/abc\/1"(?![^>]*aria-current)[^>]*>/);
  expect(html).toMatch(/<a href="\/s\/abc\/2" aria-current="page"/);
  // The last page leads nowhere further.
  expect(html).not.toContain("Weiter:");
  expect(html).toContain('<div class="page-content"><p>Text</p></div>');
  expect(await publicMetadata(address)).toEqual({ title: "Bruch" });
});

it("is headed by the shared page and leads on to the next", async () => {
  getPublicSite.mockResolvedValue({
    name: null,
    pages: [
      {
        ...page("1", "Start", 0),
        symbol: { icon: null, color: null, imageId: "9" },
      },
      page("2", "Bruch", 1),
    ],
    page: { id: "1", title: "Start", body: { status: "busy" } },
  });
  const html = renderToStaticMarkup(await PublicPage(address));
  expect(html).toMatch(/<header[^>]*><img src="\/s\/abc\/symbole\/9"/);
  expect(html).toMatch(/<p[^>]*>Start<\/p>/);
  expect(html).toContain("Weiter: Bruch");
});

it("tells nothing of what is not public", async () => {
  getPublicSite.mockResolvedValue(null);
  await expect(PublicPage(address)).rejects.toThrow(
    "NEXT_HTTP_ERROR_FALLBACK;404",
  );
  expect(await publicMetadata(address)).toEqual({
    title: "Diese Seite ist nicht verfügbar",
  });
});

it("lets search engines list a file only with its share", async () => {
  const params = Promise.resolve({ token: "abc", seite: "1", dateiId: "2" });
  const ask = async (searchable: boolean | null) => {
    getPublicDownload.mockResolvedValue(
      searchable === null
        ? null
        : {
            name: "a.txt",
            contentType: "text/plain",
            size: 0,
            sha256: "0",
            searchable,
            open: async () => [],
          },
    );
    const { status, headers } = await GET(new Request("http://app.test/"), {
      params,
    });
    return [status, headers.get("x-robots-tag")];
  };
  expect(await ask(true)).toEqual([200, null]);
  expect(await ask(false)).toEqual([200, "noindex, nofollow"]);
  expect(await ask(null)).toEqual([404, "noindex, nofollow"]);
});

describe("on the domain of a teamspace", () => {
  const TOKEN = "t".repeat(32);
  const id = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
  const path = `bruch-${id.replaceAll("-", "")}`;
  const site = (title: string) => ({
    name: "Hilfe",
    pages: [
      {
        ...page(id, title, 0),
        symbol: { icon: null, color: null, imageId: "9" },
      },
      page("2-2", "Ende", 0),
    ],
    page: { id, title, body: { status: "ok", html: "", headings: [] } },
  });
  beforeEach(() => void getDomainLink.mockReset().mockResolvedValue(TOKEN));

  it("leads on without a word about the link", async () => {
    getPublicSite.mockResolvedValue(site("Bruch"));
    for (const segment of [undefined, path]) {
      const asked = await domainPage("docs.test", segment);
      const html = renderToStaticMarkup(await PublicPage(asked));
      expect(getPublicSite).toHaveBeenLastCalledWith(
        TOKEN,
        segment ? id : null,
        true,
      );
      expect(html).toContain(`<a href="/${path}" aria-current="page"`);
      expect(html).toContain('<img src="/symbole/9"');
      expect(html).toContain('<a href="/ende-22"');
      expect(html).not.toMatch(new RegExp(`${TOKEN}|/s/`));
      expect(await publicMetadata(asked)).toEqual({ title: "Bruch" });
    }
  });

  it("sends an old title on to the right one", async () => {
    getPublicSite.mockResolvedValue(site("Neu //fremd.test"));
    const asked = PublicPage(await domainPage("docs.test", path));
    await expect(asked).rejects.toMatchObject({
      digest: expect.stringContaining(
        `;/neu-fremd-test-${id.replaceAll("-", "")};307;`,
      ),
    });
  });

  it("asks for nothing without a link or behind another address", async () => {
    expect(await domainPage("docs.test", "konto")).toMatchObject({
      pageId: "",
    });
    getDomainLink.mockResolvedValue(null);
    expect(await domainPage("docs.test", path)).toMatchObject({ token: "" });
    getPublicDownload.mockReset().mockResolvedValue(null);
    const params = Promise.resolve({
      host: "docs.test",
      seite: id,
      dateiId: id,
    });
    const answer = await domainFile.GET(new Request("http://x/"), { params });
    expect(answer.status).toBe(404);
    expect(getPublicDownload).toHaveBeenCalledWith("", id, id);
  });
});
