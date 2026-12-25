import { unstable_doesMiddlewareMatch as doesProxyMatch } from "next/experimental/testing/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { endpoints } from "@/lib/api/endpoints";
import {
  appDraftDataPath,
  appSeenAsDataPath,
  baseAppSeenAsPath,
  classifyPath,
  guestBoardPath,
  guestImagePath,
  guestImagesPath,
  guestJoinPath,
  guestSessionPath,
  htmlPagePath,
  publicFilePath,
  publicSharePath,
  publicSymbolPath,
} from "@/lib/auth/routes";

const getSession = vi.fn();
vi.mock("@/lib/auth/server", () => ({
  getAuth: () => ({ api: { getSession } }),
}));
const isAccountOpen = vi.fn();
vi.mock("@/lib/auth/account-state", () => ({ isAccountOpen }));
const countAddress = vi.fn();
const countAppRequest = vi.fn();
const countGuestRequest = vi.fn();
const countPublicRequest = vi.fn();
vi.mock("@/lib/rate-limit/clients", () => ({
  countAddress,
  countAppRequest,
  countGuestRequest,
  countPublicRequest,
}));
const log = vi.hoisted(() => vi.fn());
vi.mock("@/lib/log", () => ({ log, errorFields: () => ({}) }));
const isPublicSearchable = vi.fn();
vi.mock("@/lib/shares/public-access", () => ({ isPublicSearchable }));
vi.stubEnv("PUBLIC_URL", "https://app.test");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
const { config, proxy } = await import("./proxy");
const matches = (url: string) =>
  doesProxyMatch({ config, nextConfig: {}, url });
const example = (path: string) =>
  path.replace(/\{[^}]*\}/g, "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10");

beforeEach(() => {
  countAddress.mockReset().mockResolvedValue(null);
  countAppRequest.mockReset().mockResolvedValue(null);
  countGuestRequest.mockReset().mockResolvedValue(null);
  countPublicRequest.mockReset().mockResolvedValue(null);
  isPublicSearchable.mockReset().mockResolvedValue(false);
  isAccountOpen.mockReset().mockResolvedValue(true);
  getSession.mockReset().mockResolvedValue({
    headers: new Headers({ "set-cookie": "refreshed=1" }),
    response: { user: { id: "anna" } },
  });
});

describe("proxy matcher", () => {
  it("leaves out exactly the uploads, whose body it would cut off", () => {
    const uploads = endpoints.filter(
      ({ body, largeBody }) => body === "binary" || largeBody,
    );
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
      "/_next/staticx",
      "/favicon.ico",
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
    // Nothing of a board is asked of somebody else, and its connection is one of a WebSocket.
    expect(policy).toContain("font-src 'self' data:;");
    expect(policy).toContain("connect-src 'self' data: blob: wss://app.test;");
    expect(policy).not.toContain("unsafe");
    expect(await policyOf()).not.toBe(policy);
  });

  it("lets a page stand in a frame of the app alone", async () => {
    for (const path of ["/anmelden", "/konto"]) {
      const { headers } = await proxy(
        new NextRequest(new URL(path, "http://app.test")),
      );
      expect(
        headers.get("content-security-policy")!.split("; "),
        path,
      ).toContain("frame-ancestors 'self'");
    }
  });

  it("frames nothing but HTML files as pages", async () => {
    const [, sources] = /frame-src ([^;]+);/.exec(await policyOf())!;
    expect(sources).toBe("https://app.test/api/html-pages/");
    expect(`https://app.test${htmlPagePath("f")}`.startsWith(sources!)).toBe(
      true,
    );
    expect(classifyPath(htmlPagePath("f"))).toBe("api");
  });
});

