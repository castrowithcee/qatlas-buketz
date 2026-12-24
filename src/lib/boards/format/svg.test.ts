import { describe, expect, it } from "vitest";
import { renderSvg } from "./svg";
import { arrow, shape, text } from "./test-board";

describe("renderSvg", () => {
  it("holds nothing that runs or loads from elsewhere", () => {
    const hostile = '"><script>alert(1)</script><foreignObject>';
    const svg = renderSvg(
      [
        shape("a", "a0", {
          strokeColor: "url(https://evil.example)",
          backgroundColor: hostile,
          link: "javascript:alert(1)",
        }),
        text("b", "a1", { text: hostile }),
        shape("c", "a2", { type: hostile }),
        shape("d", "a3", { type: "frame", name: hostile }),
        shape("e", "a4", {
          type: "embeddable",
          link: "https://example.com/?a=1&b=2",
        }),
        shape("f", "a5", {
          type: "image",
          customData: { file: "0f0e0d0c-0b0a-4908-8706-050403020100" },
        }),
      ],
      { background: hostile, imageUrl: () => "https://evil.example/x.png" },
    );
    expect(svg).not.toMatch(
      /<script|<foreignObject|<image|javascript:|url\(|evil/i,
    );
    expect(svg).toContain('<a href="https://example.com/?a=1&#38;b=2">');
  });

  it("draws shapes, arrow heads and images of this instance", () => {
    const svg = renderSvg(
      [
        shape("a", "a0", { type: "diamond", angle: 1, opacity: 50 }),
        shape("b", "a1", { type: "ellipse" }),
        arrow("c", "a2", { endArrowhead: "arrow" }),
        shape("d", "a3", {
          type: "image",
          customData: { file: "0f0e0d0c-0b0a-4908-8706-050403020100" },
        }),
      ],
      { imageUrl: (id) => `/files/${id}` },
    );
    expect(svg).toMatch(
      /<polygon[^]*<ellipse[^]*<polyline[^]*<polyline[^]*<image[^>]*href="\/files\//,
    );
    expect(renderSvg([])).toContain("<svg");
  });
});
