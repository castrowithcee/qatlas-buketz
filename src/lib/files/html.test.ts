import { describe, expect, it } from "vitest";
import {
  findMissing,
  htmlPageHeaders,
  htmlRunHeaders,
  withoutConnections,
} from "./html";

async function delivered(html: string | Uint8Array, size = Infinity) {
  const bytes = Buffer.from(html);
  async function* chunks() {
    for (let at = 0; at < bytes.length; at += size) {
      yield bytes.subarray(at, Math.min(at + size, bytes.length));
      if (size === Infinity) return;
    }
  }
  const parts: Uint8Array[] = [];
  for await (const part of withoutConnections(chunks())) parts.push(part);
  return Buffer.concat(parts).toString("utf8");
}

describe("an HTML file as a page", () => {
  it("gets an origin of its own, no script and nothing from elsewhere", () => {
    const headers = htmlPageHeaders("a.html", "https://app.test");
    const policy = headers["Content-Security-Policy"]!;
    expect(policy.split("; ").sort()).toEqual([
      "base-uri 'none'",
      "default-src 'none'",
      "font-src data:",
      "form-action 'none'",
      "frame-ancestors https://app.test",
      "img-src data:",
      "sandbox",
      "style-src 'unsafe-inline'",
    ]);
    expect(headers).toMatchObject({
      "Content-Type": "text/html; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "private, no-store",
      "X-DNS-Prefetch-Control": "off",
      "Connection-Allowlist": "()",
    });
  });

  it("holds no tag that connects, however it is written or cut in two", async () => {
    const html = `<!doctype html><html><head><LINK rel=prerender href="https://a.test">
<link
rel=preconnect href=//b.test><link/rel=dns-prefetch href=//c.test><meta http-equiv=refresh content=0>
</head><body>\u00e4\u20ac\u{1f600}<iframe srcdoc="&lt;link rel=prefetch>"></iframe ><svg><link rel=x></svg></body></html>`;
    for (const size of [1, 2, 3, 7, 16, Infinity]) {
      const page = await delivered(html, size);
      expect(page, String(size)).not.toMatch(/<\/?(?:link|meta|iframe)/i);
      expect(page).toContain("\u00e4\u20ac\u{1f600}<noembed srcdoc=");
      expect(page).toContain("</noembed ><svg><basefont rel=x></svg>");
    }
  });

  it("keeps everything else as it stands there", async () => {
    const html = `<head><title>&lt;link></title><style>a{color:red}</style></head><link-card>x</link-card><a href="https://a.test">1 < 2</a><`;
    for (const size of [1, 5, Infinity]) {
      expect(await delivered(html, size)).toBe(html);
    }
    expect(await delivered("")).toBe("");
  });

  it("cannot choose another encoding, in which other bytes are tags", async () => {
    const utf16 = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from("<link rel=prerender href=//a.test>", "utf16le"),
    ]);
    const page = Buffer.from(await delivered(utf16));
    expect([...page.subarray(0, 3)]).toEqual([0xef, 0xbf, 0xbd]);
    expect(await delivered("+ADw-link+AD4-")).toBe("+ADw-link+AD4-");
  });
});

describe("an HTML file that runs", () => {
  const headers = htmlRunHeaders("a.html", "https://app.test");

  it("gets its own scripts, but neither a way out nor a right beyond that", () => {
    const policy = headers["Content-Security-Policy"]!;
    expect(policy.split("; ").sort()).toEqual([
      "base-uri 'none'",
      "connect-src 'none'",
      "default-src 'none'",
      "font-src data:",
      "form-action 'none'",
      "frame-ancestors https://app.test",
      "img-src data: blob:",
      "media-src data: blob:",
      "sandbox allow-scripts",
      "script-src 'unsafe-inline' data:",
      "style-src 'unsafe-inline' data:",
      "webrtc 'block'",
      "worker-src 'none'",
    ]);
    expect(headers).toMatchObject({
      "Content-Type": "text/html; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-store",
      "X-DNS-Prefetch-Control": "off",
      "Connection-Allowlist": "();webrtc=block",
      "Cross-Origin-Resource-Policy": "same-origin",
    });
  });

  it("gets no feature of the browser", () => {
    const features = headers["Permissions-Policy"]!.split(", ");
    expect(features).toEqual(
      expect.arrayContaining(["camera=()", "fullscreen=()", "autoplay=()"]),
    );
    expect(new Set(features).size).toBe(features.length);
    for (const feature of features) expect(feature).toMatch(/^[a-z-]+=\(\)$/);
  });
});

describe("what is missing of an HTML file", () => {
  const NOTHING = { scripts: false, loaded: false };

  it("names scripts, but no data and nothing in a comment", () => {
    for (const html of [
      "<script>1</script>",
      '<SCRIPT\nsrc="a.js"></SCRIPT>',
      '<p>a</p><button class="a" onclick="b()">b</button>',
    ]) {
      expect(findMissing(html), html).toEqual({ scripts: true, loaded: false });
    }
    for (const html of [
      '<script type="application/ld+json">{}</script>',
      "<!-- <script>1</script> -->",
      "<p>on = off, &lt;script></p><scripted-x></scripted-x>",
    ]) {
      expect(findMissing(html), html).toEqual(NOTHING);
    }
  });

  it("names what would be loaded, but no link and nothing in the file itself", () => {
    for (const html of [
      '<img alt="" src="https://a.test/b.png">',
      "<img src=bild.png>",
      '<link rel="stylesheet" href="a.css">',
      '<style>@import "a.css";</style>',
      "<div style=\"background:url('//a.test/b.png')\"></div>",
      '<iframe srcdoc="x"></iframe>',
    ]) {
      expect(findMissing(html).loaded, html).toBe(true);
    }
    for (const html of [
      '<a href="https://a.test/bild.png">https://a.test</a>',
      '<img src="data:image/png;base64,AA//"><img src=""><img data-src="a.png">',
      '<style>a{fill:url(#b);background:url("data:image/png;base64,AA")}</style>',
      '<link rel="canonical" href="https://a.test"><svg xmlns="http://www.w3.org/2000/svg"></svg>',
      "<!-- <img src=a.png> -->",
    ]) {
      expect(findMissing(html), html).toEqual(NOTHING);
    }
    expect(findMissing(`<script>x = '<img src="a.png">'</script>`).loaded).toBe(
      false,
    );
  });

  it("takes no longer for a text that was made to be slow", () => {
    const LONG = 1_000_000;
    const start = performance.now();
    for (const text of [
      "<!--",
      "<script",
      "<script ",
      "<a on",
      " ona",
      "<img ",
      " src",
      "url(",
      "@import ",
      "<link ",
      "<iframe",
    ]) {
      findMissing(text.repeat(LONG / text.length));
      findMissing(`<img${text}${" ".repeat(LONG)}`);
      findMissing(`<a ${text}=${" ".repeat(LONG)}`);
    }
    expect(performance.now() - start).toBeLessThan(10_000);
  });
});
