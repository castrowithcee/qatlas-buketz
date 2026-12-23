import { describe, expect, it } from "vitest";
import { avatarColors } from "./actor";

/** Luminance of an oklch colour, clipped to sRGB. */
function luminance([l, c, h]: number[]): number {
  const a = c! * Math.cos((h! * Math.PI) / 180);
  const b = c! * Math.sin((h! * Math.PI) / 180);
  const long = (l! + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const medium = (l! - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const short = (l! - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clip = (value: number) => Math.min(1, Math.max(0, value));
  return (
    0.2126 *
      clip(4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short) +
    0.7152 *
      clip(
        -1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short,
      ) +
    0.0722 *
      clip(-0.0041960863 * long - 0.7034186147 * medium + 1.707614701 * short)
  );
}

const sides = (value: string) =>
  [...value.matchAll(/oklch\(([^)]+)\)/g)].map((match) =>
    match[1]!.split(" ").map(Number),
  );

describe("avatar colours", () => {
  it("keeps the initials at 4.5:1 on every hue, light and dark", () => {
    for (let hue = 0; hue < 360; hue++) {
      const { color, background } = avatarColors(hue);
      for (const side of [0, 1]) {
        const [low, high] = [color, background]
          .map((value) => luminance(sides(value)[side]!))
          .sort((x, y) => x - y);
        expect((high! + 0.05) / (low! + 0.05)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
