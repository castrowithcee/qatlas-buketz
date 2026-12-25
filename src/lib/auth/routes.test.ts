import { describe, expect, it } from "vitest";
import {
  boardPath,
  classifyPath,
  guestBoardPath,
  guestImagePath,
  guestImagesPath,
  guestJoinPath,
  guestLinkPath,
  guestSessionPath,
  isGuestRoute,
  isPublicContentPath,
  placeBoardsPath,
  publicFilePath,
  publicSharePath,
  publicSymbolPath,
  readPublicSharePath,
} from "@/lib/auth/routes";

describe("classifyPath", () => {
  it("leaves sign-in, reset, invitation, licenses, health and auth endpoints public", () => {
    for (const path of [
      "/anmelden",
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

  it("keeps what is public by a link apart from both", () => {
    for (const path of ["/s/abc", "/s/abc/1", "/s/abc/1/dateien/2", "/s/"]) {
      expect(classifyPath(path), path).toBe("public-share");
    }
    for (const path of ["/s", "/S/abc", "/sx/abc", "/x/s/abc"]) {
      expect(classifyPath(path), path).toBe("page");
    }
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
  const link = new URL(guestLinkPath("1", "geheim"), "https://buketz.test");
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
