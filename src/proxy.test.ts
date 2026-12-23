import { unstable_doesMiddlewareMatch as doesProxyMatch } from "next/experimental/testing/server";
import { describe, expect, it, vi } from "vitest";
import { endpoints } from "@/lib/api/endpoints";

vi.mock("@/lib/auth/server", () => ({ getAuth: vi.fn() }));
const { config } = await import("./proxy");
const matches = (url: string) =>
  doesProxyMatch({ config, nextConfig: {}, url });
const example = (path: string) =>
  path.replace(/\{[^}]*\}/g, "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10");

describe("proxy matcher", () => {
  it("leaves out exactly the uploads, whose body it would cut off", () => {
    const uploads = endpoints.filter(({ body }) => body === "binary");
    expect(uploads).not.toHaveLength(0);
    for (const { method, path } of endpoints) {
      const isUpload = uploads.some((upload) => upload.path === path);
      expect(matches(example(path)), `${method} ${path}`).toBe(!isUpload);
    }
    for (const { path } of uploads) {
      expect(matches(`${example(path)}?name=a%2Fb.txt`)).toBe(false);
      expect(matches(`${example(path)}/more`)).toBe(true);
    }
  });

  it("keeps guarding pages and other routes that look alike", () => {
    for (const path of [
      "/",
      "/admin",
      "/x/api/v1/projects/1/files",
      "/api/projects/1/files",
      "/api/v1/projects/files",
      "/api/v1/projects/1/2/files",
      "/api/v1/teamspaces/files",
    ]) {
      expect(matches(path), path).toBe(true);
    }
  });
});
