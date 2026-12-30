import { expect, it } from "vitest";
import {
  APP_ADDRESS_MAX_LENGTH,
  checkAppAddress,
  readAppAddress,
} from "./address-rules";

const id = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";

it("takes small letters, digits and single hyphens", () => {
  for (const [chosen, address] of [
    ["lager", "lager"],
    [" Kunden-Portal ", "kunden-portal"],
    ["24-7", "24-7"],
    ["a".repeat(APP_ADDRESS_MAX_LENGTH), "a".repeat(APP_ADDRESS_MAX_LENGTH)],
  ] as const) {
    expect(checkAppAddress(chosen)).toEqual({ status: "ok", address });
    expect(readAppAddress(address)).toBe(address);
  }
});

it("refuses everything else, what could be an id and words of Qatlas One", () => {
  for (const chosen of [
    "",
    "a",
    "a".repeat(APP_ADDRESS_MAX_LENGTH + 1),
    "größe",
    "mein lager",
    "-lager",
    "lager-",
    "mein--lager",
    "lager/../konto",
    "manifest.webmanifest",
    id,
    id.toUpperCase(),
    id.replaceAll("-", ""),
  ]) {
    expect(checkAppAddress(chosen), chosen).toEqual({
      status: "invalid_address",
    });
  }
  expect(checkAppAddress("Anmelden")).toEqual({ status: "reserved_address" });
});

it("reads an address from outside only in the form of a name or an id", () => {
  expect(readAppAddress("Lager")).toBe("lager");
  expect(readAppAddress(id.toUpperCase())).toBe(id);
  for (const value of [
    undefined,
    ["lager"],
    "",
    "//evil.test",
    "/evil.test",
    "\\evil.test",
    "%2F%2Fevil.test",
    "evil.test",
    "javascript:alert(1)",
    "lager\n",
    "lager?x",
    "lager#x",
    "..",
  ]) {
    expect(readAppAddress(value), String(value)).toBeNull();
  }
});