describe("what the pages of an app load with the eyes of a person", () => {
  const page = baseAppSeenAsPath("w", "a", "p");
  const data = `${appSeenAsDataPath("w", "a", "p")}/pages/x/entries/e/files/f/content`;
  const ask = (path: string) =>
    proxy(new NextRequest(new URL(path, "http://app.test")));

  it("keeps the policy of its own answer, which no page beside it has", async () => {
    const { headers } = await ask(data);
    expect(headers.get("x-middleware-next")).toBe("1");
    expect(headers.has("content-security-policy")).toBe(false);
    expect(headers.get("cache-control")).toBe("private, no-store");
    for (const path of [page, `${page}/x`, `${page}/daten`, "/daten/x"]) {
      expect(
        (await ask(path)).headers.has("content-security-policy"),
        path,
      ).toBe(true);
    }
  });

  it("is the same for the data of a draft", async () => {
    const draft = `${appDraftDataPath("w", "a")}/pages/x/entries/e/files/f/content`;
    const { headers } = await ask(draft);
    expect(headers.has("content-security-policy")).toBe(false);
    expect(headers.get("cache-control")).toBe("private, no-store");
  });

  it("takes a session like every page", async () => {
    getSession.mockResolvedValue({ headers: new Headers(), response: null });
    const response = await ask(data);
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://app.test/anmelden");
    expect(response.headers.has("x-middleware-next")).toBe(false);
    expect(countAppRequest).not.toHaveBeenCalled();
  });
});

describe("what a browser loads before anybody has opened it", () => {
  const ask = (path: string, headers: Record<string, string>) =>
    proxy(new NextRequest(new URL(path, "http://app.test"), { headers }));

  it("is refused before a session counts, wherever it leads", async () => {
    for (const headers of [
      { "sec-purpose": "prefetch;prerender" },
      { "sec-purpose": "prefetch" },
      { purpose: "prefetch" },
      { "x-moz": "prefetch" },
    ] as Record<string, string>[]) {
      for (const path of ["/", "/konto", "/api/none", "/api/v1/me", "/s/x"]) {
        const refused = await ask(path, headers);
        expect(refused.status, path).toBe(503);
        expect(refused.headers.get("cache-control")).toBe("no-store");
        expect(refused.headers.getSetCookie()).toEqual([]);
      }
    }
    expect(getSession).not.toHaveBeenCalled();
    expect(countAppRequest).not.toHaveBeenCalled();
  });

  it("does not concern what Next.js loads ahead and what somebody opens", async () => {
    for (const headers of [
      { "next-router-prefetch": "1", rsc: "1" },
      { "sec-fetch-site": "none", "sec-fetch-mode": "navigate" },
    ] as Record<string, string>[]) {
      expect((await ask("/", headers)).headers.get("x-middleware-next")).toBe(
        "1",
      );
    }
  });
});

describe("limits", () => {
  const REFUSAL = { seconds: 2.4, capacity: 600 };
  const HTML = { accept: "text/html,application/xhtml+xml,*/*;q=0.8" };
  const ask = (
    path: string,
    init?: ConstructorParameters<typeof NextRequest>[1],
  ) => proxy(new NextRequest(new URL(path, "http://app.test"), init));
  const passed = (response: Response) =>
    response.headers.get("x-middleware-next") === "1";
  const signOut = () =>
    getSession.mockResolvedValue({ headers: new Headers(), response: null });

  it("counts pages, Server Actions and other paths for the account of the session", async () => {
    expect(passed(await ask("/"))).toBe(true);
    expect(passed(await ask("/konto", { method: "POST" }))).toBe(true);
    expect(passed(await ask("/api/none"))).toBe(true);
    expect(countAppRequest.mock.calls).toEqual([["anna"], ["anna"], ["anna"]]);
    expect(countAddress).not.toHaveBeenCalled();
  });

  it("lets a browser keep the image of a symbol, but no refusal", async () => {
    const cached = async (path: string) =>
      (await ask(path)).headers.get("cache-control");
    const image = "/api/symbol-images/1";
    expect(await cached(image)).toBeNull();
    expect(await cached("/api/none")).toBe("private, no-store");
    countAppRequest.mockResolvedValue(REFUSAL);
    expect(await cached(image)).toBe("private, no-store");
    signOut();
    expect(await cached(image)).toBe("private, no-store");
  });

  it("counts whoever has no valid session by address", async () => {
    signOut();
    expect((await ask("/")).headers.get("location")).toContain("/anmelden");
    expect((await ask("/api/none")).status).toBe(401);
    getSession.mockResolvedValue({
      headers: new Headers(),
      response: { user: { id: "locked" } },
    });
    isAccountOpen.mockResolvedValue(false);
    await ask("/");
    expect(countAddress).toHaveBeenCalledTimes(3);
    countAddress.mockResolvedValue(REFUSAL);
    expect((await ask("/")).status).toBe(429);
    expect(countAppRequest).not.toHaveBeenCalled();
  });

  it("counts public paths by address, but none that somebody else limits", async () => {
    for (const path of ["/anmelden", "/einladung/x", "/icon/192"]) {
      expect(passed(await ask(path)), path).toBe(true);
    }
    expect(countAddress).toHaveBeenCalledTimes(3);
    countAddress.mockResolvedValue(REFUSAL);
    expect((await ask("/anmelden")).status).toBe(429);
    for (const path of [
      "/api/health",
      "/api/auth/get-session",
      "/api/auth/sign-in/email",
      "/api/v1/me",
    ]) {
      expect(passed(await ask(path)), path).toBe(true);
    }
    expect(countAddress).toHaveBeenCalledTimes(4);
    expect(getSession).not.toHaveBeenCalled();
  });

  it("answers a browser beyond the limit with a page that loads again by itself", async () => {
    countAppRequest.mockResolvedValue(REFUSAL);
    const response = await ask("/konto", { headers: HTML });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("3");
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("content-security-policy")).toContain(
      "default-src 'none'",
    );
    // The session goes on.
    expect(response.headers.getSetCookie()).toEqual(["refreshed=1"]);
    const html = await response.text();
    expect(html).toContain('<meta http-equiv="refresh" content="3">');
    expect(html).toContain("in 3 Sekunden von selbst neu");
    expect(html).not.toContain("<script");
  });

  it("answers everything else beyond the limit with JSON", async () => {
    countAppRequest.mockResolvedValue(REFUSAL);
    // Next.js throws for such an answer to a Server Action, so the form does not stay silent.
    const response = await ask("/konto", {
      method: "POST",
      headers: { accept: "text/x-component", "next-action": "id" },
    });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("3");
    expect(await response.json()).toMatchObject({ error: "rate_limited" });
  });
});

