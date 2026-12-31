import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { connect, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { IMAGE_MAX_BYTES } from "@/lib/link-previews/protocol";
import { DEFAULT_OPTIONS, fetchPreview, type PreviewOptions } from "./preview";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const PUBLIC = "93.184.216.34";

let requests: { path: string; headers: IncomingHttpHeaders }[] = [];
let connections = 0;
const dialled: string[] = [];

const page = (head: string) =>
  `<!doctype html><html><head>${head}</head><body>x</body></html>`;
const titled = (extra = "") => page(`<title>Title</title>${extra}`);

const server = createServer((request, response) => {
  const path = request.url ?? "/";
  requests.push({ path, headers: request.headers });
  const html = (body: string | Buffer, type = "text/html", more = {}) => {
    response.writeHead(200, { "Content-Type": type, ...more });
    response.end(body);
  };
  const image = (body: string | Buffer, type = "image/png") => html(body, type);
  const redirect = (location: string, more = {}) => {
    response.writeHead(302, { Location: location, ...more });
    response.end();
  };
  const url = new URL(path, "http://site.test");
  switch (url.pathname) {
    case "/page":
      return html(
        page(
          `<base href="/assets/"><meta property="og:title" content=" A &lt;script&gt;alert(1)&lt;/script&gt;\n  title ">` +
            `<meta name="description" content="Words"><meta property="og:site_name" content="Site">` +
            `<meta property="og:image" content="image.png"><link rel="icon" href="/image.png">`,
        ),
      );
    case "/image.png":
    case "/assets/image.png":
      return image(PNG);
    case "/with-image":
      return html(
        titled(
          `<meta property="og:image" content="${url.searchParams.get("src")}">`,
        ),
      );
    case "/image.svg":
      return image(
        '<svg xmlns="http://www.w3.org/2000/svg"/>',
        "image/svg+xml",
      );
    case "/disguised.png":
      return image("<html><script>alert(1)</script></html>");
    case "/big.png":
      return image(Buffer.concat([PNG, Buffer.alloc(IMAGE_MAX_BYTES)]));
    case "/bomb":
      return html(
        gzipSync(titled() + " ".repeat(10 * 1024 * 1024)),
        "text/html",
        {
          "Content-Encoding": "gzip",
        },
      );
    case "/bomb.png":
      return html(
        gzipSync(Buffer.concat([PNG, Buffer.alloc(IMAGE_MAX_BYTES)])),
        "image/png",
        { "Content-Encoding": "gzip" },
      );
    case "/charset":
      return html(
        Buffer.from("<title>Gr\xfc\xdfe</title>", "latin1"),
        "text/html; charset=windows-1252",
      );
    case "/meta-charset":
      return html(
        Buffer.from(
          '<meta charset="iso-8859-1"><title>\xe9t\xe9</title>',
          "latin1",
        ),
      );
    case "/json":
      return html("{}", "application/json");
    case "/empty":
      return html(page(""));
    case "/cookie":
      return redirect("/page", { "Set-Cookie": "session=1" });
    case "/to":
      return redirect(url.searchParams.get("url") ?? "/");
    case "/loop":
      return redirect("/loop");
    case "/endless":
    case "/endless.png": {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.write(url.pathname === "/endless" ? titled() : PNG);
      const chunk = Buffer.alloc(64 * 1024, " ");
      const fill = () => {
        while (!response.destroyed && response.write(chunk));
      };
      response.on("drain", fill);
      return fill();
    }
    case "/trickle": {
      response.writeHead(200, { "Content-Type": "text/html" });
      const timer = setInterval(() => response.write(" "), 20);
      response.on("close", () => clearInterval(timer));
      return;
    }
    case "/silent":
      return;
    default:
      response.writeHead(404);
      response.end();
  }
});
server.on("connection", () => connections++);

let port: number;
let site: string;
let options: PreviewOptions;

const listen = (target: Server) =>
  new Promise<number>((resolve) =>
    target.listen(0, "127.0.0.1", () =>
      resolve((target.address() as AddressInfo).port),
    ),
  );

beforeAll(async () => {
  port = await listen(server);
  site = `http://site.test:${port}`;
  options = {
    ...DEFAULT_OPTIONS,
    totalTimeoutMs: 1_000,
    headerTimeoutMs: 500,
    exceptions: new Set([`site.test:${port}`]),
    resolve: async (host) =>
      ({
        "site.test": ["127.0.0.1"],
        "public.test": [PUBLIC],
        "private.test": ["10.0.0.1"],
        "mixed.test": [PUBLIC, "127.0.0.1"],
      })[host] ?? Promise.reject(new Error("unknown")),
    dial: (address, targetPort) => {
      dialled.push(`${address}:${targetPort}`);
      return connect({ host: address, port: targetPort });
    },
  };
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  requests = [];
  connections = 0;
  dialled.length = 0;
});

const reason = async (url: string, override?: Partial<PreviewOptions>) => {
  const result = await fetchPreview(url, { ...options, ...override });
  return result.status === "ok" ? "ok" : result.reason;
};
const ok = async (path: string) => {
  const result = await fetchPreview(`${site}${path}`, options);
  if (result.status !== "ok") throw new Error(result.reason);
  return result;
};

describe("blocked targets", () => {
  it.each([
    "http://127.0.0.1/",
    "http://2130706433/",
    "http://0177.0.0.1/",
    "http://0x7f000001/",
    "http://10.0.0.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::]/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::127.0.0.1]/",
    "http://[64:ff9b::7f00:1]/",
    "http://[2002:7f00:1::]/",
    "http://[fd00::1]/",
    "http://[fe80::1]/",
    "http://private.test/",
    "https://private.test/",
    "http://mixed.test/",
  ])("never connects to %s", async (url) => {
    expect(await reason(url)).toBe("blocked-address");
    expect(dialled).toEqual([]);
  });

  it.each([
    "http://127.0.0.1/",
    "http://private.test/",
    "http://[::ffff:127.0.0.1]/",
  ])("does not follow a redirect to %s", async (target) => {
    const url = `${site}/to?url=${encodeURIComponent(target)}`;
    expect(await reason(url)).toBe("blocked-address");
    expect(dialled).toEqual([`127.0.0.1:${port}`]);
  });

  it("refuses a redirect to another port or with a password", async () => {
    expect(await reason(`${site}/to?url=http://public.test:25/`)).toBe(
      "blocked-address",
    );
    const withPassword = new URL("http://public.test/");
    withPassword.username = "a";
    withPassword.password = "b";
    expect(await reason(`${site}/to?url=${withPassword}`)).toBe("invalid-url");
  });

  it("resolves a name once and connects to what it checked", async () => {
    let lookups = 0;
    const asked: string[] = [];
    await reason("http://public.test/", {
      resolve: async () => (lookups++ === 0 ? [PUBLIC] : ["127.0.0.1"]),
      dial: (address) => {
        asked.push(address);
        return connect({ host: "127.0.0.1", port });
      },
    });
    expect(lookups).toBe(1);
    expect(asked).toEqual([PUBLIC]);
  });

  it("sends nothing when the connected peer is not the checked public one", async () => {
    const result = await reason("http://public.test/", {
      dial: () => connect({ host: "127.0.0.1", port }),
    });
    expect(result).toBe("blocked-address");
    expect(requests).toEqual([]);
  });

  it("refuses a certificate nobody signed", async () => {
    const directory = mkdtempSync(join(tmpdir(), "fetcher-tls-"));
    const key = join(directory, "key.pem");
    const cert = join(directory, "cert.pem");
    execFileSync(
      "openssl",
      [
        ..."req -x509 -newkey rsa:2048 -nodes -days 1".split(" "),
        ...[
          "-subj",
          "/CN=site.test",
          "-addext",
          "subjectAltName=DNS:site.test",
        ],
        ...["-keyout", key, "-out", cert],
      ],
      { stdio: "ignore" },
    );
    let served = 0;
    const tls = createTlsServer(
      { key: readFileSync(key), cert: readFileSync(cert) },
      (_, response) => {
        served++;
        response.end();
      },
    );
    rmSync(directory, { recursive: true });
    const tlsPort = await listen(tls);
    expect(
      await reason(`https://site.test:${tlsPort}/`, {
        exceptions: new Set([`site.test:${tlsPort}`]),
      }),
    ).toBe("tls-failed");
    expect(served).toBe(0);
    tls.close();
  });
});

describe("content", () => {
  it("reads the head as plain text and the pictures by their content", async () => {
    const result = await ok("/page");
    expect(result).toMatchObject({
      title: "A <script>alert(1)</script> title",
      description: "Words",
      siteName: "Site",
      image: { contentType: "image/png", data: PNG.toString("base64") },
      icon: { contentType: "image/png" },
    });
    expect(requests.map((r) => r.path)).toContain("/assets/image.png");
  });

  it.each([
    "/image.svg",
    "/disguised.png",
    "/big.png",
    "/bomb.png",
    "/endless.png",
    "http://private.test/image.png",
    "data:image/png;base64,AAAA",
  ])("keeps the preview without the picture %s", async (src) => {
    const result = await ok(`/with-image?src=${encodeURIComponent(src)}`);
    expect(result).toMatchObject({ title: "Title", image: null });
    expect(dialled.every((target) => target === `127.0.0.1:${port}`)).toBe(
      true,
    );
  });

  it("decodes the declared character set", async () => {
    expect((await ok("/charset")).title).toBe("Grüße");
    expect((await ok("/meta-charset")).title).toBe("été");
  });

  it.each(["/endless", "/bomb"])(
    "stops reading %s at the limit",
    async (path) => {
      expect((await ok(path)).title).toBe("Title");
    },
  );

  it.each([
    ["/trickle", "timeout"],
    ["/silent", "timeout"],
    ["/json", "not-html"],
    ["/missing", "http-error"],
    ["/empty", "no-metadata"],
    ["/loop", "too-many-redirects"],
  ])("answers %s with %s", async (path, expected) => {
    expect(await reason(`${site}${path}`)).toBe(expected);
  });

  it("reports an unknown name and a closed port", async () => {
    expect(await reason("http://unknown.test/")).toBe("dns-failed");
    expect(
      await reason("http://public.test/", {
        dial: () => connect({ host: "127.0.0.1", port: 1 }),
      }),
    ).toBe("connect-failed");
  });

  it("sends a neutral agent and neither cookies nor referer", async () => {
    await ok("/cookie");
    expect(requests.length).toBeGreaterThan(2);
    for (const { headers } of requests) {
      expect(headers.cookie).toBeUndefined();
      expect(headers.referer).toBeUndefined();
      expect(headers.authorization).toBeUndefined();
      expect(headers["user-agent"]).not.toMatch(/qatlas-one/i);
    }
    expect(connections).toBe(requests.length);
  });
});
