import { unstable_doesMiddlewareMatch as doesProxyMatch } from "next/experimental/testing/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { endpoints } from "@/lib/api/endpoints";
import {
  appAddressPath,
  appDraftDataPath,
  appIconPath,
  appManifestPath,
  appSeenAsDataPath,
  baseAppPagePath,
  baseAppSeenAsPath,
  classifyPath,
  domainRoutePath,
  guestBoardPath,
  guestImagePath,
  guestImagesPath,
  guestJoinPath,
  guestSessionPath,
  htmlPagePath,
  publicAppDataPath,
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
const countPublicAppData = vi.fn();
const countPublicAppView = vi.fn();
const countPublicRequest = vi.fn();
vi.mock("@/lib/rate-limit/clients", () => ({
  countAddress,
  countAppRequest,
  countGuestRequest,
  countPublicAppData,
  countPublicAppView,
  countPublicRequest,
}));
const findApp = vi.fn();
const isAppPublic = vi.fn();
vi.mock("@/lib/apps/use", () => ({ findApp, isAppPublic }));
const hasAppFormKeys = vi.fn();
vi.mock("@/lib/apps/bot-protection", () => ({ hasAppFormKeys }));
const hasSignInKeys = vi.fn();
vi.mock("@/lib/auth/sign-in-protection", () => ({ hasSignInKeys }));
const log = vi.hoisted(() => vi.fn());
vi.mock("@/lib/log", () => ({ log, errorFields: () => ({}) }));
const isPublicSearchable = vi.fn();
vi.mock("@/lib/shares/public-access", () => ({ isPublicSearchable }));
const getDomainLink = vi.fn();
const DOMAINS = Array.from({ length: 50 }, (_, i) => [
  `docs${i}.kunde.test`,
  `ended${i}.kunde.test`,
]).flat();
vi.mock("@/lib/shares/domain-serving", () => ({
  getDomainLink,
  listDomainNames: async () => new Set(DOMAINS),
}));
vi.stubEnv("PUBLIC_URL", "https://app.test");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
// Set where these tests run beside a stack.
vi.stubEnv("HTML_PREVIEW_URL", "");
const { config, proxy } = await import("./proxy");
const matches = (url: string) =>
  doesProxyMatch({ config, nextConfig: {}, url });
const example = (path: string) =>
  path.replace(/\{[^}]*\}/g, "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10");

