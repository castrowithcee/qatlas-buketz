import { DEFAULT_TIME_ZONE } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/values";
import type { PageBody, PageView } from "@/lib/pages";
import { Actor } from "./actor";
import { Outline } from "./page-outline";

/** What a page says: who changed it last, the headings to jump to and the content. */

const day = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "long",
  timeZone: "UTC",
});
const moment = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: DEFAULT_TIME_ZONE,
});

export function LastChange({ on, at, by }: PageView["lastChange"]) {
  const when = at
    ? moment.format(new Date(at))
    : day.format(new Date(`${on}T00:00:00Z`));
  return (
    <p className="text-muted text-sm">
      {by ? (
        <Actor actor={by} suffix={`, zuletzt bearbeitet am ${when}`} />
      ) : (
        `Zuletzt bearbeitet am ${when}`
      )}
    </p>
  );
}

export function PageBodyView({ body }: { body: PageBody }) {
  if (body.status === "busy") {
    return (
      <p role="status" className="text-muted">
        Der Inhalt kann gerade nicht angezeigt werden. Lade die Seite gleich
        neu.
      </p>
    );
  }
  if (!body.html) {
    return <p className="text-muted">Diese Seite hat noch keinen Inhalt.</p>;
  }
  return (
    <>
      <Outline headings={body.headings} />
      {/* Only the output of the converter, which has passed its allow list. */}
      <div
        className="page-content"
        dangerouslySetInnerHTML={{ __html: body.html }}
      />
    </>
  );
}
