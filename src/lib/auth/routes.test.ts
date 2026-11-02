import { describe, expect, it } from "vitest";
import { classifyPath } from "@/lib/auth/routes";

describe("classifyPath", () => {
  it("leaves sign-in, reset, invitation, health and auth endpoints public", () => {
    for (const path of [
      "/anmelden",
      "/passwort-vergessen",
      "/passwort-neu",
      "/einladung/abc",
      "/api/health",
      "/api/auth/sign-in/email",
      "/manifest.webmanifest",
      "/apple-icon",
      "/icon/192",
      "/icon/512",
      "/icon/maskable",
    ]) {
      expect(classifyPath(path), path).toBe("public");
    }
  });

  it("protects everything else, by default", () => {
    expect(classifyPath("/")).toBe("page");
    expect(classifyPath("/admin")).toBe("page");
    expect(classifyPath("/anmelden/weiter")).toBe("page");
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
