import { DataTable } from "@/app/_ui/data-table";
import { fileSize } from "@/app/_ui/files/size";
import { Icon } from "@/app/_ui/icons";
import { Meter } from "@/app/_ui/meter";
import { Sign } from "@/app/_ui/symbol";
import type { InstanceOverview } from "@/lib/instance-overview";
import { STORAGE_NOTE } from "@/lib/instance-overview/reasons";
import type { StorageLimit } from "@/lib/workspaces/storage-limit";
import { LimitChoice } from "./limit-choice";

const CALCULATING = "Wird berechnet";

type Row = {
  id: string;
  name: string;
  bytes: number | null;
  /** Of the images of link previews, which belong to no workspace. */
  previews?: true;
  deleted?: true;
};

/** What the files of the instance take, in all and per workspace. */
export function StorageView({
  storage,
  deleted,
  limits,
  timeZone,
}: {
  storage: InstanceOverview["storage"];
  /** Ids of the deleted workspaces. */
  deleted: ReadonlySet<string>;
  limits: readonly StorageLimit[];
  timeZone: string;
}) {
  const { totalBytes, freeBytes, calculatedAt } = storage;
  const used = fileSize(totalBytes);
  const limitOf = new Map(limits.map((limit) => [limit.workspaceId, limit]));
  const size = ({ bytes }: Row) =>
    bytes === null ? CALCULATING : fileSize(bytes);
  const rows: Row[] = [
    ...storage.workspaces.map((workspace) => ({
      ...workspace,
      ...(deleted.has(workspace.id) && { deleted: true as const }),
    })),
    {
      id: "previews",
      name: "Bilder der Link-Vorschauen",
      bytes: storage.previewBytes,
      previews: true,
    },
  ];
  return (
    <>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">
          {freeBytes === null
            ? `${used} belegt`
            : `${used} belegt, ${fileSize(freeBytes)} frei`}
        </h2>
        {/* Of what is shown and what is free: what is really stored is never told. */}
        <Meter used={totalBytes} free={freeBytes} className="max-w-[35rem]" />
        <p className="text-muted text-sm">
          {calculatedAt ? (
            <>
              Berechnet am{" "}
              <time dateTime={calculatedAt}>
                {new Intl.DateTimeFormat("de-DE", {
                  dateStyle: "medium",
                  timeStyle: "short",
                  timeZone,
                }).format(new Date(calculatedAt))}
              </time>
              .
            </>
          ) : (
            `${CALCULATING}.`
          )}
        </p>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Je Workspace</h2>
        <p className="text-muted text-sm">
          Eine Grenze unter der Belegung löscht nichts. Es kommt nur nichts
          Neues dazu.
        </p>
        <DataTable<Row>
          label="Speicher je Workspace"
          head={{ title: "Workspace" }}
          rows={rows}
          name={(row) => row.name}
          icon={(row) =>
            row.previews ? (
              <Icon name="image" className="text-muted size-4" />
            ) : (
              <Sign kind="workspace" id={row.id} />
            )
          }
          detail={(row) => row.deleted && "Gelöscht"}
          subline={(row) => `${size(row)} belegt`}
          columns={[
            {
              key: "size",
              title: "Belegt",
              render: (row) => (
                <span className="whitespace-nowrap tabular-nums">
                  {size(row)}
                </span>
              ),
            },
            {
              key: "limit",
              title: "Grenze",
              keep: true,
              render: (row) => {
                const limit = !row.deleted && limitOf.get(row.id);
                return (
                  limit && (
                    <LimitChoice
                      workspaceId={row.id}
                      name={row.name}
                      maxBytes={limit.maxBytes}
                      version={limit.version}
                    />
                  )
                );
              },
            },
          ]}
        />
        <p className="text-muted text-sm">{STORAGE_NOTE}</p>
      </section>
    </>
  );
}
