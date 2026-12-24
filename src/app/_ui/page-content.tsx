import type { PageBody } from "@/lib/pages";
import { Outline } from "./page-outline";
import { withSymbols } from "./symbol-html";

/** What a page says: the headings to jump to and the content. */
export function PageBodyView({
  body,
  hasOutline = false,
}: {
  body: PageBody;
  /** The headings are already shown beside it. */
  hasOutline?: boolean;
}) {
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
      {!hasOutline && <Outline headings={body.headings} />}
      {/* Only the output of the converter, which has passed its allow list. */}
      <div
        className="page-content"
        dangerouslySetInnerHTML={{ __html: withSymbols(body.html) }}
      />
    </>
  );
}
