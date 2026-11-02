import { ImageResponse } from "next/og";

/** Plain "B" on the accent colour; `inset` keeps it inside the maskable safe zone. */
export function renderAppIcon(size: number, inset = 0): ImageResponse {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#2f5fd0",
        color: "#ffffff",
        fontSize: size * (0.62 - inset),
        fontWeight: 700,
      }}
    >
      B
    </div>,
    { width: size, height: size },
  );
}
