import { Chip } from "@/app/_ui/chip";
import { DataTable } from "@/app/_ui/data-table";
import { HandoverHost, HandoverMenu } from "@/app/_ui/handover";
import { Disclosure } from "@/app/_ui/section";
import { Sign } from "@/app/_ui/symbol";
import { basePath } from "@/lib/auth/routes";
import type { OwnBase } from "@/lib/bases";
import { BASE_COLUMNS, baseSubline } from "../../bases/base-facts";
import { NewPlaceButton } from "./new-place";

/** The bases in the own area, archived ones folded away. */
export function PersonalBases({
  workspaceId,
  bases,
  canCreate,
}: {
  workspaceId: string;
  bases: OwnBase[];
  canCreate: boolean;
}) {
  const active = bases.filter(({ archived }) => !archived);
  const archived = bases.filter((base) => base.archived);
  const table = (label: string, rows: OwnBase[]) => (
    <DataTable<OwnBase>
      label={label}
      rows={rows}
      columns={BASE_COLUMNS}
      name={({ name }) => name}
      renderName={(base, usual) =>
        base.archived ? (
          <span className="flex flex-wrap items-center gap-x-2">
            <span className="min-w-0">{usual}</span>
            <Chip>Archiviert</Chip>
          </span>
        ) : (
          usual
        )
      }
      href={({ id }) => basePath(workspaceId, id)}
      icon={({ id }) => <Sign kind="base" id={id} />}
      subline={baseSubline}
      menu={({ id, name, version }) => (
        <HandoverMenu kind="base" place={{ id, name, version }} />
      )}
    />
  );
  return (
    <HandoverHost workspaceId={workspaceId} kind="base">
      <section data-wide className="flex flex-col gap-1">
        <div className="flex min-h-9 items-center justify-between gap-2">
          <h2 className="text-sm font-[650]">
            Bases <span className="text-muted">{active.length}</span>
          </h2>
          {canCreate && (
            <NewPlaceButton workspaceId={workspaceId} kind="base" />
          )}
        </div>
        {active.length > 0 ? (
          table("Eigene Bases", active)
        ) : (
          <p className="text-muted text-sm">Noch keine Bases.</p>
        )}
        {archived.length > 0 && (
          <Disclosure
            summary={`Archiviert (${archived.length})`}
            summaryClass="flex text-sm"
          >
            {table("Archivierte eigene Bases", archived)}
          </Disclosure>
        )}
      </section>
    </HandoverHost>
  );
}
