import { expect, it } from "vitest";
import { isOwnAddress } from "./own-address";

const here = {
  origin: "https://qatlas-one.example",
  hostname: "qatlas-one.example",
  port: "",
};

it.each([
  ["/workspaces/w", true],
  ["//qatlas-one.example/x", true],
  ["https://QATLAS-ONE.example/workspaces/w", true],
  ["http://qatlas-one.example:80/x", true],
  ["https://qatlas-one.example./x", true],
  ["https://a:b" + "@qatlas-one.example/x", true],
  ["https://qatlas-one.example:8443/x", false],
  ["https://qatlas-one.example.org/", false],
  ["https://example.org/?to=https://qatlas-one.example/", false],
  ["mailto:anna", false],
])("takes %s for its own: %s", (link, isOwn) => {
  expect(isOwnAddress(link, here)).toBe(isOwn);
});
