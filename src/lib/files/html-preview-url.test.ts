import { afterEach, describe, expect, it, vi } from "vitest";
import { isHtmlPreviewHost, readHtmlPreviewUrl } from "./html-preview-url";

const read = (
  preview: string | undefined,
  own = "https://qatlas-one.example.com",
) =>
  readHtmlPreviewUrl({
    PUBLIC_URL: own,
    BETTER_AUTH_SECRET: "x".repeat(32),
    HTML_PREVIEW_URL: preview,
  });

describe("the address of the second domain", () => {
  it("is optional", () => {
    for (const none of [undefined, "", "  "]) expect(read(none)).toBeNull();
  });

  it("may be any domain that has nothing in common with that of the app", () => {
    for (const [preview, own, origin = preview] of [
      ["https://qatlas-one-html.net", undefined],
      [
        "https://html.other-example.com/",
        undefined,
        "https://html.other-example.com",
      ],
      [
        "https://HTML.Example.NET.:8443",
        undefined,
        "https://html.example.net:8443",
      ],
      ["https://bücher.de", undefined, "https://xn--bcher-kva.de"],
      ["https://example.com.net", undefined],
      ["https://html.net", "http://qatlas-one.example.com"],
      // Different sites for a browser, and what the tests of the stack use.
      ["http://localhost:3002", "http://127.0.0.1:3000"],
      ["http://b.localhost", "http://a.localhost"],
      ["http://10.0.0.1", "http://192.168.0.1"],
      ["http://[::1]:3002", "http://[::2]"],
    ] as [string, string | undefined, string?][]) {
      expect(read(preview, own)?.origin, preview).toBe(origin);
    }
  });

  it("is refused where a browser could take both for one site", () => {
    for (const [preview, own] of [
      ["https://qatlas-one.example.com"],
      ["https://qatlas-one.example.com:8443"],
      ["https://QATLAS-ONE.example.com."],
      ["https://qatlas-one.example.com", "https://qatlas-one.example.com."],
      ["https://html.qatlas-one.example.com"],
      ["https://example.com"],
      ["https://html.example.com"],
      ["https://a.b.example.com"],
      ["https://html.bücher.de", "https://xn--bcher-kva.de"],
      // Too strict on purpose, without a list of such endings.
      ["https://html.co.uk", "https://qatlas-one.co.uk"],
      ["https://html.host", "https://host"],
      ["https://host", "https://a.b.host"],
      ["http://127.0.0.1:3002", "http://127.0.0.1:3000"],
      ["http://127.1:3002", "http://127.0.0.1:3000"],
      ["http://localhost:3002", "http://localhost:3000"],
      ["http://html.localhost", "http://localhost"],
      ["http://[0:0::1]:3002", "http://[::1]"],
    ] as [string, string?][]) {
      expect(() => read(preview, own), `${preview} ${own}`).toThrow(
        /HTML_PREVIEW_URL .*entirely different domain/,
      );
    }
  });

  it("is refused where it is no address of a whole domain", () => {
    for (const [preview, why] of [
      ["html.example.net", "not a valid URL"],
      ["localhost:3002", "http or https"],
      ["ftp://html.net", "http or https"],
      ["https://html.net/pfad", "without path"],
      ["https://html.net?", "without path"],
      ["https://html.net/?a=1", "without path"],
      ["https://html.net#a", "without path"],
      ["https://user:pass@html", "credentials"],
      ["https://*.html.net", "host name"],
      ["https://a;script-src.net", "host name"],
      ["https://html.net..", "host name"],
      ["http://html.net", "must use https"],
    ] as const) {
      expect(() => read(preview), preview).toThrow(why);
    }
  });
});

describe("a request through the second domain", () => {
  const isHost = (headers: Record<string, string>) =>
    isHtmlPreviewHost(new Headers(headers));
  afterEach(() => void vi.unstubAllEnvs());

  it("is known by its host, however that is written", () => {
    vi.stubEnv("PUBLIC_URL", "https://app.test");
    vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
    vi.stubEnv("HTML_PREVIEW_URL", "");
    expect(isHost({ host: "html.example" })).toBe(false);
    vi.stubEnv("HTML_PREVIEW_URL", "https://html.example:8443");
    for (const host of [
      "html.example",
      "html.example:8443",
      "HTML.example.:443",
    ]) {
      expect(isHost({ host }), host).toBe(true);
    }
    for (const forwarded of ["html.example", "app.test, html.example:8443"]) {
      expect(
        isHost({ host: "app:3000", "x-forwarded-host": forwarded }),
        forwarded,
      ).toBe(true);
    }
    for (const host of [
      "app.test",
      "x.html.example",
      "html.example.net",
      "",
      "?",
    ]) {
      expect(isHost({ host }), host).toBe(false);
    }
    expect(isHost({})).toBe(false);
  });
});
