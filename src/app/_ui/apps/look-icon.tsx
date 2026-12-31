import { ImageResponse } from "next/og";
import { renderAppIcon } from "@/app/_ui/app-icon";
import type { AppLook } from "@/lib/apps";
import type { AppIcon } from "@/lib/auth/routes";
import { filledTile } from "@/lib/symbols/color";
import { symbolShape } from "@/lib/symbols/shape";

/** As --accent in light, which an app without a color has on the home screen. */
const ACCENT = "#2f5fd0";
/** As the icon appWindow, which stands for an app without one everywhere else. */
const APP_WINDOW =
  '<rect x="2" y="4" width="20" height="16" rx="2" /><path d="M10 4v4" /><path d="M2 8h20" /><path d="M6 4v4" />';
/** The part of the image that the sign fills. Of a maskable one a device may cut off everything outside a circle. */
const FILLED: Record<AppIcon, number> = {
  "180": 0.58,
  "192": 0.58,
  "512": 0.58,
  maskable: 0.46,
};
const sizeOf = (icon: AppIcon) => (icon === "maskable" ? 512 : Number(icon));

async function draw(
  look: Pick<AppLook, "icon" | "color"> | null,
  icon: AppIcon,
): Promise<ArrayBuffer> {
  const size = sizeOf(icon);
  // That of Qatlas One itself.
  if (!look) {
    return renderAppIcon(size, icon === "maskable" ? 0.12 : 0).arrayBuffer();
  }
  const { background, color } = filledTile(look.color ?? ACCENT, 3);
  const shape = (look.icon && (await symbolShape(look.icon))) || APP_WINDOW;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${shape.replaceAll("currentColor", color)}</svg>`;
  const inner = Math.round(size * FILLED[icon]);
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background,
      }}
    >
      {/* eslint-disable-next-line jsx-a11y/alt-text */}
      <img
        src={`data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`}
        width={inner}
        height={inner}
      />
    </div>,
    { width: size, height: size },
  ).arrayBuffer();
}

/** Drawing takes a while, and anybody may ask. The same look is the same image, whichever app has it. */
const drawn = new Map<string, Promise<ArrayBuffer>>();
const MAX_DRAWN = 200;

/** The PNG for the home screen of a device, that of Qatlas One without a look. */
export function lookIcon(
  look: Pick<AppLook, "icon" | "color"> | null,
  icon: AppIcon,
): Promise<ArrayBuffer> {
  const key = look
    ? `${icon}:${look.icon ?? ""}:${look.color ?? ""}`
    : `${icon}:`;
  const known = drawn.get(key);
  if (known) return known;
  const [oldest] = drawn.keys();
  if (drawn.size >= MAX_DRAWN) drawn.delete(oldest!);
  const image = draw(look, icon);
  drawn.set(key, image);
  image.catch(() => drawn.delete(key));
  return image;
}
