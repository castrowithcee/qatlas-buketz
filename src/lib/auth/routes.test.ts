import { describe, expect, it } from "vitest";
import {
  appAddressIn,
  appAddressPath,
  appIconPath,
  appManifestPath,
  appSignInPicturePath,
  appSignInRoute,
  baseAppEditorPath,
  baseAppPagePath,
  baseAppPath,
  baseAppSeenAsPath,
  boardPath,
  calendarFeedPath,
  classifyPath,
  isCalendarFeedRoute,
  domainRoutePath,
  guestBoardPath,
  guestImagePath,
  guestImagesPath,
  guestJoinPath,
  guestLinkPath,
  guestSessionPath,
  isAppSignInRoute,
  isPublicAppRoute,
  editLinkPath,
  isPublicFormPath,
  publicAppDataPath,
  readEditLink,
  publicAppRoute,
  isDomainRoute,
  isGuestRoute,
  isPublicContentPath,
  passwordPath,
  placeBoardsPath,
  publicAddresses,
  publicFilePath,
  publicSharePath,
  publicSymbolPath,
  readDomainPath,
  readPublicSharePath,
  signInPathFor,
} from "@/lib/auth/routes";

describe("classifyPath", () => {
  it("leaves sign-in, reset, invitation, licenses, health and auth endpoints public", () => {
    for (const path of [
      "/anmelden",
      "/anmelden/schutz",
      "/passwort-vergessen",
      "/passwort-neu",
      "/einladung/abc",
      "/lizenzen",
      "/lizenzen/bibliotheken",
      "/api/health",
      "/api/auth/sign-in/email",
      "/manifest.webmanifest",
      "/apple-icon",
      "/icon/192",
      "/icon/512",
      "/icon/maskable",
      "/favicon.ico",
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-authorization-server",
      "/.well-known/oauth-authorization-server/mcp",
    ]) {
      expect(classifyPath(path), path).toBe("public");
    }
  });

  it("leaves /api/v1 to its handlers, and nothing that merely looks like it", () => {
    for (const path of ["/api/v1", "/api/v1/", "/api/v1/me", "/api/v1/a/b"]) {
      expect(classifyPath(path), path).toBe("api-v1");
    }
    for (const path of [
      "/api/v10",
      "/api/v1x/me",
      "/api/v2/me",
      "/api/V1/me",
    ]) {
      expect(classifyPath(path), path).toBe("api");
    }
    expect(classifyPath("/v1/api")).toBe("page");
  });

  it("leaves the MCP endpoint to its handler, and nothing around it", () => {
    expect(classifyPath("/mcp")).toBe("api-v1");
    for (const path of ["/mcp/", "/mcp/x", "/mcpx", "/MCP", "/x/mcp"]) {
      expect(classifyPath(path), path).toBe("page");
    }
  });

  it("keeps what is public by a link apart from both", () => {
    for (const path of ["/s/abc", "/s/abc/1", "/s/abc/1/dateien/2", "/s/"]) {
      expect(classifyPath(path), path).toBe("public-share");
    }
    for (const path of ["/s", "/S/abc", "/sx/abc", "/x/s/abc"]) {
      expect(classifyPath(path), path).toBe("page");
    }
  });

  it("lets the calendar of a subscription pass without a session", () => {
    expect(classifyPath(calendarFeedPath("abc"))).toBe("calendar-feed");
    expect(classifyPath("/kalender")).toBe("page");
    expect(classifyPath("/konto/kalender")).toBe("page");
    expect(isCalendarFeedRoute("/kalender/abc.ics")).toBe(true);
    expect(isCalendarFeedRoute("/kalender/abc/x")).toBe(false);
  });

  it("keeps guests of boards apart as well", () => {
    for (const path of ["/g/1", "/g/1/beitritt", "/g/1/x/y", "/g/"]) {
      expect(classifyPath(path), path).toBe("guest-board");
    }
    for (const path of ["/g", "/G/1", "/gx/1", "/x/g/1", "/api/g/1"]) {
      expect(classifyPath(path), path).not.toBe("guest-board");
    }
    for (const path of [
      guestJoinPath("1"),
      guestSessionPath("1"),
      guestImagesPath("1"),
      guestImagePath("1", "2"),
    ]) {
      expect(isGuestRoute(path), path).toBe(true);
    }
    for (const path of ["/g/1", "/g/1/x", "/g/1/beitritt/x", "/g/1/2/bilder"]) {
      expect(isGuestRoute(path), path).toBe(false);
    }
  });

  it("protects everything else, by default", () => {
    expect(classifyPath("/")).toBe("page");
    expect(classifyPath("/admin")).toBe("page");
    expect(classifyPath("/anmelden/weiter")).toBe("page");
    expect(classifyPath("/lizenzen/weiter")).toBe("page");
    expect(classifyPath("/lizenzen/bibliotheken/x")).toBe("page");
    expect(classifyPath("/einladung")).toBe("page");
    expect(classifyPath("/api/healthz")).toBe("api");
    expect(classifyPath("/api/health/details")).toBe("api");
    expect(classifyPath("/api/authx")).toBe("api");
    expect(classifyPath("/api/projects")).toBe("api");
    expect(classifyPath("/icon")).toBe("page");
    expect(classifyPath("/icon/1")).toBe("page");
    expect(classifyPath("/icon/192/x")).toBe("page");
    expect(classifyPath("/manifest.webmanifest/x")).toBe("page");
    expect(classifyPath("/verbinden")).toBe("page");
    expect(classifyPath("/.well-known/oauth-protected-resource/x")).toBe(
      "page",
    );
    expect(classifyPath("/.well-known/openid-configuration")).toBe("page");
  });
});

