import { DEFAULT_TIME_ZONE } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/values";
import type { PageVersion } from "@/lib/pages";
import { Actor } from "./actor";

/** What a version is, who made it and when. */

const moment = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: DEFAULT_TIME_ZONE,
});

const REASONS: Record<PageVersion["reason"], string> = {
  change: "Änderung",
  automatic: "Automatisch gesichert",
  requested: "Von Hand gesichert",
  before_agent: "Stand vor der Änderung eines Agenten",
  agent: "Änderung eines Agenten",
  before_restore: "Stand vor einer Wiederherstellung",
  before_conversion: "Stand vor einer Umstellung",
};

export const versionName = ({ name, reason }: PageVersion) =>
  name ?? REASONS[reason];

export const versionTime = ({ createdAt }: PageVersion) =>
  moment.format(new Date(createdAt));

export function VersionMeta({ version }: { version: PageVersion }) {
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
