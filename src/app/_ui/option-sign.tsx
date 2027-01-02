import { ColorDot, COLOR_VALUES } from "./color";
import { LibraryIcon } from "./symbol";
import type { Color } from "@/lib/catalogs/rules";

/** The sign of an option before its name: its icon in its color, without one the dot. Decoration. */
export function OptionSign({
  color,
  icon,
  className = "size-3.5",
}: {
  color: string;
  icon?: string | null;
  className?: string;
}) {
  if (!icon) return <ColorDot color={color} />;
  return (
    <LibraryIcon
      name={icon}
      className={className}
      style={{ color: COLOR_VALUES[color as Color] ?? color }}
    />
  );
}
