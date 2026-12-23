import { describe, expect, it } from "vitest";
import { isPublicAddress, parseExceptions, parseTarget } from "./address";

describe("isPublicAddress", () => {
  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.31.255.255",
    "192.168.1.1",
    "192.0.2.1",
    "198.18.0.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::127.0.0.1",
    "::ffff:127.0.0.1",
    "::ffff:93.184.216.34",
    "64:ff9b::a00:1",
    "64:ff9b:1::a00:1",
    "2001::1",
    "2001:db8::1",
    "2002:7f00:1::",
    "fc00::1",
    "fd12::1",
    "fe80::1",
    "fe80::1%eth0",
    "ff02::1",
    "100::1",
    "not-an-address",
  ])("refuses %s", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(["1.1.1.1", "93.184.216.34", "172.32.0.1", "2606:4700:4700::1111"])(
    "accepts %s",
    (address) => {
      expect(isPublicAddress(address)).toBe(true);
    },
  );
});

describe("parseTarget", () => {
  const none = new Set<string>();

  it.each([
    "http://2130706433/",
    "http://0177.0.0.1/",
    "http://0x7f.0.0.1/",
    "http://127.1/",
  ])("normalizes %s to the address it means", (url) => {
    expect(parseTarget(url, none).host).toBe("127.0.0.1");
  });

  it.each([
    "ftp://example.org/",
    "file:///etc/passwd",
    "http://user@example.org/",
    "https://user:secret@example.org/",
    "http://example.org:8080/",
    "http://example.org:22/",
    `http://example.org/${"a".repeat(3000)}`,
    "nonsense",
  ])("refuses %s", (url) => {
    expect(() => parseTarget(url, none)).toThrow();
  });

  it("exempts exactly the named host and port", () => {
    const exceptions = parseExceptions("site.test:8080");
    expect(parseTarget("http://site.test:8080/", exceptions).exempt).toBe(true);
    expect(parseTarget("http://site.test/", exceptions).exempt).toBe(false);
    expect(() => parseTarget("http://site.test:8081/", exceptions)).toThrow();
  });

  it.each(["10.0.0.0/8:80", "*.test:80", "*:80", "site.test", "site.test:0"])(
    "takes no exception like %s",
    (value) => {
      expect(() => parseExceptions(value)).toThrow();
    },
  );
});
