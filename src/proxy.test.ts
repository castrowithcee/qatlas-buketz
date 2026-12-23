import { unstable_doesMiddlewareMatch as doesProxyMatch } from "next/experimental/testing/server";
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { endpoints } from "@/lib/api/endpoints";

vi.mock("@/lib/auth/server", () => ({ getAuth: vi.fn() }));
const { config, proxy } = await import("./proxy");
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
      "/_next/image",
    ]) {
      expect(matches(path), path).toBe(true);
    }
  });
});

describe("content security policy of pages", () => {
  const policyOf = async () =>
    (await proxy(new NextRequest("http://localhost/anmelden"))).headers.get(
      "content-security-policy",
    )!;

  it("runs only scripts of the request and loads no foreign image", async () => {
    const policy = await policyOf();
    expect(policy).toMatch(
      /script-src 'self' 'nonce-[\w+/=]+' 'strict-dynamic'/,
    );
    expect(policy).toContain("img-src 'self' data: blob:;");
    expect(policy).not.toContain("unsafe");
    expect(await policyOf()).not.toBe(policy);
  });
});