describe("boardPath", () => {
  it("puts a board below the boards of its place", () => {
    for (const [kind, place] of [
      ["project", "/workspaces/w/projekte/o"],
      ["teamspace", "/workspaces/w/wissen/o"],
      ["personal", "/workspaces/w/persoenlich/o"],
    ] as const) {
      expect(placeBoardsPath("w", { kind, id: "o" })).toBe(`${place}/boards`);
      expect(boardPath("w", { kind, id: "o" }, "b")).toBe(`${place}/boards/b`);
    }
    expect(placeBoardsPath("w", null)).toBe("/workspaces/w/boards");
    expect(boardPath("w", null, "b")).toBe("/workspaces/w/boards/b");
  });
});

it("keeps the secret of a guest link away from the server", () => {
  const link = new URL(guestLinkPath("1", "geheim"), "https://qatlas-one.test");
  expect(link.pathname).toBe(guestBoardPath("1"));
  expect(link.hash).toBe("#geheim");
  expect(link.search).toBe("");
});

describe("the addresses of a public share", () => {
  it("are read as they were made", () => {
    expect(readPublicSharePath(publicSharePath("abc"))).toEqual({
      token: "abc",
      pageId: null,
    });
    expect(readPublicSharePath(publicSharePath("abc", "1"))).toEqual({
      token: "abc",
      pageId: "1",
    });
    for (const path of [
      publicFilePath("abc", "1", "2"),
      publicSymbolPath("abc", "2"),
    ]) {
      expect(isPublicContentPath(path), path).toBe(true);
      expect(readPublicSharePath(path), path).toBeNull();
    }
    for (const path of ["/s/abc", "/s/abc/1", "/s/abc/symbole", "/s/a/b/c/d"]) {
      expect(isPublicContentPath(path), path).toBe(false);
    }
  });
});

