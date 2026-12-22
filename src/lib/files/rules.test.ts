import { describe, expect, it } from "vitest";
import {
  contentDisposition,
  deliveryHeaders,
  detectContentType,
  normalizeFileName,
  UNKNOWN_CONTENT_TYPE,
} from "./rules";

const bytes = (text: string) => Buffer.from(text, "latin1");
const PNG = "\x89PNG\r\n\x1a\n\0\0\0\rIHDR";

describe("normalizeFileName", () => {
  it("trims and composes", () => {
    expect(normalizeFileName("  Bericht 1.pdf ")).toBe("Bericht 1.pdf");
    expect(normalizeFileName("U\u0308.txt")).toBe("\u00dc.txt");
    expect(normalizeFileName("x".repeat(255))).toHaveLength(255);
  });

  it("refuses what is no name or could deceive", () => {
    for (const name of [
      "",
      " ",
      ".",
      "..",
      "a/b",
      "..\\b",
      "a\r\nSet-Cookie: x",
      "a\0",
      "a\u2028b",
      "gnp\u202egpj.exe",
      "\ud800",
      "x".repeat(256),
    ]) {
      expect(normalizeFileName(name), JSON.stringify(name)).toBeNull();
    }
  });
});

describe("detectContentType", () => {
  it("knows its types by their content", () => {
    for (const [type, start] of [
      ["image/png", PNG],
      ["image/jpeg", "\xff\xd8\xff\xe0\0\x10JFIF"],
      ["image/gif", "GIF89a\x01\0"],
      ["image/webp", "RIFF\x10\0\0\0WEBPVP8L"],
      ["application/pdf", "%PDF-1.7\n"],
    ] as const) {
      expect(detectContentType(bytes(start))).toBe(type);
    }
  });

  it("takes everything else, active content above all, for bytes", () => {
    for (const start of [
      "",
      "<!doctype html><script>alert(1)</script>",
      '<svg xmlns="http://www.w3.org/2000/svg"/>',
      '<?xml version="1.0"?><a/>',
      "alert(1)",
      // Not at the start.
      ` ${PNG}`,
      "\n%PDF-1.7",
      // Only pretending.
      "\x89PNG\r\n\x1a\n<html>",
      "GIF89",
      "RIFF\x10\0\0\0WAVEfmt ",
      // An image and a page at once.
      "GIF89a/*<ScRiPt>*/=1;alert(1)",
      `${PNG}....<svg onload=x>`,
    ]) {
      expect(detectContentType(bytes(start)), start).toBe(UNKNOWN_CONTENT_TYPE);
    }
  });
});

describe("delivery", () => {
  it("quotes and encodes the name, so that nothing of it reaches the header", () => {
    expect(contentDisposition("attachment", "a.txt")).toBe(
      "attachment; filename=\"a.txt\"; filename*=UTF-8''a.txt",
    );
    const value = contentDisposition(
      "attachment",
      `\u00dc"\\%41';x=(1)*\u{1f600}.html`,
    );
    expect(value).toBe(
      "attachment; filename=\"____41';x=(1)*_.html\"; filename*=UTF-8''%C3%9C%22%5C%2541%27%3Bx%3D%281%29%2A%F0%9F%98%80.html",
    );
    // Throws for characters a header cannot hold.
    expect(new Headers({ "Content-Disposition": value })).toBeTruthy();
  });

  it("shows inline only harmless images, and only when asked", () => {
    const disposition = (contentType: string, inline: boolean) =>
      deliveryHeaders({ name: "a", contentType }, inline)[
        "Content-Disposition"
      ]!.split(";")[0];
    expect(disposition("image/png", true)).toBe("inline");
    expect(disposition("image/png", false)).toBe("attachment");
    for (const type of [
      UNKNOWN_CONTENT_TYPE,
      "application/pdf",
      "text/html",
      "image/svg+xml",
    ]) {
      expect(disposition(type, true), type).toBe("attachment");
    }
  });

  it("forbids guessing and scripts whatever the type", () => {
    expect(
      deliveryHeaders({ name: "a", contentType: UNKNOWN_CONTENT_TYPE }, true),
    ).toMatchObject({
      "Content-Type": UNKNOWN_CONTENT_TYPE,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": expect.stringMatching(
        /default-src 'none'.*sandbox/,
      ),
    });
  });
});
