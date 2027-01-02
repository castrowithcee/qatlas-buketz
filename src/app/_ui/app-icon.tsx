import { ImageResponse } from "next/og";
import { logoImage } from "./logo";

/** The mark on the accent color. A quarter of its width stays free on each side; `inset` keeps it inside the maskable safe zone. */
export function renderAppIcon(size: number, inset = 0): ImageResponse {
  const width = Math.round(size * (0.66 - inset));
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#2f5fd0",
      }}
    >
      {/* eslint-disable-next-line jsx-a11y/alt-text */}
      <img
        src={`data:image/svg+xml;base64,${Buffer.from(logoImage("#ffffff")).toString("base64")}`}
        width={width}
        height={width}
      />
    </div>,
    { width: size, height: size },
  );
}
