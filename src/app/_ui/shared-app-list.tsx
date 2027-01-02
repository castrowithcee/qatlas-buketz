import Link from "next/link";
import { appAddressPath } from "@/lib/auth/routes";
import type { GrantedApp } from "@/lib/apps";
import { flatList } from "./property";
import { LookTile } from "./symbol";

/** Apps that the account has access to, with all it may know of them. Without its address an app is found by its id. */
export function SharedAppList({
  label = "Mit mir geteilte Apps",
  apps,
}: {
  label?: string;
  apps: (GrantedApp & { address?: string })[];
}) {
  return (
    <ul aria-label={label} className={flatList}>
      {apps.map(({ id, name, icon, color, canEdit, address = id }) => (
        <li key={id}>
          <Link
            prefetch={false}
            href={appAddressPath(address)}
            className="hover:bg-hover flex min-h-12 items-center gap-2.5 px-2 py-1 text-sm"
          >
            <LookTile
              kind="base"
              name={name}
              look={{ icon, color, image: null }}
              fallback="appWindow"
            />
            <span className="min-w-0 flex-1 font-[550] wrap-anywhere">
              {name}
            </span>
            <span className="text-muted shrink-0">
              {canEdit ? "Bearbeiten" : "Ansehen"}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
