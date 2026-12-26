"use client";

import { createContext, useContext, type CSSProperties } from "react";
import type { Color } from "@/lib/catalogs/rules";
import {
  PALETTE,
  symbolImagePath,
  type ShownSymbol,
  type ShownSymbols,
  type SymbolTargetKind,
} from "@/lib/symbols/rules";
import { symbolHref } from "@/lib/symbols/sprite";
import { ColorDot } from "./color";
import { Icon, type IconName } from "./icons";
import { filledTile, signColor, tintedTile } from "@/lib/symbols/color";
import { Mark } from "./workspace-mark";

// The sign beside a name: the chosen image, else the chosen icon in its color, else what the kind
// has always had. It is decoration, the name stays the accessible name.

/** A personal area has no symbol of its own, and an app keeps its look itself. */
export type SignKind = SymbolTargetKind | "personal" | "app";

const KIND_ICONS: Record<SignKind, IconName> = {
  project: "projects",
  teamspace: "knowledge",
  base: "database",
  page: "page",
  board: "layers",
  app: "appWindow",
  workspace: "building",
  personal: "lock",
};

const Shown = createContext<ShownSymbols>({});
/** The symbols of all places that the account sees, by id. */
export const SymbolsProvider = Shown.Provider;

export const useShownSymbol = (id: string): ShownSymbol | undefined =>
  useContext(Shown)[id];

/** What is drawn, wherever it comes from. */
export type Look = {
  icon: string | null;
  /** #rrggbb */
  color: string | null;
  /** Address of the image. */
  image: string | null;
};

export type ObjectSymbol = Partial<ShownSymbol>;

export const lookOf = (symbol: ObjectSymbol | null | undefined): Look => ({
  icon: symbol?.icon ?? null,
  color:
    symbol?.color ??
    (symbol?.paletteColor ? PALETTE[symbol.paletteColor] : null),
  image: symbol?.imageId ? symbolImagePath(symbol.imageId) : null,
});

/** One icon of the library, in the look of `Icon`. */
export function LibraryIcon({
  name,
  className = "size-4",
  style,
}: {
  name: string;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={`shrink-0 ${className}`}
      style={style}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <use href={symbolHref(name)} />
    </svg>
  );
}

export function Picture({
  src,
  className,
}: {
  src: string;
  className: string;
}) {
  return (
    // An image of this instance, already as small as it is needed.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      width={16}
      height={16}
      loading="lazy"
      decoding="async"
      draggable={false}
      data-symbol="image"
      // Light in both schemes, so that a dark logo can be read.
      className={`ring-line shrink-0 bg-white object-contain ring-1 ${className}`}
    />
  );
}

type Shows = {
  kind: SignKind;
  id: string;
  /** Of a page or board, whose symbol comes with it. The places are known to the frame. */
  symbol?: ObjectSymbol | null;
};

/** The small sign directly before a name. */
export function Sign({
  kind,
  id,
  symbol,
  color,
  icon = KIND_ICONS[kind],
  className = "size-4",
}: Shows & {
  /** Of a project, where it is known apart from the frame. */
  color?: Color | null;
  /** In place of the one of the kind. */
  icon?: IconName;
  className?: string;
}) {
  const shown = useShownSymbol(id) ?? symbol;
  const look = lookOf(shown);
  if (look.image) {
    return (
      <Picture src={look.image} className={`rounded-[0.25rem] ${className}`} />
    );
  }
  const style = look.color ? { color: signColor(look.color) } : undefined;
  if (look.icon) {
    return (
      <LibraryIcon
        name={look.icon}
        className={`${style ? "" : "text-muted"} ${className}`}
        style={style}
      />
    );
  }
  if (kind === "project") {
    const palette = shown?.paletteColor ?? color;
    if (look.color ?? palette) {
      return (
        <span
          aria-hidden="true"
          className={`flex shrink-0 items-center justify-center ${className}`}
        >
          <ColorDot color={shown?.color ? signColor(shown.color) : palette!} />
        </span>
      );
    }
  }
  return (
    <span
      className={`flex shrink-0 ${style ? "" : "text-muted"}`}
      style={style}
    >
      <Icon name={icon} className={className} />
    </span>
  );
}

/** The same within running text. */
export const InlineSign = (sign: Parameters<typeof Sign>[0]) => (
  <span className="mr-1 inline-block align-[-0.1875em]">
    <Sign {...sign} />
  </span>
);

const TILE = {
  mark: "size-6 rounded-control text-xs",
  head: "size-7 rounded-[0.4375rem] text-sm",
  list: "size-8 rounded-[0.5625rem] text-base",
  large: "size-13 rounded-[0.75rem] text-2xl",
  preview: "aspect-square h-auto w-28 max-w-full rounded-[1.625rem] text-5xl",
} as const;
export type TileSize = keyof typeof TILE;

/** The square sign of heads and larger lists, for something that is not stored yet as well. */
export function LookTile({
  kind,
  name,
  look: { icon, color, image },
  size = "head",
  fallback = KIND_ICONS[kind],
}: {
  kind: SignKind;
  /** Of a workspace, whose tile shows its first letter. */
  name: string;
  look: Look;
  size?: TileSize;
  /** In place of the icon of the kind. */
  fallback?: IconName;
}) {
  if (image) return <Picture src={image} className={TILE[size]} />;
  if (kind === "workspace" && !color && !icon && size === "mark") {
    return <Mark name={name} />;
  }
  const isLetter = kind === "workspace" && !icon;
  const style = !color
    ? undefined
    : kind === "workspace"
      ? filledTile(color, isLetter ? 4.5 : 3)
      : tintedTile(color);
  const look = style
    ? ""
    : kind === "workspace"
      ? "bg-accent text-accent-fg"
      : "bg-raise text-muted";
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center font-bold uppercase ${TILE[size]} ${look}`}
      style={style}
    >
      {icon ? (
        <LibraryIcon name={icon} className="size-3/5" />
      ) : isLetter ? (
        [...name.trim()][0]
      ) : (
        <Icon name={fallback} className="size-3/5" />
      )}
    </span>
  );
}

export function SymbolTile({
  id,
  symbol,
  ...tile
}: Shows & Omit<Parameters<typeof LookTile>[0], "look">) {
  return <LookTile {...tile} look={lookOf(useShownSymbol(id) ?? symbol)} />;
}

/** A name with its sign, for the items of menus and lists of choices. */
export function Named({
  name,
  ...sign
}: Parameters<typeof Sign>[0] & { name: string }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Sign {...sign} />
      <span className="min-w-0 wrap-anywhere">{name}</span>
    </span>
  );
}
