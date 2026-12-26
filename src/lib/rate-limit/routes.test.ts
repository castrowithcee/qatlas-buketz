import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { unstable_doesMiddlewareMatch as doesMatch } from "next/experimental/testing/server";
import { describe, expect, it, vi } from "vitest";
import { endpoints } from "@/lib/api/endpoints";
import { config } from "@/proxy";
import createNextConfig from "../../../next.config";
import { limitOf, SERVICES } from "./routes";

vi.stubEnv("PUBLIC_URL", "http://app.test");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));

const nextConfig = createNextConfig("test");
const SRC = join(process.cwd(), "src");
const APP = join(SRC, "app");
const files = (dir: string) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .map((file) => join(dir, file));

/** A path that the file of the app answers, with something in place of its parameters. */
const pathOf = (file: string) =>
  `/${file
    .slice(APP.length + 1)
    .split("/")
    .slice(0, -1)
    .filter((part) => !/^(\(\w+\)$|@)/.test(part))
    .map((part) => part.replace(/^\(\.+\)/, "").replace(/^\[.+\]$/, "value"))
    .join("/")}`;

type Handlers = Record<string, unknown>;
type Route = {
  path: string;
  /** Of a route handler. */
  source?: string;
  handlers?: Handlers;
};
const METHODS = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/;

/** Why nobody limits the route, null if somebody does. */
function problemOf(
  { path, source = "", handlers = {} }: Route,
  { matcher } = config,
): string | null {
  const { by, calls } = limitOf(path);
  switch (by) {
    case "proxy":
      return doesMatch({ config: { matcher }, nextConfig, url: path })
        ? null
        : "goes past the proxy";
    case "apiRoute": {
      const own = Object.entries(handlers).filter(([name]) =>
        METHODS.test(name),
      );
      return own.length > 0 &&
        own.every(([, handler]) => "inner" in (handler as object))
        ? null
        : "not through apiRoute";
    }
    case "handler":
      return source.includes(calls!) ? null : `does not call ${calls}`;
    default:
      return `belongs to ${by}`;
  }
}

const routeFiles = files(APP).filter((file) => file.endsWith("/route.ts"));
const isMetadata =
  /\/(manifest|robots|sitemap|favicon|icon\d*|apple-icon\d*|(opengraph|twitter)-image\d*)\.tsx?$/;

describe("the limits of all routes", () => {
  it("hold for every route handler", async () => {
    expect(routeFiles.length).toBeGreaterThan(50);
    for (const file of routeFiles) {
      const route = {
        path: pathOf(file),
        source: readFileSync(file, "utf8"),
        handlers: (await import(file)) as Handlers,
      };
      expect(problemOf(route), file).toBeNull();
    }
    for (const path of ["/api/auth/get-session", "/api/auth/sign-in/email"]) {
      const source = readFileSync(
        join(APP, "api/auth/[...all]/route.ts"),
        "utf8",
      );
      expect(problemOf({ path, source }), path).toBeNull();
    }
  });

  it("hold for every page, Server Action and file for the browser", () => {
    // An action is sent to the path of whatever page shows it, so all of them need the proxy.
    const shown = files(APP).filter(
      (file) =>
        file.endsWith("/page.tsx") ||
        isMetadata.test(file) ||
        /^\s*["']use server["']/m.test(readFileSync(file, "utf8")),
    );
    expect(shown.length).toBeGreaterThan(80);
    for (const file of shown) {
      expect(limitOf(pathOf(file)).by, file).toBe("proxy");
      expect(problemOf({ path: pathOf(file) }), file).toBeNull();
    }
    const elsewhere = files(SRC).filter(
      (file) =>
        !file.startsWith(APP) &&
        /^\s*["']use server["']/m.test(readFileSync(file, "utf8")),
    );
    expect(elsewhere).toEqual([]);
    for (const path of [
      "/manifest.webmanifest",
      "/icon/192",
      "/apple-icon",
      "/favicon.ico",
      "/favicon.icon",
      "/_next/image",
      "/_next/staticx",
      "/none",
    ]) {
      expect(problemOf({ path }), path).toBeNull();
    }
  });

  it("hold for every endpoint of the API", () => {
    const answered = routeFiles
      .map(pathOf)
      .map((path) => new RegExp(`^${path.replaceAll("value", "[^/]+")}$`));
    for (const { path } of endpoints) {
      expect(limitOf(path).by, path).toBe("apiRoute");
      expect(
        answered.some((pattern) => pattern.test(path)),
        path,
      ).toBe(true);
    }
  });

  it("are left out for nothing but files of the build and redirects", async () => {
    const redirects = (await nextConfig.redirects!()).map(({ source }) =>
      source.replace(/:\w+/g, "value"),
    );
    for (const path of [
      "/_next/static/chunk.js",
      "/excalidraw/fonts/Nunito/a.woff2",
      ...redirects,
    ]) {
      expect(limitOf(path).by, path).toBe("static");
    }
    for (const path of [
      "/_next/data/x",
      "/excalidraw/x",
      "/workspaces/a/projekte/b/c/board",
    ]) {
      expect(limitOf(path).by, path).toBe("proxy");
    }
    // The fonts of boards are only there after a build.
    expect([".gitkeep", "excalidraw"]).toEqual(
      expect.arrayContaining(readdirSync(join(process.cwd(), "public"))),
    );
  });

  it("know every service that listens", () => {
    const listening = files(SRC)
      .filter((file) => readFileSync(file, "utf8").includes("createServer("))
      .map((file) => file.slice(SRC.length + 1).split("/")[0]!);
    expect(listening.sort()).toEqual(Object.keys(SERVICES).sort());
    expect(limitOf("/collab/tasks/1").by).toBe("collab");
    expect(readFileSync(join(SRC, "collab/server.ts"), "utf8")).toContain(
      "sessionOrAddressLimit(headers)",
    );
    expect(readFileSync(join(SRC, "preview/server.ts"), "utf8")).toContain(
      "countHtmlRun(",
    );
  });
});

describe("a new route without a limit", () => {
  const GET = async () => new Response();

  it("is found", () => {
    const upload = "/api/v1/projects/value/files";
    expect(problemOf({ path: upload, handlers: { GET } })).toBe(
      "not through apiRoute",
    );
    expect(problemOf({ path: "/api/v1/none", handlers: {} })).toBe(
      "not through apiRoute",
    );
    expect(problemOf({ path: "/api/health", source: "GET" })).toContain(
      "does not call",
    );
    expect(problemOf({ path: "/_next/static/none" })).toBe("belongs to static");
    expect(problemOf({ path: "/neu" })).toBeNull();
    expect(
      problemOf({ path: "/neu" }, { matcher: ["/((?!neu|_next/static/).*)"] }),
    ).toBe("goes past the proxy");
  });
});