describe("the addresses of a public share", () => {
  const TOKEN = "t".repeat(32);
  const id = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
  const hex = "0b0c9a526f0e4f0a8f5b3f1c2a7d9e10";
  const onDomain = publicAddresses(TOKEN, true);

  it("are those of the link on the instance", () => {
    const addresses = publicAddresses(TOKEN, false);
    expect(addresses.page({ id, title: "Hilfe" })).toBe(
      publicSharePath(TOKEN, id),
    );
    expect(addresses.file(id, "f")).toBe(publicFilePath(TOKEN, id, "f"));
    expect(addresses.symbol("b")).toBe(publicSymbolPath(TOKEN, "b"));
  });

  it("are read by people on a domain and do not tell the link", () => {
    for (const [title, slug] of [
      ["Erste Hilfe", "erste-hilfe-"],
      ["  Öfen & Größe: Übersicht! ", "oefen-groesse-uebersicht-"],
      ["O\u0308l", "oel-"],
      ["Café Noël", "cafe-noel-"],
      ["a/../b?c#d%2F//e", "a-b-c-d-2f-e-"],
      [`${"a".repeat(59)} b`, `${"a".repeat(59)}-`],
      ["日本", ""],
      ["", ""],
    ] as const) {
      const path = onDomain.page({ id, title });
      expect(path, title).toBe(`/${slug}${hex}`);
      expect(readDomainPath(path), title).toEqual({ kind: "page", pageId: id });
    }
    for (const path of [onDomain.file(id, id), onDomain.symbol(id)]) {
      expect(readDomainPath(path)).toEqual({ kind: "content" });
      expect(path).not.toContain(TOKEN);
    }
  });

  it("are all that there is on a domain", () => {
    expect(readDomainPath("/")).toEqual({ kind: "page", pageId: null });
    // An old title and another spelling still tell the page.
    expect(readDomainPath(`/Alter-Titel-${hex.toUpperCase()}`)).toEqual({
      kind: "page",
      pageId: id,
    });
    for (const path of [
      "",
      `/${id}`,
      `/${hex}0`,
      `/${hex}/`,
      `/x/${hex}`,
      `/a.b-${hex}`,
      `/a%2f${hex}`,
      `/${hex}\n`,
      `/dateien/${id}`,
      `/dateien/${id}/${id}/x`,
      `/symbole/${id}/`,
      `/symbole/../${id}`,
      "/robots.txt/",
      "/icon/512",
      publicSharePath(TOKEN),
      domainRoutePath("docs.test", "/"),
    ]) {
      expect(readDomainPath(path), path).toBeNull();
    }
  });

  it("have a route behind them that is none of the instance", () => {
    expect(domainRoutePath("docs.test", "/")).toBe("/eigene-domain/docs.test");
    expect(domainRoutePath("docs.test", `/${hex}`)).toBe(
      `/eigene-domain/docs.test/${hex}`,
    );
    expect(isDomainRoute(domainRoutePath("docs.test", "/"))).toBe(true);
    expect(isDomainRoute("/s/eigene-domain/x")).toBe(false);
  });
});

