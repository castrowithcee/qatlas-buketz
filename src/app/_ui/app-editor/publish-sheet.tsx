import { useEffect, useRef, useState } from "react";
import type {
  AppAudience,
  AppEditorOptions,
  AppPreviewEntries,
  AppPreviewField,
  AppPreviewTable,
  AppPreviewWay,
  AppPublicationPreview,
} from "@/lib/apps";
import type { AppDocument } from "@/lib/apps/format";
import { Button } from "../button";
import { Notice } from "../form";
import { Sheet } from "../sheet";
import { gapTexts } from "./draft-messages";
import { blockName } from "./kinds";
import {
  previewAppPublicationAction,
  publishAppAction,
} from "./publication-actions";
import type { DraftSession } from "./session";

const NOT_SAVED =
  "Deine letzten Änderungen sind noch nicht gespeichert. Löse das oben im Editor, dann geht es weiter.";
const SIGNED_OUT =
  "Du bist abgemeldet. Melde dich in einem neuen Tab an und versuche es noch einmal.";

/** What stands in the way, in words. */
const REFUSALS: Record<string, string> = {
  archived: "Die Base ist archiviert. Es lässt sich nichts veröffentlichen.",
  not_found: "Die App gibt es nicht mehr, oder du verwaltest sie nicht mehr.",
  forbidden: "Die App gibt es nicht mehr, oder du verwaltest sie nicht mehr.",
  signed_out: SIGNED_OUT,
  views_too_large:
    "Die Einstellungen der verwendeten Ansichten sind zusammen zu groß. Verwende weniger Ansichten, dann lässt sich veröffentlichen.",
  version_conflict:
    "Der Entwurf wurde an anderer Stelle geändert. Lade die Vorschau neu.",
};

type Loaded =
  | { kind: "loading" }
  | { kind: "failed"; message: string }
  | { kind: "preview"; preview: AppPublicationPreview; hasChanged: boolean };

