import { describe, expect, it } from "vitest";
import { isInstanceDomain, normalizeDomainName } from "./domain-name";

describe("normalizeDomainName", () => {
  it("lowers, converts to Punycode and drops the dot at the end", () => {
    expect(normalizeDomainName(" Docs.Example.COM. ")).toBe("docs.example.com");
    expect(normalizeDomainName("büro.example")).toBe("xn--bro-hoa.example");
  });

  it.each([
    "",
    "localhost",
    "example",
    "127.0.0.1",
    "0x7f.1",
    "[::1]",
    "::1",
    "*.example.com",
    "https://example.com",
    "example.com:443",
    "example.com/a",
    "a@example.com",
    "a b.example.com",
    "example.com..",
    "-a.example.com",
    "a_b.example.com",
    "%61.example.com",
    "1.2.3.example.4",
    `${"a".repeat(64)}.example`,
    `${"a.".repeat(130)}example`,
  ])("refuses %j", (input) => expect(normalizeDomainName(input)).toBeNull());
});

it("knows the domain of the instance with everything below and above it, and the second one", () => {
  const url = new URL("https://app.firma.example:8443");
  const second = new URL("https://html.other.example:8443");
  for (const name of [
    "app.firma.example",
    "a.app.firma.example",
    "firma.example",
    "html.other.example",
  ]) {
    expect(isInstanceDomain(name, url, second), name).toBe(true);
  }
  for (const name of [
    "docs.firma.example",
    "myapp.firma.example",
    "docs.other.example",
  ]) {
    expect(isInstanceDomain(name, url, second), name).toBe(false);
  }
  expect(isInstanceDomain("html.other.example", url, null)).toBe(false);
});
