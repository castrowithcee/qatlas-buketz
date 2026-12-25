"use client";

import { useEffect, useId, useRef, useState } from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import type { PublicDomain, PublicTarget } from "@/lib/shares";
import { Button, buttonClass } from "./button";
import { controlClass, SwitchMark } from "./choice";
import { ConfirmSheet } from "./confirm-sheet";
import { copyLink } from "./copy-link";
import { Notice } from "./form";
import { Icon } from "./icons";
import { PublicBases } from "./public-bases";
import { isServed, PublicDomainSettings } from "./public-domain";
import {
  endPublicShareAction,
  loadPublicationAction,
  previewPublicationAction,
  publishAction,
  setSearchableAction,
  type PublicAnswer,
} from "./public-share-actions";
import { Sheet } from "./sheet";
import { useFocusAfter } from "./use-focus-after";

const BOX = "bg-raise rounded-box flex min-w-0 items-center gap-2 p-3";
const LINE = "flex min-h-11 flex-wrap items-center justify-between gap-3";

const counted = (count: number, one: string, many: string) =>
  count === 1 ? `1 ${one}` : `${count} ${many}`;

/** What everybody could read then, as the first point of the question. */
function reads(
  { kind }: PublicTarget,
  { pages, files }: { pages: number; files: number },
) {
  if (pages === 0) {
    return "Der Teamspace hat noch keine Seiten. Wer den Link hat, liest die, die dazukommen, auch ohne Konto.";
  }
  const below = pages - 1;
  const what =
    kind === "teamspace"
      ? pages === 1
        ? "1 Seite"
        : `alle ${pages} Seiten`
      : `diese Seite${below > 0 ? ` und ${counted(below, "Unterseite", "Unterseiten")}` : ""}`;
  const with_ = files > 0 ? `, dazu ${counted(files, "Datei", "Dateien")}` : "";
  return `Jeder mit dem Link liest ${what}${with_}, auch ohne Konto. Neue ${kind === "teamspace" ? "Seiten" : "Unterseiten"} kommen automatisch dazu.`;
}