describe("what is public to everybody with the link", () => {
  const TOKEN = "t".repeat(32);
  const ID = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
  const PAGES = [publicSharePath(TOKEN), publicSharePath(TOKEN, ID)];
  const CONTENT = [publicFilePath(TOKEN, ID, ID), publicSymbolPath(TOKEN, ID)];
  const ask = (path: string, method = "GET") =>
    proxy(
      new NextRequest(new URL(path, "http://app.test"), {
        method,
        headers: {
          cookie: "buketz.session_token=secret; buketz-theme=dark",
          authorization: "Bearer secret",
          "x-other": "stays",
        },
      }),
    );

  it("is asked for without a session, and nothing tells who asks", async () => {
    for (const path of [...PAGES, ...CONTENT]) {
      const { headers } = await ask(path);
      expect(headers.get("x-middleware-next"), path).toBe("1");
      const passed = headers.get("x-middleware-override-headers")!.split(",");
      expect(passed).toContain("x-other");
      expect(passed).not.toContain("cookie");
      expect(passed).not.toContain("authorization");
      expect(headers.getSetCookie()).toEqual([]);
      expect(headers.get("cache-control")).toBe("no-store");
      expect(headers.get("referrer-policy")).toBe("no-referrer");
    }
    expect(getSession).not.toHaveBeenCalled();
    expect(countPublicRequest).toHaveBeenCalledTimes(4);
    expect(countAddress).not.toHaveBeenCalled();
    expect(countAppRequest).not.toHaveBeenCalled();
  });

  it("loads nothing from elsewhere and stands in no other page", async () => {
    const policy = (await ask(PAGES[1]!)).headers.get(
      "content-security-policy",
    )!;
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("form-action 'none'");
    expect(policy).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic';/);
    expect(policy).not.toMatch(/https?:|\*|unsafe-eval/);
    // Their handlers have one of their own, which must not be hidden.
    const content = await ask(CONTENT[0]!);
    expect(content.headers.get("content-security-policy")).toBeNull();
    expect(content.headers.get("x-robots-tag")).toBeNull();
  });

  it("is listed by search engines only where the share says so", async () => {
    const robots = async (path: string) =>
      (await ask(path)).headers.get("x-robots-tag");
    expect(await robots(PAGES[1]!)).toBe("noindex, nofollow");
    expect(isPublicSearchable).toHaveBeenCalledWith(TOKEN, ID);
    isPublicSearchable.mockResolvedValue(true);
    expect(await robots(PAGES[0]!)).toBeNull();
    expect(isPublicSearchable).toHaveBeenLastCalledWith(TOKEN, null);
    expect(await robots(`${PAGES[1]}/x/y`)).toBe("noindex, nofollow");
    isPublicSearchable.mockRejectedValue(new Error("database away"));
    expect(await robots(PAGES[0]!)).toBe("noindex, nofollow");
    expect(JSON.stringify(log.mock.calls)).not.toContain(TOKEN);
  });

  it("is only read, and not without limit", async () => {
    expect((await ask(PAGES[0]!, "HEAD")).status).toBe(200);
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
      const refused = await ask(PAGES[0]!, method);
      expect(refused.status, method).toBe(405);
      expect(refused.headers.get("allow")).toBe("GET, HEAD");
    }
    countPublicRequest.mockResolvedValue({ seconds: 3, capacity: 600 });
    for (const path of [PAGES[0]!, CONTENT[1]!]) {
      expect((await ask(path)).status).toBe(429);
    }
  });
});

