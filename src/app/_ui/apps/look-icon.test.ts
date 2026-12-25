import { beforeAll, expect, it } from "vitest";
import { lookIcon } from "./look-icon";

/** Width and height of a PNG. */
function sizeOf(image: ArrayBuffer): number[] {
  const bytes = Buffer.from(image);
  expect(bytes.subarray(1, 4).toString("latin1")).toBe("PNG");
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}
const same = (one: ArrayBuffer, other: ArrayBuffer) =>
  Buffer.from(one).equals(Buffer.from(other));
const wine = { icon: "wine", color: "#8c2f3f" };

// The first drawing loads what draws.
beforeAll(() => lookIcon(null, "180"), 60_000);

it("draws the icon of an app in its color, in every size a device wants", async () => {
  for (const [icon, size] of [
    ["180", 180],
    ["192", 192],
    ["512", 512],
    ["maskable", 512],
  ] as const) {
    expect(sizeOf(await lookIcon(wine, icon)), icon).toEqual([size, size]);
  }
  const drawn = await lookIcon(wine, "192");
  for (const other of [
    { ...wine, color: "#2e7d4f" },
    { ...wine, icon: "warehouse" },
    { ...wine, icon: null },
    null,
  ]) {
    expect(same(await lookIcon(other, "192"), drawn)).toBe(false);
  }
  expect(
    same(await lookIcon(wine, "maskable"), await lookIcon(wine, "512")),
  ).toBe(false);
}, 60_000);

it("does not draw the same twice, and has a sign for an icon that is gone", async () => {
  expect(await lookIcon({ ...wine }, "192")).toBe(await lookIcon(wine, "192"));
  expect(
    same(
      await lookIcon({ ...wine, icon: "gibt-es-nicht" }, "192"),
      await lookIcon({ ...wine, icon: null }, "192"),
    ),
  ).toBe(true);
}, 60_000);