/** The public link of a page or a teamspace, in its sheet "Teilen". */
export function PublicShareSection({ target }: { target: PublicTarget }) {
  const id = useId();
  const [state, setState] = useState<PublicAnswer["state"]>();
  const [asked, setAsked] = useState<{ pages: number; files: number }>();
  const [message, setMessage] = useState<PublicAnswer>();
  const [busy, setBusy] = useState(false);
  const [domain, setDomain] = useState<PublicDomain | null>();
  const [onInstance, setOnInstance] = useState(false);
  const [ending, setEnding] = useState(false);
  const sending = useRef(false);
  const box = useRef<HTMLElement>(null);
  /** Takes the focus once it is there: what was used is gone. */
  const focus = useRef<string>(null);

  useEffect(() => {
    // By preference, not by place in the sheet.
    const next = focus.current
      ?.split(", ")
      .map((it) => box.current?.querySelector<HTMLElement>(it))
      .find((it) => it);
    if (!next) return;
    focus.current = null;
    next.focus();
  }, [state, asked, message]);

  async function run<T extends PublicAnswer>(work: () => Promise<T>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setMessage(undefined);
    const answer = await work().catch(
      () => ({ tone: "error", message: NO_ANSWER }) as PublicAnswer as T,
    );
    sending.current = false;
    setBusy(false);
    if (answer.state !== undefined) setState(answer.state);
    if (answer.message) setMessage(answer);
    return answer;
  }
  const load = useRef(() => run(() => loadPublicationAction(target)));
  useEffect(() => void load.current(), []);
  // Ending takes the globe away that may have opened the sheet.
  useFocusAfter();

  const share = state?.share;
  if (state?.refused === "personal_area") return null;
  const off = state?.refused === "switched_off";
  const domainUrl = isServed(domain) ? `https://${domain!.hostname}/` : null;
  const url = (!off && !onInstance && domainUrl) || share?.url;

  function endShare() {
    if (!share) return;
    focus.current = "[data-publish], [data-message]";
    void run(() =>
      endPublicShareAction({
        target,
        shareId: share.id,
        version: share.version,
      }),
    ).then((answer) => {
      // The domain goes with the share.
      if (answer?.state && !answer.state.share) setDomain(undefined);
    });
  }

  const end = share && (
    <div className={LINE}>
      <span className="text-muted">
        {off
          ? "Der Link ruht, solange sie abgeschaltet sind."
          : "Der Link ist danach sofort ungültig."}
      </span>
      <Button
        look="danger"
        aria-busy={busy}
        onClick={() =>
          // Also asks while it is not known whether there is a domain.
          target.kind === "teamspace" && domain !== null
            ? setEnding(true)
            : endShare()
        }
      >
        Freigabe beenden
      </Button>
    </div>
  );

  return (
    <section
      ref={box}
      aria-labelledby={id}
      className="flex min-w-0 flex-col gap-2.5 text-sm"
    >
      <h3 id={id} className="font-semibold">
        Öffentlicher Link
      </h3>
      <div data-message tabIndex={-1} className="empty:hidden">
        {message && <Notice tone={message.tone}>{message.message}</Notice>}
      </div>
      {state === undefined && !message && <p role="status">Wird geladen…</p>}
      {state &&
        (off ? (
          <>
            <p>
              Der Owner hat öffentliche Freigaben für diesen Workspace
              abgeschaltet.
            </p>
            {target.kind === "teamspace" && share && (
              <PublicDomainSettings
                teamspaceId={target.id}
                domain={domain}
                onChange={setDomain}
                resting
              />
            )}
            {end}
          </>
        ) : share ? (
          <>
            <div className={`${BOX} flex-wrap`}>
              <Icon name="globe" />
              <span className="min-w-0 flex-1 basis-40 break-all">{url}</span>
              <Button
                data-copy
                aria-label="Öffentlichen Link kopieren"
                onClick={async () => {
                  const { tone, text } = await copyLink(url!);
                  setMessage({ tone, message: text });
                }}
              >
                Kopieren
              </Button>
              <a
                href={url}
                target="_blank"
                rel="noreferrer"
                className={buttonClass()}
              >
                Ansehen
              </a>
            </div>
            {domainUrl && (
              <label className="flex min-w-0 flex-col gap-1">
                <span>Adresse</span>
                <select
                  value={onInstance ? "instance" : "domain"}
                  onChange={(event) =>
                    setOnInstance(event.target.value === "instance")
                  }
                  className={controlClass}
                >
                  <option value="domain">{domain!.hostname}</option>
                  <option value="instance">Adresse der Instanz</option>
                </select>
              </label>
            )}
            {target.kind === "teamspace" && (
              <PublicDomainSettings
                teamspaceId={target.id}
                domain={domain}
                onChange={setDomain}
              />
            )}
            <button
              type="button"
              role="switch"
              aria-checked={share.searchable}
              aria-busy={busy}
              onClick={() =>
                void run(() =>
                  setSearchableAction({
                    target,
                    shareId: share.id,
                    version: share.version,
                    searchable: !share.searchable,
                  }),
                )
              }
              className={`${LINE} rounded-control text-left`}
            >
              Suchmaschinen dürfen die Seiten finden
              <SwitchMark on={share.searchable} />
            </button>
            {end}
          </>
        ) : state.inherited ? (
          <p className={BOX}>
            <Icon name="globe" />
            <span className="min-w-0 wrap-anywhere">
              {state.inherited.kind === "teamspace"
                ? `Öffentlich über den Teamspace ${state.inherited.title}`
                : `Öffentlich über die Seite „${state.inherited.title}“`}
            </span>
          </p>
        ) : asked ? (
          <div
            role="group"
            aria-labelledby={`${id}-ask`}
            className="bg-notice-soft rounded-box flex flex-col gap-3 p-4"
          >
            <p id={`${id}-ask`} className="font-semibold">
              Für alle im Internet lesbar machen?
            </p>
            <ul
              id={`${id}-points`}
              className="flex list-disc flex-col gap-1.5 pl-5"
            >
              <li>{reads(target, asked)}</li>
              <li>Kommentare, Namen und Verlauf bleiben verborgen.</li>
              <li>
                Bases und Verweise auf Inhalte, die nicht öffentlich sind,
                zeigen nur „Nicht öffentlich“. Bases gibst du danach einzeln
                frei.
              </li>
            </ul>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                onClick={() => {
                  focus.current = "[data-publish]";
                  setAsked(undefined);
                }}
              >
                Abbrechen
              </Button>
              <Button
                data-confirm
                aria-describedby={`${id}-points`}
                look="primary"
                aria-busy={busy}
                onClick={async () => {
                  focus.current = "[data-copy], [data-message]";
                  await run(() => publishAction(target));
                  setAsked(undefined);
                }}
              >
                Veröffentlichen
              </Button>
            </div>
          </div>
        ) : (
          <div className={LINE}>
            <span className="text-muted">
              Nur Personen und Gruppen mit Zugriff können lesen.
            </span>
            <Button
              data-publish
              icon="globe"
              aria-busy={busy}
              onClick={async () => {
                const answer = await run(() =>
                  previewPublicationAction(target),
                );
                if (!answer?.preview) return;
                focus.current = "[data-confirm]";
                setAsked(answer.preview);
              }}
            >
              Veröffentlichen
            </Button>
          </div>
        ))}
      {target.kind === "page" && !off && (share ?? state?.inherited) && (
        <PublicBases key={share?.id ?? "inherited"} pageId={target.id} />
      )}
      {ending && (
        <ConfirmSheet
          title="Freigabe beenden?"
          confirm="Freigabe beenden"
          onClose={() => setEnding(false)}
          onConfirm={() => {
            setEnding(false);
            endShare();
          }}
        >
          {domain
            ? `Der Link ist sofort ungültig. Auch unter ${domain.hostname} ist dann nichts mehr zu lesen, und die Domain wird hier entfernt.`
            : "Der Link ist sofort ungültig. Ist eine eigene Domain eingetragen, ist auch dort nichts mehr zu lesen, und sie wird hier entfernt."}
        </ConfirmSheet>
      )}
    </section>
  );
}

/** The sheet of a whole teamspace. Its people and groups have their own page. */
export function TeamspaceShareSheet({
  teamspace,
  onClose,
}: {
  teamspace: { id: string; name: string };
  onClose: () => void;
}) {
  return (
    <Sheet title={`„${teamspace.name}“ teilen`} onClose={onClose}>
      <PublicShareSection target={{ kind: "teamspace", id: teamspace.id }} />
    </Sheet>
  );
}

export function TeamspaceShareButton({
  teamspace,
}: {
  teamspace: { id: string; name: string };
}) {
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <Button icon="share" className="self-start" onClick={() => setOpen(true)}>
        Teilen
      </Button>
      {isOpen && (
        <TeamspaceShareSheet
          teamspace={teamspace}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
