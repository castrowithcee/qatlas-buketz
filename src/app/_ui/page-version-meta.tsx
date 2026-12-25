import { DEFAULT_TIME_ZONE } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/values";
import type { BoardSaveReason } from "@/lib/boards/rules";
import type { PageVersion } from "@/lib/pages";
import { Actor, type ShownActor } from "./actor";

/** What a version is, who made it and when. */

const moment = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: DEFAULT_TIME_ZONE,
});

/** Of a page or of a board. */
type Version = Pick<PageVersion, "name" | "createdAt"> & {
  actors: ShownActor[];
  reason: PageVersion["reason"] | BoardSaveReason;
};

const REASONS: Record<Version["reason"], string> = {
  change: "Änderung",
  automatic: "Automatisch gesichert",
  requested: "Von Hand gesichert",
  before_agent: "Stand vor der Änderung eines Agenten",
  agent: "Änderung eines Agenten",
  before_guest: "Stand vor dem ersten Beitrag eines Gastes",
  before_restore: "Stand vor einer Wiederherstellung",
  before_conversion: "Stand vor einer Umstellung",
  before_replace: "Stand vor dem Einlesen einer Datei",
};

export const versionName = ({
  name,
  reason,
}: Pick<Version, "name" | "reason">) => name ?? REASONS[reason];

export const versionTime = ({ createdAt }: Pick<Version, "createdAt">) =>
  moment.format(new Date(createdAt));

export function VersionMeta({ version }: { version: Version }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 text-sm">
      <p className="text-muted">
        <time dateTime={version.createdAt}>{versionTime(version)}</time>
        {version.name !== null && ` · ${REASONS[version.reason]}`}
      </p>
      <ul aria-label="Beteiligt" className="flex flex-wrap gap-x-4 gap-y-1">
        {version.actors.map((actor, index) => (
          <li key={index} className="min-w-0">
            <Actor actor={actor} />
          </li>
        ))}
      </ul>
    </div>
  );
}
