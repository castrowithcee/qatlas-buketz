import { createServer as createHttpServer } from "node:http";
import { createServer, type AddressInfo, type Server } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkDatabase,
  checkLiveEditing,
  checkMail,
  checkScanner,
  checkStorage,
} from "./probes";

const queryInTime = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ queryInTime }));

const SECRET = "geheim-7f3a";
const HOST = "server-7f3a.invalid";
let logged: string[];
let server: Server | undefined;

beforeEach(() => {
  logged = [];
  vi.spyOn(console, "log").mockImplementation((line) => {
    logged.push(String(line));
  });
});
afterEach(() => {
  // Whatever fails, neither where nor with what reaches the log.
  expect(logged.join("\n")).not.toMatch(/7f3a|127\.0\.0\.1/);
  server?.close();
  server = undefined;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const listen = async (made: Server) => {
  server = made;
  await new Promise<void>((resolve) => made.listen(0, "127.0.0.1", resolve));
  return (made.address() as AddressInfo).port;
};
const failure = (fields: object) =>
  Object.assign(new Error(`${HOST} ${SECRET}`), fields);

describe("the database", () => {
  it("tells how long it takes, or that it does not answer", async () => {
    queryInTime.mockResolvedValue({ rows: [] });
    expect(await checkDatabase()).toEqual({ responseMs: expect.any(Number) });
    queryInTime.mockRejectedValue(failure({ code: "ECONNREFUSED" }));
    expect(await checkDatabase()).toEqual({ reason: "database_no_answer" });
  });
});

describe("the storage", () => {
  it.each([
    [{ code: "ENOSPC" }, "storage_full"],
    [{ code: "EROFS" }, "storage_not_writable"],
    [{ code: "EACCES" }, "storage_not_writable"],
    [{ code: "EIO" }, "storage_no_answer"],
    [{ code: "ENOTFOUND" }, "storage_no_answer"],
    [{ $metadata: { httpStatusCode: 403 } }, "storage_refused"],
    [{ $metadata: { httpStatusCode: 404 } }, "storage_refused"],
    [{ $metadata: { httpStatusCode: 503 } }, "storage_no_answer"],
  ])("fails with %o as %s", async (fields, reason) => {
    const check = () => Promise.reject(failure(fields));
    expect(await checkStorage(() => ({ check }))).toEqual({ reason });
  });

  it("tells what is left, or that its values do not fit", async () => {
    const check = async () => ({ freeBytes: 7 });
    expect(await checkStorage(() => ({ check }))).toEqual({ freeBytes: 7 });
    expect(
      await checkStorage(() => {
        throw failure({});
      }),
    ).toEqual({ reason: "storage_misconfigured" });
  });
});

describe("the virus scan", () => {
  it("is off, away or tells its signatures", async () => {
    const signaturesFrom = new Date();
    const ask = async () => ({ engine: "1", signaturesFrom });
    vi.stubEnv("VIRUS_SCAN", "0");
    expect(await checkScanner(ask)).toEqual({ reason: "scan_off" });
    vi.stubEnv("VIRUS_SCAN", "ja");
    expect(await checkScanner(ask)).toEqual({ reason: "scan_misconfigured" });
    vi.stubEnv("VIRUS_SCAN", "1");
    expect(await checkScanner(ask)).toEqual({ signaturesFrom });
    expect(
      await checkScanner(() => Promise.reject(failure({ code: "ENOTFOUND" }))),
    ).toEqual({ reason: "scan_no_answer" });
  });
});

describe("live editing", () => {
  it("answers its health check or not", async () => {
    const http = createHttpServer((request, response) =>
      response.writeHead(request.url === "/health" ? 200 : 404).end(),
    );
    const url = `http://127.0.0.1:${await listen(http)}`;
    expect(await checkLiveEditing(url)).toEqual({ reason: null });
    http.close();
    http.closeAllConnections();
    expect(await checkLiveEditing(url)).toEqual({ reason: "live_no_answer" });
  });
});

describe("mail", () => {
  /** A mail server that takes only the password "richtig". */
  const mailServer = (greeting = "220 mail\r\n") =>
    listen(
      createServer((socket) => {
        socket.on("error", () => undefined);
        socket.write(greeting);
        socket.on("data", (data) => {
          const line = data.toString();
          if (line.startsWith("EHLO")) {
            socket.write("250-mail\r\n250 AUTH PLAIN\r\n");
          } else if (line.startsWith("AUTH PLAIN")) {
            const right = Buffer.from(line.split(" ")[2]!, "base64")
              .toString()
              .endsWith("\0richtig");
            socket.write(right ? "235 ok\r\n" : `535 ${SECRET}\r\n`);
          } else socket.end("221 bye\r\n");
        });
      }),
    );
  const configure = (port: number, password = "") => {
    vi.stubEnv("SMTP_HOST", "127.0.0.1");
    vi.stubEnv("SMTP_PORT", String(port));
    vi.stubEnv("SMTP_SECURE", "false");
    vi.stubEnv("SMTP_USER", password && "wir");
    vi.stubEnv("SMTP_PASSWORD", password);
    vi.stubEnv("MAIL_FROM", "wir@example.org");
  };

  it("signs in", async () => {
    configure(await mailServer(), "richtig");
    expect(await checkMail()).toEqual({ reason: null });
  });

  it("tells a refused sign-in from a server that is away or silent", async () => {
    configure(await mailServer(), SECRET);
    expect(await checkMail()).toEqual({ reason: "mail_login_refused" });
    server!.close();
    configure(await mailServer(""), "richtig");
    expect(await checkMail(100)).toEqual({ reason: "mail_no_answer" });
    configure(1);
    expect(await checkMail()).toEqual({ reason: "mail_no_answer" });
  });

  it("is not set up, or not completely", async () => {
    configure(25);
    vi.stubEnv("SMTP_HOST", "");
    expect(await checkMail()).toEqual({ reason: "mail_not_configured" });
    vi.stubEnv("SMTP_HOST", HOST);
    vi.stubEnv("SMTP_USER", "wir");
    expect(await checkMail()).toEqual({ reason: "mail_misconfigured" });
    vi.stubEnv("SMTP_USER", "");
    vi.stubEnv("SMTP_PORT", "viele");
    expect(await checkMail()).toEqual({ reason: "mail_misconfigured" });
  });
});