describe("what is for guests of a board", () => {
  const LINK = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
  const PAGE = guestBoardPath(LINK);
  const ROUTES = [
    guestJoinPath(LINK),
    guestSessionPath(LINK),
    guestImagesPath(LINK),
    guestImagePath(LINK, LINK),
  ];
  const ask = (path: string, method = "GET", more = {}) =>
    proxy(
      new NextRequest(new URL(path, "http://app.test"), {
        method,
        headers: {
          cookie:
            "buketz.session_token=secret; buketz-gast=guest; __Secure-buketz.session_token=secret; buketz-theme=dark",
          authorization: "Bearer secret",
          origin: "https://app.test",
          ...more,
        },
      }),
    );

  it("knows only the cookie of the guest, never who is signed in", async () => {
    for (const path of [PAGE, ...ROUTES, `${PAGE}/x`]) {
      const { headers } = await ask(path);
      expect(headers.get("x-middleware-next"), path).toBe("1");
      expect(headers.get("x-middleware-request-cookie")).toBe(
        "buketz-gast=guest",
      );
      const passed = headers.get("x-middleware-override-headers")!.split(",");
      expect(passed).not.toContain("authorization");
      expect(headers.getSetCookie()).toEqual([]);
      expect(headers.get("cache-control")).toBe("no-store");
      expect(headers.get("referrer-policy")).toBe("no-referrer");
      expect(headers.get("x-content-type-options")).toBe("nosniff");
      expect(headers.get("x-robots-tag")).toBe("noindex, nofollow");
    }
    const { headers } = await ask(PAGE, "GET", { cookie: "buketz=1" });
    expect(
      headers.get("x-middleware-override-headers")!.split(","),
    ).not.toContain("cookie");
    expect(getSession).not.toHaveBeenCalled();
    expect(countGuestRequest).toHaveBeenCalledTimes(7);
    for (const other of [countPublicRequest, countAddress, countAppRequest]) {
      expect(other).not.toHaveBeenCalled();
    }
  });

  it("has what the editor needs, and nothing of the rest of the app", async () => {
    const policy = (await ask(PAGE)).headers.get("content-security-policy")!;
    for (const rule of [
      "default-src 'none'",
      "frame-ancestors 'none'",
      "form-action 'none'",
      "worker-src 'self' blob:",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "connect-src https://app.test/g/ https://app.test/excalidraw/ wss://app.test/collab/ data: blob:",
    ]) {
      expect(policy.split("; ")).toContain(rule);
    }
    expect(policy).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic';/);
    expect(policy).not.toContain("unsafe-eval");
  });

  it("is written only from here, and never at the page", async () => {
    for (const path of ROUTES) {
      for (const method of ["POST", "DELETE"]) {
        const passed = await ask(path, method);
        expect(passed.headers.get("x-middleware-next"), path).toBe("1");
        for (const origin of ["https://other.test", "null", ""]) {
          expect((await ask(path, method, { origin })).status).toBe(403);
        }
      }
      expect((await ask(path, "PUT")).status).toBe(405);
    }
    for (const method of ["POST", "DELETE", "OPTIONS"]) {
      const refused = await ask(PAGE, method, { "next-action": "id" });
      expect(refused.status, method).toBe(405);
      expect(refused.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("has a limit of its own", async () => {
    countGuestRequest.mockResolvedValue({ seconds: 3, capacity: 1_200 });
    for (const path of [PAGE, ...ROUTES]) {
      const refused = await ask(path);
      expect(refused.status).toBe(429);
      expect(refused.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    }
  });
});
