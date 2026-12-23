import { DEFAULT_TIME_ZONE } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/values";
import type { PageBody, PageView } from "@/lib/pages";
import { Actor } from "./actor";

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
      {body.headings.length > 1 && <Outline headings={body.headings} />}
      {/* Only the output of the converter, which has passed its allow list. */}
      <div
        className="page-content"
        dangerouslySetInnerHTML={{ __html: body.html }}
      />
    </>
  );
}

const INDENT = ["", "pl-4", "pl-8", "pl-12", "pl-16", "pl-20"];

function Outline({
  headings,
}: {
  headings: Extract<PageBody, { status: "ok" }>["headings"];
}) {
  const top = Math.min(...headings.map(({ level }) => level));
  return (
    <details className="border-line rounded-box border px-3">
      <summary className="min-h-target cursor-pointer content-center font-medium">
        Auf dieser Seite
      </summary>
      <nav aria-label="Gliederung">
        <ul className="pb-2 text-sm">
          {headings.map(({ id, level, text }) => (
            <li key={id} className={INDENT[level - top]}>
              <a
                href={`#${id}`}
                className="flex items-center wrap-anywhere underline"
              >
                <span className="min-w-0">{text}</span>
              </a>
            </li>
          ))}
        </ul>
      </nav>
    </details>
  );
}