describe("the address of an app", () => {
  const id = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
  const page = "a1b2c3d4e5f6";

  it("shows what a device needs of it to everybody, and nothing else", () => {
    for (const path of [
      appManifestPath("lager"),
      appSignInPicturePath("lager"),
      appIconPath("lager", "192"),
      appIconPath(id, "maskable"),
    ]) {
      expect(classifyPath(path), path).toBe("app-look");
      expect(appSignInRoute(path), path).not.toBe(path);
    }
    for (const path of [
      "/a",
      appAddressPath("lager"),
      appAddressPath("lager", page),
      "/a/lager/symbol",
      "/a/lager/symbol/192/x",
      "/a/lager/x/manifest.webmanifest",
      "/a/manifest.webmanifest",
      "/x/a/lager/manifest.webmanifest",
    ]) {
      expect(classifyPath(path), path).toBe("page");
    }
  });

  it("has its sign-in in the same place, whatever stands there", () => {
    for (const [path, route] of [
      ["/a/lager", "/app-anmeldung/lager"],
      [`/a/lager/${page}`, `/app-anmeldung/lager/${page}`],
      ["/a/%2F%2Fevil.test", "/app-anmeldung/%2F%2Fevil.test"],
      ["/a", null],
      ["/a/", null],
      ["/a/lager/x/y", null],
      ["/ab/lager", null],
      ["/workspaces/w/a/lager", null],
    ] as const) {
      expect(appSignInRoute(path), path).toBe(route);
    }
    expect(isAppSignInRoute("/app-anmeldung")).toBe(true);
    expect(isAppSignInRoute("/app-anmeldung/lager")).toBe(true);
    expect(isAppSignInRoute("/app-anmeldungen")).toBe(false);
  });

  it("has what everybody gets of it there as well, and what that loads elsewhere", () => {
    for (const [path, address, route] of [
      ["/a/lager", "lager", "/app-oeffentlich/lager"],
      [`/a/lager/${page}`, "lager", `/app-oeffentlich/lager/${page}`],
      ["/a/%2F%2Fx", "%2F%2Fx", "/app-oeffentlich/%2F%2Fx"],
      ["/a", null, null],
      ["/a/lager/x/y", null, null],
      ["/ab/lager", null, null],
    ] as const) {
      expect(appAddressIn(path), path).toBe(address);
      expect(publicAppRoute(path), path).toBe(route);
    }
    expect(isPublicAppRoute("/app-oeffentlich")).toBe(true);
    expect(isPublicAppRoute("/app-oeffentlich/lager")).toBe(true);
    expect(isPublicAppRoute("/app-oeffentliches")).toBe(false);
    const data = `${publicAppDataPath(id)}/pages/${page}/entries`;
    expect(classifyPath(data)).toBe("public-app-data");
    for (const path of ["/app-daten", "/x/app-daten/y", "/a/app-daten/x"]) {
      expect(classifyPath(path), path).toBe("page");
    }
  });

  it("has a link to change what was sent, whose secret no server gets", () => {
    const place = { pageId: page, blockId: "bbbbbbbbbbbb" };
    const link = new URL(
      editLinkPath("lager", place, "a-b_c"),
      "http://a.test",
    );
    expect(link.pathname + link.search).toBe(`/a/lager/${page}`);
    expect(readEditLink(link.hash)).toEqual({
      ...{ blockId: "bbbbbbbbbbbb", secret: "a-b_c" },
    });
    // What is missing is told to whoever has opened it, and not passed over.
    expect(readEditLink("#angaben=bbb")).toEqual({
      blockId: "bbb",
      secret: "",
    });
    for (const other of ["", "#", "#block-x", "#angaben"]) {
      expect(readEditLink(other), other).toBeNull();
    }
    const at = `${publicAppDataPath(id)}/pages/p/blocks/b`;
    for (const [part, isTaken] of [
      ...([
        ["submissions", true] as const,
        ["own-entry", true] as const,
      ] as const),
      ...([
        ["own-entry/changes", true],
        ["own-entry/challenge", true],
      ] as const),
      ...([
        ["own-entry/x", false],
        ["challenge", true],
        ["challenge/x", false],
      ] as const),
    ]) {
      expect(isPublicFormPath(`${at}/${part}`), part).toBe(isTaken);
    }
  });

  it("takes the place of the former one also without a session", () => {
    expect(signInPathFor(baseAppPath("w", id))).toBe(appAddressPath(id));
    expect(signInPathFor(baseAppPagePath("w", id, page))).toBe(
      appAddressPath(id, page),
    );
    for (const path of [
      "/",
      "/konto",
      baseAppEditorPath("w", id),
      baseAppSeenAsPath("w", id, id),
      baseAppPath("w", "//evil.test"),
      baseAppPagePath("w", id, "//evil.test"),
      `${baseAppPath("w", id)}/entwurf`,
    ]) {
      expect(signInPathFor(path), path).toBe("/anmelden");
    }
  });

  it("goes along on the way to a new password", () => {
    expect(passwordPath("/passwort-neu", "lager")).toBe(
      "/passwort-neu?app=lager",
    );
    expect(passwordPath("/passwort-vergessen", null)).toBe(
      "/passwort-vergessen",
    );
  });

  it("does not exist on the domain of a teamspace", () => {
    for (const path of [
      "/a",
      appAddressPath("lager"),
      appAddressPath(id, page),
      appManifestPath("lager"),
      appIconPath("lager", "192"),
      "/app-anmeldung/lager",
      "/app-oeffentlich/lager",
      publicAppDataPath(id),
      `${publicAppDataPath(id)}/pages/${page}/entries`,
    ]) {
      expect(readDomainPath(path), path).toBeNull();
    }
  });
});
