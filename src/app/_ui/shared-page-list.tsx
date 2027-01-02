import Link from "next/link";
import { sharedPagePath } from "@/lib/auth/routes";
import type { SharedWithMe } from "@/lib/shares";
import { Icon } from "./icons";
import { flatList } from "./property";

/** Pages that are shared with the account, with all it may know of them. */
export function SharedPageList({
  workspaceId,
  pages,
}: {
  workspaceId: string;
  pages: SharedWithMe[];
}) {
  return (
    <ul aria-label="Mit mir geteilte Seiten" className={flatList}>
      {pages.map(({ id, title, canEdit }) => (
        <li key={id}>
          <Link
            prefetch={false}
            href={sharedPagePath(workspaceId, id)}
            className="hover:bg-hover flex min-h-12 items-center gap-2.5 px-2 py-1 text-sm"
          >
            <Icon name="page" className="text-muted size-4" />
            <span className="min-w-0 flex-1 font-[550] wrap-anywhere">
              {title}
            </span>
            <span className="text-muted shrink-0">
              {canEdit ? "Bearbeiten" : "Lesen"}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
