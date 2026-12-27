import { DataTable } from "@/app/_ui/data-table";
import { fileSize } from "@/app/_ui/files/size";
import { Icon } from "@/app/_ui/icons";
import { Sign } from "@/app/_ui/symbol";
import type { InstanceOverview } from "@/lib/instance-overview";
import { STORAGE_NOTE } from "@/lib/instance-overview/reasons";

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
  timeZone,
}: {
  storage: InstanceOverview["storage"];
  /** Ids of the deleted workspaces. */
  deleted: ReadonlySet<string>;
  timeZone: string;
}) {
  const { totalBytes, freeBytes, calculatedAt } = storage;
  const used = fileSize(totalBytes);
  // Of what is shown and what is free: what is really stored is never told.
  const percent =
    freeBytes === null || totalBytes + freeBytes === 0
      ? null
      : Math.round((totalBytes / (totalBytes + freeBytes)) * 100);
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
        {percent !== null && (
          <div
            role="meter"
            aria-label="Belegung"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            aria-valuetext={`${percent} Prozent belegt`}
            className="bg-active h-2 max-w-[35rem] overflow-hidden rounded-full"
          >
            <div
              className="bg-accent h-full"
              style={{ width: `${percent}%` }}
            />
          </div>
        )}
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
          columns={[
            {
              key: "size",
              title: "Belegt",
              keep: true,
              render: ({ bytes }) => (
                <span className="whitespace-nowrap tabular-nums">
                  {bytes === null ? CALCULATING : fileSize(bytes)}
                </span>
              ),
            },
          ]}
        />
        <p className="text-muted text-sm">{STORAGE_NOTE}</p>
      </section>
    </>
  );
}
