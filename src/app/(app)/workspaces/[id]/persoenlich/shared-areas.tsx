import Link from "next/link";
import { Icon } from "@/app/_ui/icons";
import { personalPath } from "@/lib/auth/routes";
import type { Personal } from "@/lib/personal";

/** The areas of others that the account is invited to; nothing without one. */
export function SharedAreas({
  workspaceId,
  areas,
}: {
  workspaceId: string;
  areas: Personal[];
}) {
  const shared = areas.filter((area) => !area.own);
  if (shared.length === 0) return null;
  return (
    <section className="flex flex-col gap-1">
      <h2 className="text-sm font-[650]">Mit dir geteilt</h2>
      <ul aria-label="Mit dir geteilte Bereiche" className="flex flex-col">
        {shared.map(({ id, name, roleName }) => (
          <li key={id}>
            <Link
              href={personalPath(workspaceId, id)}
              className="hover:bg-hover rounded-control min-h-target flex items-center gap-2 px-2 py-1 text-sm"
            >
              <Icon name="lock" />
              <span className="min-w-0 flex-1 wrap-anywhere">{name}</span>
              <span className="text-muted">{roleName}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
