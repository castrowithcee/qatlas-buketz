import { expect, it } from "vitest";
import { linePath } from "./lines";

it("goes straight over to a bar that begins later", () => {
  expect(linePath({ x: 100, y: 20 }, { x: 200, y: 100 }, 40)).toBe(
    "M100 20H107V100H198",
  );
});

it("goes between the rows to one that begins too early, up or down", () => {
  expect(linePath({ x: 100, y: 20 }, { x: 60, y: 100 }, 40)).toBe(
    "M100 20H107V40H51V100H58",
  );
  expect(linePath({ x: 100, y: 100 }, { x: 101, y: 20 }, 40)).toBe(
    "M100 100H107V80H92V20H99",
  );
});
