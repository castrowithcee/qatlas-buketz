import { Icon, type IconName } from "@/app/_ui/icons";
import { LibraryIcon, Picture } from "@/app/_ui/symbol";
import type { PublicAddresses } from "@/lib/auth/routes";
import { signColor } from "@/lib/symbols/color";
import type { PageSymbol } from "@/lib/symbols/rules";

/** Like `Sign`, with the address of the image that everybody with the link may load. */
export function PublicSign({
  addresses,
  symbol,
  icon = "page",
  className = "size-4",
}: {
  addresses: PublicAddresses;
  symbol?: PageSymbol | null;
  /** Without a symbol of its own. */
  icon?: IconName;
  className?: string;
}) {
  if (symbol?.imageId) {
    return (
      <Picture
        src={addresses.symbol(symbol.imageId)}
        className={`rounded-[0.25rem] ${className}`}
      />
    );
  }
  const style = symbol?.color ? { color: signColor(symbol.color) } : undefined;
  if (symbol?.icon) {
    return (
      <LibraryIcon name={symbol.icon} className={className} style={style} />
    );
  }
  return (
    <span className="flex shrink-0" style={style}>
      <Icon name={icon} className={className} />
    </span>
  );
}
