import { createRoot } from "react-dom/client";
import * as Y from "yjs";
import { createTypes } from "@/lib/pages/collab/create-types";
import { FRAGMENT } from "@/lib/pages/collab/shape";
import { createBlockId } from "@/lib/pages/format/ids";
import type { UnknownNode } from "@/lib/pages/format/types";
import { EditorArea } from "@/app/_ui/editor/editor-area";

/** The page of block-handle.spec.ts, without the app. It is not part of it. */

const block = (
  type: string,
  content: UnknownNode[],
  attrs: object = {},
): UnknownNode => ({ type, attrs: { id: createBlockId(), ...attrs }, content });
const words = (text: string) => [{ type: "text", text }];
const p = (text: string) => block("paragraph", words(text));
const callout = (...content: UnknownNode[]) =>
  block("callout", content, { kind: "note" });
const list = (...items: UnknownNode[][]) =>
  block(
    "bulletList",
    items.map((it) => block("listItem", it)),
  );
const row = (type: string, ...cells: string[]) =>
  block(
    "tableRow",
    cells.map((it) => ({ type, content: words(it) })),
  );

const CONTENT = [
  callout(
    callout(callout(p("Tief innen"), p("Tief darunter")), p("Mitte darunter")),
    p("Außen darunter"),
    callout(p("Weiter unten")),
  ),
  callout(
    list(
      [
        p("Ebene eins"),
        list([p("Ebene zwei"), list([p("Ebene drei")])], [p("Noch zwei")]),
      ],
      [p("Danach")],
    ),
  ),
  callout(
    block("table", [row("tableHeader", "Kopf"), row("tableCell", "Zelle")]),
  ),
  callout(
    block("details", [
      block("detailsSummary", words("Mehr")),
      block("detailsContent", [p("Aufgeklappt")]),
    ]),
  ),
  callout(
    block("columns", [
      block("column", [p("Links")]),
      block("column", [p("Rechts")]),
    ]),
  ),
  p("Frei"),
];

const doc = new Y.Doc();
doc.getXmlFragment(FRAGMENT).insert(0, createTypes(CONTENT));
const WORDS = { field: "Text", toolbar: "Text bearbeiten" };
const loadTitles = async () => [];
const refuse = (message = "The editor cannot show the text") => {
  throw new Error(message);
};

createRoot(document.getElementById("root")!).render(
  <main className="mx-auto max-w-3xl px-4 py-8 md:px-12">
    <EditorArea
      doc={doc}
      schema="page"
      words={WORDS}
      isWritable
      loadTitles={loadTitles}
      onNotice={refuse}
      onCannotShow={refuse}
    />
  </main>,
);
