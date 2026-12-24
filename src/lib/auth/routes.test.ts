import { describe, expect, it } from "vitest";
import { boardPath, classifyPath, placeBoardsPath } from "@/lib/auth/routes";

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
