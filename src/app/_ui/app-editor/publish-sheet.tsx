import { useEffect, useRef, useState } from "react";
import type {
  AppAudience,
  AppEditorOptions,
  AppPreviewField,
  AppPublicationPreview,
} from "@/lib/apps";
import type { AppDocument } from "@/lib/apps/format";
import {
  isPublicNews,
  MORE_ENTRIES,
  PreviewTables,
  PublicNews,
} from "../apps/preview-parts";
import { Button } from "../button";
import { Notice } from "../form";
import { Icon } from "../icons";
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

const fieldAudience = ({ audience }: AppPreviewField) => audienceText(audience);

function Preview({
  preview,
  document,
  options,
}: {
  preview: AppPublicationPreview;
  document: AppDocument;
  options: AppEditorOptions;
}) {
  const { visible, writable, entries, publicly, gaps, grantCount } = preview;
  const isPublicNew = publicly !== null && isPublicNews(publicly);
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
      {isPublicNew && (
        <section className="bg-notice-soft rounded-box flex flex-col gap-2 p-4">
          <h3 className="flex items-center gap-2 text-base font-semibold">
            <Icon name="globe" />
            Neu im Internet sichtbar
          </h3>
          <p>
            {publicly.forms.length > 0
              ? "Das liest und sendet dann jeder mit dem Link, auch ohne Konto."
              : "Das liest dann jeder mit dem Link, auch ohne Konto."}
          </p>
          {publicly.forms.length > 0 && preview.hasEditLinks && (
            <p>
              Wer etwas absendet, kann die eigenen Angaben über einen geheimen
              Link noch ändern.
            </p>
          )}
          <PublicNews news={publicly} allPages={document.pages} />
        </section>
      )}
      {publicly && !isPublicNew && (
        <p>Die App ist öffentlich. Im Internet wird nichts neu sichtbar.</p>
      )}
      {grantCount === 0 && !publicly && (
        <Notice>
          Noch hat niemand Zugang. Sehen kann die App vorerst nur, wer die Base
          sieht.
        </Notice>
      )}
      {nothingNew && (
        <p>
          {publicly
            ? "Für alle mit Zugang wird nichts neu sichtbar."
            : "Es wird nichts neu sichtbar."}
        </p>
      )}
      {visible.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className="text-base font-semibold">
            {publicly ? "Neu sichtbar mit Zugang" : "Neu sichtbar"}
          </h3>
          <PreviewTables tables={visible} audienceOf={fieldAudience} />
        </section>
      )}
      {writable.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className="text-base font-semibold">Neu änderbar</h3>
          <PreviewTables tables={writable} audienceOf={fieldAudience} />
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
                  {`: ${
                    one.reason === "table"
                      ? "Einträge einer Tabelle, die bisher nicht gezeigt wurde"
                      : MORE_ENTRIES[one.reason]
                  }, auf „${one.pageName}“, ${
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
