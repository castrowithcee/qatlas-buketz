import Link from "next/link";
import { Icon } from "@/app/_ui/icons";
import { Sign } from "@/app/_ui/symbol";
import { personalPath, projectPath } from "@/lib/auth/routes";
import type { Personal } from "@/lib/personal";
import type { OwnProject } from "@/lib/projects";

const ROW =
  "hover:bg-hover rounded-control min-h-target flex items-center gap-2 px-2 py-1 text-sm";

/** The areas and projects of others that the account is invited to; nothing without one. */
export function SharedAreas({
  workspaceId,
  areas,
  projects,
}: {
  workspaceId: string;
  areas: Personal[];
  /** Those in personal areas, also in one that the account does not see. */
  projects: OwnProject[];
}) {
  const shared = areas.filter((area) => !area.own);
  if (shared.length === 0 && projects.length === 0) return null;
  return (
    <section className="flex flex-col gap-1">
      <h2 className="text-sm font-[650]">Mit dir geteilt</h2>
      {shared.length > 0 && (
        <ul aria-label="Mit dir geteilte Bereiche" className="flex flex-col">
          {shared.map(({ id, name, roleName }) => (
            <li key={id}>
              <Link href={personalPath(workspaceId, id)} className={ROW}>
                <Icon name="lock" />
                <span className="min-w-0 flex-1 wrap-anywhere">{name}</span>
                <span className="text-muted">{roleName}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {projects.length > 0 && (
        <ul aria-label="Mit dir geteilte Projekte" className="flex flex-col">
          {projects.map(({ id, name, owner, archived }) => (
            <li key={id}>
              <Link href={projectPath(workspaceId, id)} className={ROW}>
                <Sign kind="project" id={id} />
                <span className="min-w-0 flex-1 wrap-anywhere">
                  {name}
                  {archived && " (archiviert)"}
                </span>
                <span className="text-muted">
                  von {owner?.name ?? "Gelöschtes Konto"}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
