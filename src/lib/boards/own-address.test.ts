import { expect, it } from "vitest";
import { isOwnAddress } from "./own-address";

const here = {
  origin: "https://buketz.example",
  hostname: "buketz.example",
  port: "",
};

it.each([
  ["/workspaces/w", true],
  ["//buketz.example/x", true],
  ["https://BUKETZ.example/workspaces/w", true],
  ["http://buketz.example:80/x", true],
  ["https://buketz.example./x", true],
  ["https://a:b" + "@buketz.example/x", true],
  ["https://buketz.example:8443/x", false],
  ["https://buketz.example.org/", false],
  ["https://example.org/?to=https://buketz.example/", false],
  ["mailto:anna", false],
])("takes %s for its own: %s", (link, isOwn) => {
  expect(isOwnAddress(link, here)).toBe(isOwn);
});
