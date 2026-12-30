import { createServer } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { requestCalendar } from "@/lib/link-previews/fetcher-client";
import { MAX_CALENDAR_BYTES } from "@/lib/link-previews/protocol";
import { fetchCalendar } from "./calendar";
import { DEFAULT_OPTIONS, type PreviewOptions } from "./preview";
import { createFetcherServer } from "./server";

const CALENDAR = "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n";
const PUBLIC = "93.184.216.34";
const SECRET = "secret-7f3k";

let asked: string[] = [];
const dialled: string[] = [];
const site = createServer((request, response) => {
  asked.push(request.url!);
  const url = new URL(request.url!, "http://site.test");
  const send = (body: string | Buffer, headers = {}) => {
    response.writeHead(200, { "Content-Type": "text/plain", ...headers });
    response.end(body);
  };
  switch (url.pathname) {
    case "/calendar.ics":
      return send(CALENDAR);
    case "/zipped":
      return send(gzipSync(CALENDAR), { "Content-Encoding": "gzip" });
    case "/just-fits":
      return send("x".repeat(MAX_CALENDAR_BYTES));
    case "/too-large":
      return send("x".repeat(MAX_CALENDAR_BYTES + 1));
    case "/bomb":
      return send(gzipSync(Buffer.alloc(4 * MAX_CALENDAR_BYTES)), {
        "Content-Encoding": "gzip",
      });
    case "/to":
      response.writeHead(302, { Location: url.searchParams.get("url")! });
      return response.end();
    case "/hops": {
      const left = Number(url.searchParams.get("left"));
      response.writeHead(302, {
        Location: left > 1 ? `/hops?left=${left - 1}` : "/calendar.ics",
      });
      return response.end();
    }
    case "/silent":
      return;
    default:
      response.writeHead(404);
      response.end();
  }
});

let options: PreviewOptions;
let at: string;
const listen = async (server: typeof site) => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
};

beforeAll(async () => {
  const port = await listen(site);
  at = `http://site.test:${port}`;
  options = {
    ...DEFAULT_OPTIONS,
    totalTimeoutMs: 1_000,
    headerTimeoutMs: 500,
    // The one target that needs no https and may be private.
    exceptions: new Set([`site.test:${port}`]),
    resolve: async (host) =>
      ({
        "site.test": ["127.0.0.1"],
        "public.test": [PUBLIC],
        "private.test": ["10.0.0.1"],
      })[host] ?? Promise.reject(new Error("unknown")),
    dial: (address, targetPort) => {
      dialled.push(`${address}:${targetPort}`);
      return connect({ host: address, port: targetPort });
    },
  };
});
afterAll(() => {
  site.closeAllConnections();
  site.close();
});
beforeEach(() => {
  asked = [];
  dialled.length = 0;
});

const fetched = (address: string) => fetchCalendar(address, options);
const unavailable = (reason: string) => ({ status: "unavailable", reason });
const to = (url: string) => `${at}/to?url=${encodeURIComponent(url)}`;

describe("fetching a calendar", () => {
  it("takes it whatever type its server names, also compressed", async () => {
    for (const path of ["/calendar.ics", "/zipped", "/hops?left=3"]) {
      expect(await fetched(at + path)).toEqual({
        status: "ok",
        data: Buffer.from(CALENDAR),
      });
    }
  });

  it("follows three redirects", async () => {
    expect(await fetched(`${at}/hops?left=4`)).toEqual(
      unavailable("too-many-redirects"),
    );
    expect(asked).toHaveLength(4);
  });

  it("refuses more than 5 MB instead of cutting it off", async () => {
    const whole = await fetched(`${at}/just-fits`);
    expect(whole.status === "ok" && whole.data.length).toBe(MAX_CALENDAR_BYTES);
    for (const path of ["/too-large", "/bomb"]) {
      expect(await fetched(at + path)).toEqual(unavailable("too-large"));
    }
  });

  it("speaks only https, also after a redirect", async () => {
    for (const address of [
      "http://public.test/a.ics",
      to("http://public.test/a.ics"),
    ]) {
      expect(await fetched(address)).toEqual(unavailable("insecure"));
    }
    expect(dialled.filter((it) => it.startsWith(PUBLIC))).toEqual([]);
  });

  it.each([
    "https://127.0.0.1/",
    "https://[::1]/",
    "https://169.254.169.254/latest",
    "https://private.test/",
    "https://unknown.test/",
    "https://public.test:8443/",
    ["https://user:word", "public.test/"].join("@"),
  ])(
    "reaches nothing private at %s, and says no more than of an unknown name",
    async (address) => {
      expect(await fetched(address)).toEqual(unavailable("unreachable"));
      expect(dialled).toEqual([]);
      expect(await fetched(to(address))).toEqual(unavailable("unreachable"));
      expect(dialled).toHaveLength(1);
    },
  );

  it("gives up in time and tells of a refusal", async () => {
    expect(await fetched(`${at}/silent`)).toEqual(unavailable("timeout"));
    expect(await fetched(`${at}/gone`)).toEqual(unavailable("http-error"));
  });
});

describe("asking the service for a calendar", () => {
  const printed: string[] = [];
  let server: ReturnType<typeof createFetcherServer>;
  let baseUrl: string;

  beforeAll(async () => {
    vi.spyOn(console, "log").mockImplementation((line: string) => {
      printed.push(line);
    });
    server = createFetcherServer(options);
    baseUrl = `http://127.0.0.1:${await listen(server)}`;
  });
  afterAll(() => {
    vi.restoreAllMocks();
    server.closeAllConnections();
    server.close();
  });
  const ask = (url: string) => requestCalendar(url, { baseUrl });

  it("gives the calendar as it is, or the reason", async () => {
    expect(await ask(`${at}/calendar.ics`)).toEqual({
      kind: "ok",
      data: Buffer.from(CALENDAR),
    });
    expect(await ask(`${at}/gone`)).toEqual({
      kind: "unavailable",
      reason: "http-error",
    });
    // A whole calendar of the largest size passes.
    const { kind } = await ask(`${at}/just-fits`);
    expect(kind).toBe("ok");
  });

  it("writes nothing of an address into the log, also not where a redirect leads", async () => {
    printed.length = 0;
    await ask(`https://${SECRET}.test/${SECRET}?key=${SECRET}`);
    await ask(to(`https://private.test/${SECRET}`));
    await ask(`${at}/${SECRET}`);
    expect(printed).toHaveLength(3);
    expect(printed.join()).not.toMatch(
      new RegExp(`${SECRET}|site\\.test|private\\.test`),
    );
  });

  it("tells a service of an older version from one that is busy", async () => {
    let status = 404;
    const older = createServer((request, response) => {
      request.resume();
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end('{"status":"not-found"}');
    });
    const url = `http://127.0.0.1:${await listen(older)}`;
    const answer = () => requestCalendar("https://a.test/", { baseUrl: url });
    expect(await answer()).toEqual({ kind: "unsupported" });
    status = 503;
    expect(await answer()).toEqual({ kind: "retry" });
    status = 200;
    expect(await answer()).toEqual({ kind: "retry" });
    older.close();
    expect(
      await requestCalendar("https://a.test/", {
        baseUrl: "http://127.0.0.1:1",
      }),
    ).toEqual({ kind: "retry" });
  });
});
