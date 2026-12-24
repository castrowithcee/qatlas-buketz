import { Chip } from "@/app/_ui/chip";
import { Icon, type IconName } from "@/app/_ui/icons";
import type { Finding, ScanStatus } from "@/lib/files/shown";

/** What the virus scan says about a file. */
export function ScanNote({
  status,
  version,
  finding,
}: {
  status: ScanStatus;
  version: number;
  finding: Finding | null;
}) {
  // Stays in the page while empty, so that a screen reader hears the result arrive.
  return (
    <div role="status" className="flex flex-col gap-1">
      {status === "pending" && (
        <Note icon="clock">
          {`Wird geprüft. Andere sehen diese ${version > 1 ? "Version" : "Datei"} noch nicht.`}
        </Note>
      )}
      {status === "unscanned" && (
        <Note icon="warning">
          Ungeprüft. Ob die Datei Schadsoftware enthält, ist nicht bekannt.
        </Note>
      )}
      {status === "blocked" ? (
        <Note icon="lock" blocked>
          {`Gesperrt: In dieser Datei wurde Schadsoftware gefunden${finding ? ` (${finding.threat})` : ""}. Niemand kann sie herunterladen.`}
        </Note>
      ) : (
        finding && (
          <Note icon="lock" blocked>
            {`Gesperrt: Deine neue Version „${finding.name}“ enthält Schadsoftware (${finding.threat}). Die vorige Version gilt weiter.`}
          </Note>
        )
      )}
    </div>
  );
}

/** The same in one word, for a list. Nothing for a file that is known to be clean. */
export function ScanChip({
  status,
  finding,
}: {
  status: ScanStatus;
  finding: Finding | null;
}) {
  if (status === "blocked") return <Chip tone="negative">Gesperrt</Chip>;
  if (finding) return <Chip tone="negative">Neue Version gesperrt</Chip>;
  if (status === "pending") return <Chip tone="notice">Wird geprüft</Chip>;
  return status === "unscanned" ? <Chip>Ungeprüft</Chip> : null;
}

function Note({
  icon,
  blocked = false,
  children,
}: {
  icon: IconName;
  blocked?: boolean;
  children: string;
}) {
  return (
    <p
      className={`rounded-box flex items-start gap-2 ${blocked ? "bg-negative-soft text-negative p-2" : ""}`}
    >
      <Icon name={icon} className="mt-0.5 size-4" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}
