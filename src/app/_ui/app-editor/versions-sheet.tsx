import { useCallback, useEffect, useState } from "react";
import type {
  AppEditorOptions,
  AppEditorVersion,
  BaseAppVersion,
} from "@/lib/apps";
import { actorLabel } from "@/lib/tasks/actor-label";
import { AppGrid } from "../apps/grid";
import { Button } from "../button";
import { ConfirmSheet } from "../confirm-sheet";
import { Notice } from "../form";
import { dayName, timeOf } from "../history/history-list";
import { flatList } from "../property";
import { Sheet } from "../sheet";
import { gapTexts } from "./draft-messages";
import { blockName } from "./kinds";
import {
  listAppVersionsAction,
  loadAppVersionAction,
  restoreAppVersionAction,
} from "./publication-actions";
import type { DraftSession } from "./session";

const SIGNED_OUT =
  "Du bist abgemeldet. Melde dich in einem neuen Tab an und versuche es noch einmal.";
const NO_ANSWER = "Keine Antwort vom Server. Versuche es noch einmal.";
const GONE = "Die App oder die Fassung gibt es nicht mehr.";

const when = (at: string, now: string) => `${dayName(at, now)}, ${timeOf(at)}`;

export function VersionsSheet({
  workspaceId,
  appId,
  session,
  options,
  isReadOnly,
  onRestored,
  onClose,
}: {
  workspaceId: string;
  appId: string;
  session: DraftSession;
  options: AppEditorOptions;
  isReadOnly: boolean;
  onRestored: (number: number) => void;
  onClose: () => void;
}) {
  const [list, setList] = useState<{
    items: BaseAppVersion[];
    next: number | null;
  } | null>(null);
  const [shown, setShown] = useState<AppEditorVersion | null>(null);
  const [asks, setAsks] = useState(false);
  const [isBusy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [now] = useState(() => new Date().toISOString());

  const loadList = useCallback(
    async (after: number | null) => {
      setBusy(true);
      setMessage(null);
      const answer = await listAppVersionsAction({
        workspaceId,
        appId,
        after,
      }).catch(() => null);
      setBusy(false);
      if (answer?.status !== "ok") {
        setMessage(
          answer?.status === "signed_out"
            ? SIGNED_OUT
            : answer
              ? GONE
              : NO_ANSWER,
        );
        return;
      }
      setList((before) => ({
        items: [
          ...(after === null ? [] : (before?.items ?? [])),
          ...answer.items,
        ],
        next: answer.next,
      }));
    },
    [workspaceId, appId],
  );
  useEffect(() => {
    void Promise.resolve().then(() => loadList(null));
  }, [loadList]);

  async function open(number: number) {
    setBusy(true);
    setMessage(null);
    const answer = await loadAppVersionAction({
      workspaceId,
      appId,
      number,
    }).catch(() => null);
    setBusy(false);
    if (answer?.status === "ok") setShown(answer.version);
    else {
      setMessage(
        answer?.status === "signed_out"
          ? SIGNED_OUT
          : answer
            ? GONE
            : NO_ANSWER,
      );
    }
  }

  async function restore(number: number) {
    setAsks(false);
    if (isBusy) return;
    setBusy(true);
    setMessage(null);
    const status = await session.restore((version) =>
      restoreAppVersionAction({ workspaceId, appId, number, version }),
    );
    setBusy(false);
    if (status === "restored") return onRestored(number);
    setMessage(
      {
        unsaved:
          "Deine letzten Änderungen sind noch nicht gespeichert. Es wurde nichts zurückgeholt. Löse das zuerst oben im Editor.",
        conflict:
          "Der Entwurf wurde an anderer Stelle geändert. Es wurde nichts zurückgeholt.",
        archived: "Die Base ist archiviert. Es lässt sich nichts ändern.",
        not_found: GONE,
        signed_out: SIGNED_OUT,
        no_answer:
          "Keine Antwort vom Server. Ob die Fassung zurückgeholt wurde, siehst du im Editor.",
      }[status],
    );
  }

  return (
    <Sheet
      title={shown ? `Fassung ${shown.number}` : "Frühere Fassungen"}
      wide
      onClose={onClose}
      footer={
        shown ? (
          <>
            <Button
              onClick={() => {
                setShown(null);
                setMessage(null);
              }}
            >
              Zur Liste
            </Button>
            {!isReadOnly && (
              <Button
                look="primary"
                disabled={isBusy}
                aria-busy={isBusy}
                onClick={() => setAsks(true)}
              >
                Als Entwurf zurückholen
              </Button>
            )}
          </>
        ) : null
      }
    >
      <div className="flex flex-col gap-3 text-sm wrap-anywhere">
        {message && <Notice tone="error">{message}</Notice>}
        {shown ? (
          <Version version={shown} options={options} now={now} />
        ) : !list ? (
          isBusy && <p role="status">Die Fassungen werden geladen.</p>
        ) : list.items.length === 0 ? (
          <p>Diese App wurde noch nie veröffentlicht.</p>
        ) : (
          <>
            <ul aria-label="Fassungen" className={flatList}>
              {list.items.map(({ number, publishedAt, publishedBy }) => (
                <li key={number} className="flex items-center gap-3 py-2">
                  <span className="min-w-0 flex-1">
                    <span className="font-semibold">Fassung {number}</span>
                    <span className="text-muted block">
                      {`${when(publishedAt, now)}, ${actorLabel(publishedBy)}`}
                    </span>
                  </span>
                  <Button disabled={isBusy} onClick={() => void open(number)}>
                    Ansehen
                    <span className="sr-only">: Fassung {number}</span>
                  </Button>
                </li>
              ))}
            </ul>
            {list.next !== null && (
              <Button
                className="self-start"
                disabled={isBusy}
                onClick={() => void loadList(list.next)}
              >
                Weitere laden
              </Button>
            )}
          </>
        )}
      </div>
      {asks && shown && (
        <ConfirmSheet
          title="Als Entwurf zurückholen?"
          confirm="Zurückholen"
          onClose={() => setAsks(false)}
          onConfirm={() => void restore(shown.number)}
        >
          {`Der Entwurf wird durch Fassung ${shown.number} ersetzt. Veröffentlicht wird dadurch nichts, und „Rückgängig“ holt den jetzigen Entwurf zurück.`}
        </ConfirmSheet>
      )}
    </Sheet>
  );
}

/** Pages and arrangement of a version, without any entries. */
function Version({
  version: { number, publishedAt, publishedBy, document, places, gaps },
  options,
  now,
}: {
  version: AppEditorVersion;
  options: AppEditorOptions;
  now: string;
}) {
  const lines = gapTexts(gaps, document, options);
  return (
    <>
      <p className="text-muted">
        {`Fassung ${number}, veröffentlicht ${when(publishedAt, now)}, ${actorLabel(publishedBy)}`}
      </p>
      {lines.length > 0 && (
        <Notice tone="error">
          {`Manches davon führt heute nirgends mehr hin: ${lines.join(" ")}`}
        </Notice>
      )}
      {document.pages.length === 0 && <p>Diese Fassung hat keine Seite.</p>}
      {document.pages.map((page) => (
        <section key={page.id} aria-label={page.name}>
          <h3 className="pb-2 text-base font-semibold">{page.name}</h3>
          {page.blocks.length === 0 && (
            <p className="text-muted">Keine Bausteine.</p>
          )}
          <AppGrid blocks={places.filter(({ pageId }) => pageId === page.id)}>
            {({ id, gap }) => {
              const block = page.blocks.find((one) => one.id === id)!;
              return (
                <div className="border-control bg-bg rounded-content min-h-11 flex-1 border border-dashed px-3 py-2">
                  {blockName(block, options)}
                  {gap && <span className="text-notice block">Mit Lücke</span>}
                </div>
              );
            }}
          </AppGrid>
        </section>
      ))}
    </>
  );
}