export function PublishSheet({
  workspaceId,
  appId,
  session,
  document,
  options,
  onPublished,
  onClose,
}: {
  workspaceId: string;
  appId: string;
  session: DraftSession;
  /** Of the draft, to name its blocks. */
  document: AppDocument;
  options: AppEditorOptions;
  onPublished: () => void;
  onClose: () => void;
}) {
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  const [isBusy, setBusy] = useState(false);
  /** One request at a time: a second press must not send it again. */
  const busy = useRef(false);

  async function load() {
    if (busy.current) return;
    busy.current = true;
    setBusy(true);
    setLoaded({ kind: "loading" });
    const fail = (message: string) => setLoaded({ kind: "failed", message });
    if (await session.settle()) {
      const answer = await previewAppPublicationAction({
        workspaceId,
        appId,
        version: session.getVersion(),
      }).catch(() => null);
      if (!answer) fail("Keine Antwort vom Server.");
      else if (answer.status === "ok") {
        setLoaded({
          kind: "preview",
          preview: answer.preview,
          hasChanged: false,
        });
      } else {
        if (answer.status === "version_conflict") session.load();
        fail(REFUSALS[answer.status]!);
      }
    } else fail(NOT_SAVED);
    busy.current = false;
    setBusy(false);
  }

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void load();
    // Once, when the sheet opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function publish({ version, token }: AppPublicationPreview) {
    if (busy.current) return;
    busy.current = true;
    setBusy(true);
    const fail = (message: string) => setLoaded({ kind: "failed", message });
    if (!(await session.settle()) || session.getVersion() !== version) {
      fail(
        "Der Entwurf hat sich geändert. Es wurde nichts veröffentlicht. Lade die Vorschau neu.",
      );
    } else {
      const answer = await publishAppAction({
        workspaceId,
        appId,
        version,
        token,
      }).catch(() => null);
      if (!answer) {
        session.load();
        fail(
          "Keine Antwort vom Server. Ob veröffentlicht wurde, ist nicht sicher. Lade die Vorschau neu, um den Stand zu sehen.",
        );
      } else if (answer.status === "published") {
        session.published();
        onPublished();
        return;
      } else if (answer.status === "changed") {
        session.load();
        setLoaded({
          kind: "preview",
          preview: answer.preview,
          hasChanged: true,
        });
      } else {
        if (answer.status === "version_conflict") session.load();
        fail(REFUSALS[answer.status]!);
      }
    }
    busy.current = false;
    setBusy(false);
  }

  const preview = loaded.kind === "preview" ? loaded.preview : null;
  return (
    <Sheet
      title="Veröffentlichen"
      wide
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          {loaded.kind === "failed" && (
            <Button disabled={isBusy} onClick={() => void load()}>
              Vorschau neu laden
            </Button>
          )}
          {preview?.hasChanges && !preview.viewsTooLarge && (
            <Button
              look="primary"
              aria-busy={isBusy}
              disabled={isBusy}
              onClick={() => void publish(preview)}
            >
              Veröffentlichen
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4 text-sm wrap-anywhere">
        {loaded.kind === "loading" && (
          <p role="status">Die Vorschau wird geladen.</p>
        )}
        {loaded.kind === "failed" && (
          <Notice tone="error">{loaded.message}</Notice>
        )}
        {loaded.kind === "preview" && (
          <>
            {loaded.hasChanged && (
              <Notice tone="error">
                Seit du diese Vorschau geöffnet hast, hat sich etwas geändert.
                Es wurde nichts veröffentlicht. Hier ist der neue Stand.
              </Notice>
            )}
            <Preview {...{ preview: loaded.preview, document, options }} />
          </>
        )}
      </div>
    </Sheet>
  );
}

const KINDS = { account: "", group: "Gruppe ", invitation: "Eingeladen: " };

function audienceText(audience: AppAudience): string {
  if (audience === "all") return "alle mit Zugang";
  return audience
    .map(({ kind, name }) => `${KINDS[kind]}${name ?? "die du nicht siehst"}`)
    .join(", ");
}

function wayText(way: AppPreviewWay): string {
  if (!("through" in way)) {
    return {
      value: "Wird angezeigt",
      name: "Benennt die Einträge",
      form: "Steht in einem Formular, mit seinen Auswahlmöglichkeiten",
    }[way.kind];
  }
  const { name } = way.through;
  return {
    lookup: `Wert über das Nachschlagefeld „${name}“`,
    formula: `Formel „${name}“ rechnet damit`,
    link: `„${name}“ nennt den Namen verknüpfter Einträge`,
  }[way.kind as "lookup" | "formula" | "link"];
}

const ENTRIES: Record<AppPreviewEntries["reason"], string> = {
  table: "Einträge einer Tabelle, die bisher nicht gezeigt wurde",
  own: "nicht mehr nur die eigenen Einträge",
  list: "einzelne Einträge statt nur Summen und Zahlen",
  filter: "mehr Einträge, weil ein Filter fehlt oder anders ist",
};

function Tables({ tables }: { tables: AppPreviewTable[] }) {
  return tables.map((table) => (
    <section key={table.tableId} aria-label={table.name}>
      <h4 className="font-semibold">{table.name}</h4>
      <ul className="flex flex-col gap-1.5 pt-1">
        {table.fields.map((field) => (
          <FieldLine
            key={`${field.fieldId} ${audienceText(field.audience)}`}
            field={field}
          />
        ))}
      </ul>
    </section>
  ));
}

function FieldLine({ field }: { field: AppPreviewField }) {
  const { name, ways, hiddenSources, audience } = field;
  return (
    <li className="border-line border-l-2 pl-3">
      <span className="font-semibold">{name}</span>
      {` für ${audienceText(audience)}`}
      <span className="text-muted block">{ways.map(wayText).join(". ")}</span>
      {hiddenSources && (
        <span className="text-notice block">
          Rechnet auch mit Feldern, die du nicht siehst.
        </span>
      )}
    </li>
  );
}

function Preview({
  preview,
  document,
  options,
}: {
  preview: AppPublicationPreview;
  document: AppDocument;
  options: AppEditorOptions;
}) {
  const { visible, writable, entries, gaps, grantCount } = preview;
  const nothingNew =
    visible.length === 0 && entries.length === 0 && !preview.signInChanges;
  const blockOf = (id: string) =>
    document.pages.flatMap((page) => page.blocks).find((b) => b.id === id);
  const gapLines = gapTexts(gaps, document, options);
  return (
    <>
      {!preview.hasChanges && (
        <Notice>
          Seit der letzten Veröffentlichung hat sich nichts geändert.
        </Notice>
      )}
      {preview.viewsTooLarge && (
        <Notice tone="error">{REFUSALS.views_too_large}</Notice>
      )}
      {grantCount === 0 && (
        <Notice>
          Noch hat niemand Zugang. Sehen kann die App vorerst nur, wer die Base
          sieht.
        </Notice>
      )}
      {nothingNew && <p>Es wird nichts neu sichtbar.</p>}
      {visible.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className="text-base font-semibold">Neu sichtbar</h3>
          <Tables tables={visible} />
        </section>
      )}
      {writable.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className="text-base font-semibold">Neu änderbar</h3>
          <Tables tables={writable} />
        </section>
      )}
      {entries.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className="text-base font-semibold">Mehr Einträge sichtbar</h3>
          <ul className="flex flex-col gap-1.5">
            {entries.map((one) => {
              const block = one.blockId ? blockOf(one.blockId) : undefined;
              return (
                <li
                  key={`${one.pageId} ${one.blockId} ${one.tableId} ${one.reason}`}
                  className="border-line border-l-2 pl-3"
                >
                  <span className="font-semibold">{one.tableName}</span>
                  {`: ${ENTRIES[one.reason]}, auf „${one.pageName}“, ${
                    block ? blockName(block, options) : "Liste der Seite"
                  }, für ${audienceText(one.audience)}`}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {preview.signInChanges && (
        <section className="flex flex-col gap-2">
          <h3 className="text-base font-semibold">Anmeldeseite</h3>
          <p>
            Die Anmeldeseite sieht danach anders aus, für alle, die die Adresse
            der App kennen. Unter „Zugang“ lässt sich das abschalten.
          </p>
        </section>
      )}
      {gapLines.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className="text-base font-semibold">Lücken</h3>
          <p>
            Diese Teile können in der veröffentlichten App fehlen. Ein fehlender
            Teil wird von selbst sichtbar, sobald das Feld oder die Ansicht
            wiederhergestellt ist.
          </p>
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {gapLines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