beforeEach(() => {
  countAddress.mockReset().mockResolvedValue(null);
  countAppRequest.mockReset().mockResolvedValue(null);
  countGuestRequest.mockReset().mockResolvedValue(null);
  countPublicAppData.mockReset().mockResolvedValue(null);
  countPublicAppView.mockReset().mockResolvedValue(null);
  countPublicRequest.mockReset().mockResolvedValue(null);
  findApp.mockReset().mockResolvedValue({ id: "l", address: "lager" });
  isAppPublic.mockReset().mockResolvedValue(false);
  hasAppFormKeys.mockReset().mockResolvedValue(false);
  hasSignInKeys.mockReset().mockResolvedValue(false);
  isPublicSearchable.mockReset().mockResolvedValue(false);
  getDomainLink.mockReset().mockResolvedValue(null);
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
    expect(policy).toContain("style-src 'self' 'unsafe-inline';");
    expect(policy.replace(/style-src [^;]+/, "")).not.toContain("unsafe");
    expect(await policyOf()).not.toBe(policy);
  });

  it("allows nothing that it does not name, on every page of the app", async () => {
    for (const path of ["/anmelden", "/konto", "/verbinden", "/a/lager"]) {
      const { headers } = await proxy(
        new NextRequest(new URL(path, "http://app.test")),
      );
      const rules = headers.get("content-security-policy")!.split("; ");
      for (const rule of [
        "default-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "media-src 'self'",
        "manifest-src 'self'",
      ]) {
        expect(rules, path).toContain(rule);
      }
      expect(rules.join(), path).not.toMatch(/\*|https?:[ ;,]/);
    }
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

describe("the referrer of pages", () => {
  it("stays in the app, and is left for the origin of its forms", async () => {
    for (const path of ["/anmelden", "/konto"]) {
      const { headers } = await proxy(
        new NextRequest(new URL(path, "http://app.test")),
      );
      expect(headers.get("referrer-policy"), path).toBe("same-origin");
    }
  });
});

describe("with a second domain for HTML files", () => {
  beforeEach(() => void vi.stubEnv("HTML_PREVIEW_URL", "https://html.example"));
  afterEach(() => void vi.stubEnv("HTML_PREVIEW_URL", ""));
  const ask = (path: string, headers: Record<string, string> = {}) =>
    proxy(new NextRequest(new URL(path, "http://app:3000"), { headers }));

  it("a page may also frame what runs there, and nothing else of it", async () => {
    const policy = (await ask("/konto")).headers.get(
      "content-security-policy",
    )!;
    expect(policy).toContain(
      "frame-src https://app.test/api/html-pages/ https://html.example/html/;",
    );
    expect(policy.replace(/frame-src [^;]+/, "")).not.toContain("html.example");
    expect(
      (await ask("/s/x")).headers.get("content-security-policy"),
    ).not.toContain("html.example");
  });

  it("answers nothing on it, whoever asks", async () => {
    for (const path of [
      "/",
      "/anmelden",
      "/konto",
      "/api/v1/me",
      "/mcp",
      "/api/html-pages/f",
      "/html/x",
      "/s/x",
      "/g/x",
      "/a/lager",
      "/app-daten/x/pages/y/entries",
      "/robots.txt",
      "/sw.js",
      "/none",
    ]) {
      for (const headers of [
        { host: "html.example" },
        { host: "HTML.example:443", cookie: "qatlas-one.session_token=x" },
        { host: "app:3000", "x-forwarded-host": "html.example" },
      ] as Record<string, string>[]) {
        const response = await ask(path, headers);
        expect(response.status, path).toBe(404);
        expect(await response.text()).toBe("");
        expect(response.headers.getSetCookie()).toEqual([]);
      }
    }
    expect(getSession).not.toHaveBeenCalled();
    expect(countAddress).not.toHaveBeenCalled();
    expect((await ask("/konto", { host: "app.test" })).status).toBe(200);
  });
});

describe("the frame of Cloudflare Turnstile", () => {
  const OWN = "https://app.test/api/html-pages/";
  const CLOUDFLARE = "https://challenges.cloudflare.com";
  const WORKSPACE = "/workspaces/w/einstellungen/bots";
  const policyOf = async (path: string) => {
    const { headers } = await proxy(
      new NextRequest(new URL(path, "http://app.test")),
    );
    return headers.get("content-security-policy") ?? "";
  };
  const framesOf = async (path: string) =>
    /frame-src ([^;]+)/.exec(await policyOf(path))?.[1] ?? null;
  const signOut = () =>
    getSession.mockResolvedValue({ headers: new Headers(), response: null });

  it("may open on the pages that use it, and changes nothing else there", async () => {
    signOut();
    isAppPublic.mockImplementation(async (address) => address === "lager");
    const pages = ["/anmelden", "/a/anderswo", "/a/lager", "/a/lager?anmelden"];
    const nonce = /'nonce-[^']+'/;
    const before: string[] = [];
    for (const path of pages) {
      const policy = await policyOf(path);
      expect(policy, path).not.toContain("cloudflare");
      before.push(policy.replace(nonce, ""));
    }
    hasAppFormKeys.mockImplementation(async (address) => address === "lager");
    hasSignInKeys.mockResolvedValue(true);
    for (const [n, path] of pages.entries()) {
      const policy = await policyOf(path);
      const frames = /frame-src ([^;]+)/.exec(policy)![1];
      expect(frames, path).toBe(
        path === "/a/lager" ? CLOUDFLARE : `${OWN} ${CLOUDFLARE}`,
      );
      // A script that one of the page adds runs by 'strict-dynamic' already.
      expect(
        policy
          .replace(nonce, "")
          .replace(`; frame-src ${CLOUDFLARE}`, "")
          .replace(` ${CLOUDFLARE}`, ""),
        path,
      ).toBe(before[n]);
    }
  });

  it("depends on the keys of the app at the address, and at the sign-in of Qatlas One on those of the instance", async () => {
    signOut();
    hasSignInKeys.mockImplementation(async (app) => app === "lager");
    expect(await framesOf("/a/Lager")).toBe(`${OWN} ${CLOUDFLARE}`);
    expect(await framesOf("/a/anderswo")).toBe(OWN);
    expect(await framesOf("/anmelden")).toBe(OWN);
    expect(hasSignInKeys.mock.calls).toEqual([["lager"], ["anderswo"], [null]]);
    expect(hasAppFormKeys).not.toHaveBeenCalled();
  });

  it("may open where an admin tries out keys, and on no other page", async () => {
    hasSignInKeys.mockResolvedValue(true);
    hasAppFormKeys.mockResolvedValue(true);
    for (const path of [WORKSPACE, "/admin/anmeldung"]) {
      expect(await framesOf(path), path).toBe(`${OWN} ${CLOUDFLARE}`);
    }
    for (const path of [
      ...["/", "/admin", "/admin/anmeldung/x", "/admin/einstellungen"],
      ...[`${WORKSPACE}/x`, "/workspaces/w/einstellungen", "/a/lager"],
      ...["/passwort-vergessen", "/lizenzen", "/einladung/x"],
    ]) {
      expect(await framesOf(path), path).toBe(OWN);
    }
    expect(await framesOf("/s/x")).toBeNull();
    expect(await framesOf("/g/x")).toBeNull();
    expect(hasSignInKeys).not.toHaveBeenCalled();
    expect(hasAppFormKeys).not.toHaveBeenCalled();
  });

  it("does not keep a page from coming when nobody knows of the keys", async () => {
    signOut();
    isAppPublic.mockImplementation(async (address) => address === "lager");
    hasAppFormKeys.mockRejectedValue(new Error("down"));
    hasSignInKeys.mockRejectedValue(new Error("down"));
    expect(await framesOf("/anmelden")).toBe(OWN);
    expect(await framesOf("/a/anderswo")).toBe(OWN);
    expect(await framesOf("/a/lager")).toBeNull();
    expect(await policyOf("/a/lager")).toContain("worker-src 'self'");
    expect(log).toHaveBeenCalledWith(
      "warn",
      "turnstile keys not looked up",
      {},
    );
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
      "/mcp",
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
          cookie: "qatlas-one.session_token=secret; qatlas-one-theme=dark",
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

describe("the domain of a teamspace", () => {
  const TOKEN = "t".repeat(32);
  const ID = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
  const PAGE = `/erste-hilfe-${ID.replaceAll("-", "")}`;
  const FILE = `/dateien/${ID}/${ID}`;
  const IMAGE = `/symbole/${ID}`;
  const ALLOWED = ["/", PAGE, FILE, IMAGE, "/robots.txt", "/icon/192"];
  /** Another one in each test: what is known of a domain holds for some seconds. */
  let docs = "";
  let ended = "";
  let count = 0;
  beforeEach(() => {
    docs = `docs${(count += 1)}.kunde.test`;
    ended = `ended${count}.kunde.test`;
    getDomainLink.mockImplementation(async (name) =>
      name === docs ? TOKEN : null,
    );
  });
  // As in the container, where Next.js does not make the address from the host.
  const ask = (
    path: string,
    headers: Record<string, string> = { host: docs },
    method = "GET",
  ) =>
    proxy(
      new NextRequest(new URL(path, "http://0.0.0.0:3000"), {
        method,
        headers: {
          cookie: "qatlas-one.session_token=secret",
          authorization: "Bearer secret",
          ...headers,
        },
      }),
    );
  const all = async (response: Response) =>
    JSON.stringify([...response.headers]) + (await response.clone().text());
  const nothing = async (response: Response, what: string) => {
    expect(response.status, what).toBe(404);
    expect(await response.text(), what).toBe("Nicht gefunden\n");
    expect(response.headers.get("cache-control")).toBe("no-store");
    for (const name of ["location", "set-cookie", "x-middleware-next"]) {
      expect(response.headers.has(name), what).toBe(false);
    }
    expect(response.headers.has("x-middleware-rewrite"), what).toBe(false);
  };

  it("leads to its public pages without a word about the link or who asks", async () => {
    for (const path of ALLOWED) {
      const response = await ask(path);
      const { headers } = response;
      expect(response.status, path).toBe(200);
      expect(headers.get("cache-control"), path).toBe("no-store");
      expect(headers.get("referrer-policy")).toBe("no-referrer");
      expect(headers.get("x-content-type-options")).toBe("nosniff");
      expect(headers.getSetCookie()).toEqual([]);
      expect(await all(response), path).not.toContain(TOKEN);
      expect(await all(response), path).not.toContain("secret");
    }
    for (const path of ["/", PAGE, FILE, IMAGE]) {
      const { headers } = await ask(path);
      expect(new URL(headers.get("x-middleware-rewrite")!).href).toBe(
        `http://0.0.0.0:3000${domainRoutePath(docs, path)}`,
      );
      const passed = headers.get("x-middleware-override-headers")!.split(",");
      expect(passed).not.toContain("cookie");
      expect(passed).not.toContain("authorization");
    }
    const policy = (await ask(PAGE)).headers.get("content-security-policy")!;
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(getSession).not.toHaveBeenCalled();
    expect(countAppRequest).not.toHaveBeenCalled();
    expect(countAddress).not.toHaveBeenCalled();
    // Asked for once, however many requests come.
    expect(getDomainLink).toHaveBeenCalledTimes(1);
  });

  it("has nothing else, not even its own link", async () => {
    for (const path of [
      "/anmelden",
      "/passwort-vergessen",
      "/konto",
      "/admin",
      "/lizenzen",
      "/einladung/x",
      "/s/x",
      publicSharePath(TOKEN),
      publicSharePath(TOKEN, ID),
      publicFilePath(TOKEN, ID, ID),
      guestBoardPath(ID),
      guestJoinPath(ID),
      "/api",
      "/api/health",
      "/api/none",
      "/api/auth/get-session",
      "/api/v1/me",
      "/mcp",
      "/collab/pages/x",
      "/sw.js",
      "/manifest.webmanifest",
      "/favicon.ico",
      "/apple-icon",
      "/icon/512",
      "/_next/image",
      "/_next/data/x",
      "/excalidraw/fonts/Nunito/a.woff2",
      "/a",
      appAddressPath("lager"),
      appAddressPath(ID),
      appManifestPath("lager"),
      appIconPath("lager", "192"),
      "/app-anmeldung/lager",
      "/app-oeffentlich/lager",
      `${publicAppDataPath(ID)}/pages/x/entries`,
      domainRoutePath(docs, "/"),
      domainRoutePath(docs, PAGE),
      `/${ID}`,
      "/hilfe",
      `${PAGE}/x`,
      `/x${PAGE}`,
      `/%2e%2e%2fkonto${PAGE.slice(1)}`,
      "/dateien/x/y",
    ]) {
      expect(matches(path), path).toBe(true);
      await nothing(await ask(path), path);
    }
  });

  it("is only read, also at the address of a page", async () => {
    expect((await ask("/", { host: docs }, "HEAD")).status).toBe(200);
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      for (const path of ALLOWED) {
        const headers = { host: docs, "next-action": "id" };
        await nothing(await ask(path, headers, method), `${method} ${path}`);
      }
    }
  });

  it("is told by either header, however it is written", async () => {
    const upper = docs.toUpperCase();
    for (const headers of [
      { host: `${upper}:8443` },
      { host: `${docs}.` },
      { host: "app:3000", "x-forwarded-host": docs },
      { host: "127.0.0.1", "x-forwarded-host": upper },
      { host: docs, "x-forwarded-host": docs },
      // One of the two is wrong. It shows less than the app.
      { host: "app.test", "x-forwarded-host": docs },
      { host: docs, "x-forwarded-host": "app.test" },
      { host: "app.test", "x-forwarded-host": `app.test, ${docs}` },
    ] as Record<string, string>[]) {
      const what = JSON.stringify(headers);
      const rewrite = (await ask("/", headers)).headers.get(
        "x-middleware-rewrite",
      );
      expect(rewrite, what).toMatch(
        new RegExp(`${domainRoutePath(docs, "/")}$`),
      );
      await nothing(await ask("/anmelden", headers), what);
    }
  });

  it("has nothing at all after its end, never the sign-in", async () => {
    for (const headers of [
      { host: ended },
      { host: "app.test", "x-forwarded-host": ended },
      { host: ended, "x-forwarded-host": "fremd.test" },
      { host: docs, "x-forwarded-host": ended },
    ] as Record<string, string>[]) {
      for (const path of [
        ...ALLOWED,
        "/anmelden",
        "/api/v1/me",
        "/mcp",
        "/konto",
      ]) {
        await nothing(await ask(path, headers), JSON.stringify(headers));
      }
    }
    expect(getSession).not.toHaveBeenCalled();
  });

  it("changes nothing under a name that never was one", async () => {
    for (const headers of [
      { host: "fremd.test" },
      { host: "www.app.test" },
      { host: "my_app.internal", "x-forwarded-host": "app.test" },
      { host: "qatlas-one.internal.test", "x-forwarded-host": "app.test" },
    ] as Record<string, string>[]) {
      const what = JSON.stringify(headers);
      for (const path of [
        "/anmelden",
        "/konto",
        "/api/health",
        "/api/v1/me",
        "/mcp",
        publicSharePath(TOKEN),
        guestBoardPath(ID),
      ]) {
        const { status, headers: sent } = await ask(path, headers);
        expect(status, `${what} ${path}`).toBe(200);
        expect(sent.get("x-middleware-next"), `${what} ${path}`).toBe("1");
      }
      await nothing(await ask(domainRoutePath(docs, "/"), headers), what);
    }
  });

  it("leaves the instance and what comes from inside as they are", async () => {
    for (const host of [
      "app.test",
      "APP.test.:443",
      "app:3000",
      "localhost:3000",
      "127.0.0.1:3000",
      "[::1]:3000",
    ]) {
      const page = await ask("/konto", { host, "x-forwarded-host": host });
      expect(page.headers.get("x-middleware-next"), host).toBe("1");
      for (const path of ["/", PAGE]) {
        await nothing(await ask(domainRoutePath(docs, path), { host }), host);
      }
      const font = await ask("/excalidraw/fonts/Nunito/a.woff2", { host });
      expect(font.headers.get("x-middleware-next"), host).toBe("1");
    }
    expect(getDomainLink).not.toHaveBeenCalled();
    expect(countAppRequest).toHaveBeenCalledTimes(6);
  });

  it("and the second domain for HTML files never show what the other one has", async () => {
    const paths = [
      ...[...ALLOWED, publicSharePath(TOKEN), appAddressPath("lager")],
      ...["/html/x", "/anmelden", "/konto", "/api/v1/me", "/mcp"],
    ];
    const empty = async (path: string, headers: Record<string, string>) => {
      const response = await ask(path, headers);
      expect(response.status, path).toBe(404);
      expect(await response.text(), path).toBe("");
      expect(response.headers.has("x-middleware-rewrite"), path).toBe(false);
    };
    try {
      vi.stubEnv("HTML_PREVIEW_URL", "https://html.example");
      for (const path of ALLOWED) expect((await ask(path)).status).toBe(200);
      expect(
        (await ask(PAGE)).headers.get("content-security-policy"),
      ).not.toContain("html.example");
      await nothing(await ask("/html/x"), "/html/x");
      getDomainLink.mockClear();
      countPublicRequest.mockClear();
      // The same name for both: it was confirmed before it became the second domain.
      for (const [preview, headers] of [
        ["html.example", { host: docs, "x-forwarded-host": "html.example" }],
        ["html.example", { host: "html.example", "x-forwarded-host": docs }],
        [docs, { host: docs }],
        [docs, { host: "app:3000", "x-forwarded-host": `app.test, ${docs}` }],
      ] as [string, Record<string, string>][]) {
        vi.stubEnv("HTML_PREVIEW_URL", `https://${preview}`);
        for (const path of paths) await empty(path, headers);
      }
    } finally {
      vi.stubEnv("HTML_PREVIEW_URL", "");
    }
    expect(getDomainLink).not.toHaveBeenCalled();
    expect(countPublicRequest).not.toHaveBeenCalled();
    expect(getSession).not.toHaveBeenCalled();
  });

  it("says to search engines what the share says", async () => {
    const robots = async (path: string) =>
      (await ask(path)).headers.get("x-robots-tag");
    const file = async () => (await ask("/robots.txt")).text();
    expect(await robots(PAGE)).toBe("noindex, nofollow");
    expect(isPublicSearchable).toHaveBeenCalledWith(TOKEN, ID);
    expect(await file()).toBe("User-agent: *\nDisallow: /\n");
    isPublicSearchable.mockResolvedValue(true);
    expect(await robots("/")).toBeNull();
    expect(await robots(PAGE)).toBeNull();
    expect(await file()).toBe("User-agent: *\nDisallow:\n");
  });

  it("is unavailable when that cannot be told, and not without limit", async () => {
    getDomainLink.mockRejectedValue(new Error(`${TOKEN} away`));
    for (const path of ["/", PAGE, FILE, "/robots.txt"]) {
      const response = await ask(path);
      expect(response.status, path).toBe(503);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await all(response)).not.toContain(TOKEN);
    }
    expect(JSON.stringify(log.mock.calls)).not.toMatch(
      new RegExp(`${TOKEN}|${docs}`),
    );
    countPublicRequest.mockResolvedValue({ seconds: 3, capacity: 600 });
    getDomainLink.mockClear();
    expect((await ask("/", { host: ended })).status).toBe(429);
    expect(getDomainLink).not.toHaveBeenCalled();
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
            "qatlas-one.session_token=secret; qatlas-one-gast=guest; __Secure-qatlas-one.session_token=secret; qatlas-one-theme=dark",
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
        "qatlas-one-gast=guest",
      );
      const passed = headers.get("x-middleware-override-headers")!.split(",");
      expect(passed).not.toContain("authorization");
      expect(headers.getSetCookie()).toEqual([]);
      expect(headers.get("cache-control")).toBe("no-store");
      expect(headers.get("referrer-policy")).toBe("no-referrer");
      expect(headers.get("x-content-type-options")).toBe("nosniff");
      expect(headers.get("x-robots-tag")).toBe("noindex, nofollow");
    }
    const { headers } = await ask(PAGE, "GET", { cookie: "qatlas-one=1" });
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

describe("the address of an app", () => {
  const ID = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
  const PAGE = "a1b2c3d4e5f6";
  const ask = (path: string, init?: { method: string }) =>
    proxy(new NextRequest(new URL(path, "http://app.test"), init));
  const signOut = () =>
    getSession.mockResolvedValue({ headers: new Headers(), response: null });

  it("opens the app with a session, and its sign-in in the same place without one", async () => {
    const path = appAddressPath("lager", PAGE);
    const opened = await ask(path);
    expect(opened.headers.get("x-middleware-next")).toBe("1");
    expect(opened.headers.has("x-middleware-rewrite")).toBe(false);
    signOut();
    const { status, headers } = await ask(path);
    expect(status).toBe(200);
    expect(headers.has("location")).toBe(false);
    expect(headers.get("x-middleware-rewrite")).toBe(
      `http://app.test/app-anmeldung/lager/${PAGE}`,
    );
    expect(headers.get("cache-control")).toBe("private, no-store");
    expect(headers.get("content-security-policy")).toContain(
      "frame-ancestors 'self'",
    );
    expect(countAddress).toHaveBeenCalledOnce();
  });

  it("answers the same way for every address, whatever it says", async () => {
    signOut();
    const said = async (path: string) => {
      const { status, headers } = await ask(path);
      return JSON.stringify([status, ...headers])
        .replace(/nonce-[\w+/=]+/g, "nonce")
        .replaceAll(path.slice(3), "…");
    };
    const first = await said("/a/lager");
    for (const path of [
      "/a/gibt-es-nicht",
      `/a/${ID}`,
      "/a/%2F%2Fevil.test",
      "/a/%5Cevil.test",
      "/a/javascript:alert(1)",
    ]) {
      expect(await said(path), path).toBe(first);
    }
    // Never to another host, however the path is written.
    for (const path of ["/a//evil.test", "/a/x//evil.test", "/a/x/y/z"]) {
      const { headers } = await ask(path);
      const leads =
        headers.get("location") ?? headers.get("x-middleware-rewrite");
      expect(new URL(leads!).host, path).toBe("app.test");
    }
  });

  it("has no other way to its sign-in", async () => {
    for (const isSignedIn of [true, false]) {
      if (!isSignedIn) signOut();
      for (const path of ["/app-anmeldung", "/app-anmeldung/lager"]) {
        const answer = await ask(path);
        expect(answer.status, path).toBe(404);
        expect(answer.headers.has("x-middleware-next")).toBe(false);
      }
    }
  });

  it("is where the former one leads without a session, on the same host", async () => {
    signOut();
    const leads = async (path: string, init?: { method: string }) => {
      const { headers } = await ask(path, init);
      return headers.get("location");
    };
    expect(await leads(baseAppPagePath("w", ID, PAGE))).toBe(
      `http://app.test${appAddressPath(ID, PAGE)}`,
    );
    expect(await leads("/workspaces/w/apps//evil.test")).toBe(
      "http://app.test/anmelden",
    );
    // A Server Action has nothing to show there.
    expect(await leads(appAddressPath("lager"), { method: "POST" })).toBe(
      "http://app.test/anmelden",
    );
  });

  it("lets everybody ask for what a device needs, who asks included, and keeps none of it", async () => {
    signOut();
    for (const path of [
      appManifestPath("lager"),
      appIconPath("lager", "192"),
    ]) {
      const { headers } = await ask(path);
      expect(headers.get("x-middleware-next"), path).toBe("1");
      expect(headers.get("cache-control"), path).toBe("private, no-store");
    }
    expect(getSession).not.toHaveBeenCalled();
    expect(countAddress).toHaveBeenCalledTimes(2);
    countAddress.mockResolvedValue({ seconds: 3, capacity: 1 });
    expect((await ask(appIconPath("lager", "192"))).status).toBe(429);
  });
});

describe("a public app", () => {
  const ID = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
  const PAGE = "aaaaaaaaaaaa";
  const HEADERS = {
    cookie: "qatlas-one.session_token=secret; qatlas-one-theme=dark",
    authorization: "Bearer secret",
  };
  const ask = (
    path: string,
    init: { method?: string; headers?: Record<string, string> } = {},
  ) =>
    proxy(
      new NextRequest(new URL(path, "http://app.test"), {
        ...{ ...init, headers: { ...HEADERS, ...init.headers } },
      }),
    );
  const signOut = () =>
    getSession.mockResolvedValue({ headers: new Headers(), response: null });
  const routeOf = ({ headers }: Response) => {
    const route = headers.get("x-middleware-rewrite");
    return route && route.replace("http://app.test", "");
  };
  beforeEach(() => {
    isAppPublic.mockImplementation(async (address) => address === "lager");
  });

  it("stands at its address without a session, and does not know who asks", async () => {
    signOut();
    const response = await ask(`/a/lager/${PAGE}?eintrag=x`);
    const { headers } = response;
    expect(routeOf(response)).toBe(`/app-oeffentlich/lager/${PAGE}?eintrag=x`);
    const passed = headers.get("x-middleware-override-headers")!.split(",");
    expect(passed).not.toContain("cookie");
    expect(passed).not.toContain("authorization");
    expect(JSON.stringify([...headers])).not.toContain("secret");
    expect(headers.getSetCookie()).toEqual([]);
    expect(headers.get("cache-control")).toBe("no-store");
    expect(headers.get("referrer-policy")).toBe("no-referrer");
    expect(headers.get("x-robots-tag")).toBe("noindex, nofollow");
    const policy = headers.get("content-security-policy")!;
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("frame-ancestors 'none'");
    // For the forms, and not from a blob.
    expect(policy.split("; ")).toContain("worker-src 'self'");
    expect(findApp).not.toHaveBeenCalled();
  });

  it("is the app itself with access, and what everybody gets without", async () => {
    const own = await ask("/a/lager");
    expect(routeOf(own)).toBeNull();
    expect(own.headers.get("x-middleware-next")).toBe("1");
    expect(isAppPublic).not.toHaveBeenCalled();
    findApp.mockResolvedValue(null);
    const stranger = await ask("/a/lager");
    expect(routeOf(stranger)).toBe("/app-oeffentlich/lager");
    expect(stranger.headers.getSetCookie()).toEqual([]);
    // One that is not public is answered by its page, as if there was none.
    const other = await ask("/a/anderswo");
    expect(routeOf(other)).toBeNull();
    expect(other.headers.get("x-middleware-next")).toBe("1");
  });

  it("still has its sign-in, also for whoever is signed in without access", async () => {
    const path = `/a/lager/${PAGE}?anmelden`;
    const signIn = `/app-anmeldung/lager/${PAGE}`;
    expect(routeOf(await ask(path))).toBeNull();
    findApp.mockResolvedValue(null);
    expect(routeOf(await ask(path))).toBe(signIn);
    expect(routeOf(await ask("/a/anderswo?anmelden"))).toBeNull();
    signOut();
    isAppPublic.mockClear();
    for (const app of ["lager", "anderswo"]) {
      expect(routeOf(await ask(`/a/${app}?anmelden`))).toBe(
        `/app-anmeldung/${app}`,
      );
    }
    expect(isAppPublic).not.toHaveBeenCalled();
  });

  it("is only read, and has no other way to it", async () => {
    signOut();
    const sent = await ask("/a/lager", { method: "POST" });
    expect(sent.headers.get("location")).toBe("http://app.test/anmelden");
    for (const path of ["/app-oeffentlich", "/app-oeffentlich/lager"]) {
      expect((await ask(path)).status, path).toBe(404);
    }
  });

  it("counts its views for the address, whoever asks", async () => {
    findApp.mockResolvedValue(null);
    await ask("/a/lager");
    signOut();
    await ask("/a/lager");
    await ask("/a/anderswo");
    expect(countPublicAppView).toHaveBeenCalledTimes(2);
    countPublicAppView.mockResolvedValue({ seconds: 3, capacity: 300 });
    const refused = await ask("/a/lager");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("3");
    expect(refused.headers.get("cache-control")).toBe("no-store");
    // The way to the sign-in stays.
    expect((await ask("/a/lager?anmelden")).status).toBe(200);
    expect((await ask("/a/anderswo")).status).toBe(200);
  });

  it("is not taken for one that does not exist when that cannot be found out", async () => {
    signOut();
    isAppPublic.mockRejectedValue(new Error("lager"));
    for (const path of ["/a/lager", "/a/anderswo"]) {
      const response = await ask(path);
      expect(response.status, path).toBe(503);
      expect(response.headers.get("retry-after")).toBe("5");
    }
    expect(log).toHaveBeenCalledWith("error", "app not served", {});
  });

  it("loads its entries without a session, with a limit of their own", async () => {
    const path = `${publicAppDataPath(ID)}/pages/${PAGE}/entries`;
    const response = await ask(path);
    const { headers } = response;
    expect(headers.get("x-middleware-next")).toBe("1");
    const passed = headers.get("x-middleware-override-headers")!.split(",");
    expect(passed).not.toContain("cookie");
    expect(passed).not.toContain("authorization");
    expect(headers.getSetCookie()).toEqual([]);
    expect(headers.get("cache-control")).toBe("no-store");
    expect(headers.get("referrer-policy")).toBe("no-referrer");
    expect(headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(headers.get("cross-origin-resource-policy")).toBe("same-origin");
    // A file has a policy of its own.
    expect(headers.has("content-security-policy")).toBe(false);
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      expect((await ask(path, { method })).status, method).toBe(405);
    }
    expect(getSession).not.toHaveBeenCalled();
    expect(countPublicAppView).not.toHaveBeenCalled();
    expect(countPublicRequest).not.toHaveBeenCalled();
    countPublicAppData.mockResolvedValue({ seconds: 3, capacity: 6000 });
    expect((await ask(path)).status).toBe(429);
  });

  it("takes a form without a session, only from its own pages", async () => {
    const block = `${publicAppDataPath(ID)}/pages/x/blocks/y`;
    const send = (path: string, origin?: string, method = "POST") =>
      ask(path, { method, headers: origin ? { origin } : {} });
    const own = new URL(process.env.PUBLIC_URL!).origin;
    for (const path of [
      ...["submissions", "own-entry", "own-entry/changes"],
      ...["challenge", "own-entry/challenge"],
    ]) {
      const taken = await send(`${block}/${path}`, own);
      expect(taken.headers.get("x-middleware-next")).toBe("1");
      expect(taken.headers.get("cache-control")).toBe("no-store");
      expect(taken.headers.get("referrer-policy")).toBe("no-referrer");
      for (const origin of ["https://evil.test", "null", undefined]) {
        const refused = await send(`${block}/${path}`, origin);
        expect(refused.status, origin).toBe(403);
        expect(refused.headers.get("cache-control")).toBe("no-store");
      }
    }
    for (const path of [
      ...[`${block}/challenge/x`, `${block}/entries`],
      ...[`${block}/submissions/x`, `${block}/x/submissions`],
      `${block}/own-entry/x`,
    ]) {
      expect((await send(path, own)).status, path).toBe(405);
    }
    expect((await send(`${block}/submissions`, own, "PUT")).status).toBe(405);
    expect(getSession).not.toHaveBeenCalled();
    countPublicAppData.mockResolvedValue({ seconds: 3, capacity: 6000 });
    expect((await send(`${block}/submissions`, own)).status).toBe(429);
  });
});

describe("the page that connects an assistant", () => {
  const ask = (headers: Record<string, string> = {}) =>
    proxy(
      new NextRequest("https://app.test/verbinden?client_id=a&sig=b%3D", {
        headers,
      }),
    );
  const isGuarded = ({ headers }: Response) => {
    expect(headers.get("x-frame-options")).toBe("DENY");
    expect(headers.get("referrer-policy")).toBe("no-referrer");
    expect(headers.get("cache-control")).toContain("no-store");
  };

  it("stands in no frame and is handed its query as it came, whoever claims another", async () => {
    const response = await ask({ "x-qatlas-one-query": "error=spoofed" });
    isGuarded(response);
    expect(
      response.headers.get("content-security-policy")!.split("; "),
    ).toContain("frame-ancestors 'none'");
    expect(
      response.headers.get("x-middleware-request-x-qatlas-one-query"),
    ).toBe("client_id=a&sig=b%3D");
  });

  it("leads to the sign-in with the same query without a session", async () => {
    getSession.mockResolvedValue({ headers: new Headers(), response: null });
    const response = await ask();
    isGuarded(response);
    expect(response.headers.get("location")).toBe(
      "https://app.test/anmelden?client_id=a&sig=b%3D",
    );
  });
});

describe("the calendar of a subscription", () => {
  const SECRET = "s".repeat(43);
  const ask = (path: string, init: RequestInit = {}) =>
    proxy(
      new NextRequest(new URL(path, "https://app.test"), {
        ...init,
        signal: undefined,
      }),
    );

  it("passes without a session, names nobody and is in no index", async () => {
    const response = await ask(`/kalender/${SECRET}.ics`, {
      headers: { cookie: "qatlas-one.session_token=x" },
    });
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("x-middleware-request-cookie")).toBeNull();
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    // The handler says how it is cached.
    expect(response.headers.get("cache-control")).toBeNull();
    expect(getSession).not.toHaveBeenCalled();
    expect(countPublicRequest).toHaveBeenCalledOnce();
    expect(JSON.stringify(log.mock.calls)).not.toContain(SECRET);
  });

  it("is only read, and is nothing at any other address", async () => {
    expect(
      (await ask(`/kalender/${SECRET}.ics`, { method: "POST" })).status,
    ).toBe(405);
    expect((await ask(`/kalender/${SECRET}/x`)).status).toBe(404);
  });

  it("is refused to an address of a client that asks too much", async () => {
    countPublicRequest.mockResolvedValue({ seconds: 5, capacity: 600 });
    const response = await ask(`/kalender/${SECRET}.ics`);
    expect(response.status).toBe(429);
    expect(response.headers.get("x-middleware-next")).toBeNull();
    expect(JSON.stringify(log.mock.calls)).not.toContain(SECRET);
  });
});
