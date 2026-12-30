import { AutoRefresh } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/einstellungen/import/[importId]/auto-refresh";
import { DEFAULT_TIME_ZONE } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/values";
import { Button, buttonClass } from "@/app/_ui/button";
import { fileSize } from "@/app/_ui/files/size";
import { Icon } from "@/app/_ui/icons";
import type { PersonalExport } from "@/lib/export";
import { discardExportAction, startExportAction } from "./actions";
import { ExportStatus } from "./export-status";

const moment = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: DEFAULT_TIME_ZONE,
});

const STATUS = {
  none: "Noch kein Export vorhanden.",
  pending:
    "Der Export wird erstellt. Du kannst die Seite verlassen und später wiederkommen.",
  ready: "Der Export ist bereit.",
  failed: "Der Export ist fehlgeschlagen.",
};

/** The export of the own area in its current state. */
export function ExportView({
  workspaceId,
  found,
}: {
  workspaceId: string;
  found: PersonalExport | null;
}) {
  const status = found?.status ?? "none";
  const hidden = <input type="hidden" name="workspaceId" value={workspaceId} />;
  return (
    <section className="flex flex-col items-start gap-3">
      <h2 className="text-[0.9375rem] font-semibold">Export</h2>
      <p className="text-muted text-sm">
        Enthalten sind deine Seiten, Boards, eigenen Projekte und Bases,
        Aufgaben, Dateien und der Verlauf, auch die Beiträge Eingeladener, dazu
        deine Direktnachrichten in diesem Workspace. Aufgaben des Teams
        erscheinen nur als Verweis. Nicht enthalten sind der Papierkorb, der
        Verlauf von Bases, gespeicherte Ansichten von Aufgaben und ältere
        Dateiversionen.
      </p>
      <p className="text-muted text-sm">
        Ein fertiger Export ist 24 Stunden abrufbar.
        {status === "ready" && " Ein neuer Export ersetzt ihn."}
      </p>
      <ExportStatus
        state={status}
        className={`text-sm font-semibold ${status === "failed" ? "text-negative" : ""}`}
      >
        {STATUS[status]}
      </ExportStatus>
      {status === "pending" && <AutoRefresh />}
      {found?.status === "ready" && (
        <p className="text-sm">
          {fileSize(found.size!)}, abrufbar bis{" "}
          <time dateTime={found.expiresAt!}>
            {moment.format(new Date(found.expiresAt!))}
          </time>
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {status === "ready" && (
          <a
            href={`/api/v1/workspaces/${workspaceId}/personal-area/export/content`}
            download
            className={buttonClass("primary")}
          >
            <Icon name="download" />
            Herunterladen
          </a>
        )}
        {status !== "pending" && (
          <form action={startExportAction}>
            {hidden}
            <Button
              type="submit"
              look={status === "ready" ? "secondary" : "primary"}
            >
              {status === "none"
                ? "Export erstellen"
                : status === "ready"
                  ? "Neu erstellen"
                  : "Erneut versuchen"}
            </Button>
          </form>
        )}
        {status !== "none" && (
          <form action={discardExportAction}>
            {hidden}
            <Button type="submit" look="danger">
              {status === "pending" ? "Abbrechen" : "Löschen"}
            </Button>
          </form>
        )}
      </div>
    </section>
  );
}
