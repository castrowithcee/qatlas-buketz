"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { GUEST_LIMITS } from "@/lib/boards/guest-rules";
import type { GuestLink } from "@/lib/shares";
import { Button } from "../button";
import { Segmented } from "../choice";
import { ConfirmSheet } from "../confirm-sheet";
import { copyLink } from "../copy-link";
import { DateField } from "../date-field";
import { Notice } from "../form";
import {
  changeGuestLinkAction,
  createGuestLinkAction,
  endGuestLinkAction,
  loadGuestLinksAction,
  type GuestLinkAnswer,
} from "../guest-link-actions";
import { Icon } from "../icons";
import { flatList } from "../property";
import { Sheet } from "../sheet";
import { useFocusAfter } from "../use-focus-after";

const DAY = 86_400_000;
const shownDay = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium" });
/** Of a calendar date in UTC. */
const createdDay = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "medium",
  timeZone: "UTC",
});
const DETAIL = "text-muted text-[0.8125rem] leading-[1.125rem] wrap-anywhere";

/** As the value of a date input, on the clock of the person. */
function dayOf(date: Date): string {
  const two = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}
const dayIn = (days: number) => dayOf(new Date(Date.now() + days * DAY));

const kindOf = ({ canDraw }: Pick<GuestLink, "canDraw">) =>
  canDraw ? "Mitzeichnen" : "Ansehen";
const until = ({ expiresAt }: GuestLink) =>
  shownDay.format(new Date(expiresAt));

type Settings = { canDraw: boolean; expiresAt: string };

/** What a link lets guests do and for how long. */
function LinkForm({
  link,
  busy,
  submit,
  onSend,
  onCancel,
}: {
  /** Of a link that is changed. */
  link?: GuestLink;
  busy: boolean;
  submit: string;
  onSend: (settings: Settings) => void;
  onCancel?: () => void;
}) {
  const id = useId();
  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const entered = new FormData(event.currentTarget);
    onSend({
      canDraw: entered.get(`${id}-kind`) === "draw",
      // The whole day counts, where the person is.
      expiresAt: new Date(`${entered.get("until")}T23:59:59`).toISOString(),
    });
  }
  return (
    <form onSubmit={send} className="flex w-full flex-col gap-3">
      <Segmented
        label="Gäste dürfen"
        name={`${id}-kind`}
        defaultValue={link?.canDraw ? "draw" : "view"}
        options={[
          { id: "view", label: "Ansehen" },
          { id: "draw", label: "Mitzeichnen" },
        ]}
      />
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1 basis-40">
          <DateField
            label="Gilt bis einschließlich"
            name="until"
            required
            defaultValue={
              link && !link.isExpired
                ? dayOf(new Date(link.expiresAt))
                : dayIn(GUEST_LIMITS.linkDays)
            }
            min={dayIn(0)}
            max={dayIn(GUEST_LIMITS.linkMaxDays)}
          />
        </div>
        {onCancel && <Button onClick={onCancel}>Abbrechen</Button>}
        {/* Not disabled while it waits: that would lose the focus. */}
        <Button type="submit" look="primary" aria-busy={busy}>
          {submit}
        </Button>
      </div>
    </form>
  );
}

function LinkRow({
  link,
  isResting,
  form,
  onChange,
  onEnd,
}: {
  link: GuestLink;
  /** Guests are switched off. */
  isResting: boolean;
  /** Open to change the link, in place of its buttons. */
  form: ReactNode;
  onChange: () => void;
  onEnd: () => void;
}) {
  const isUsedUp = link.canDraw && link.isUsedUp && !link.isExpired;
  const which = <span className="sr-only">: Link bis {until(link)}</span>;
  return (
    <li className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2 py-2.5">
      <Icon name={link.canDraw && !isUsedUp ? "edit" : "eye"} />
      <span className="flex min-w-0 flex-1 basis-40 flex-col">
        <span className="font-semibold">
          {kindOf(link)}
          {isUsedUp && " aufgebraucht"}
        </span>
        {isUsedUp && (
          <span>
            Gäste können damit nur noch ansehen. Lege zum Mitzeichnen einen
            neuen Link an.
          </span>
        )}
        <span className={DETAIL}>
          {link.isExpired
            ? `Abgelaufen am ${until(link)}`
            : `${isResting ? "Ruht, gilt" : "Gilt"} bis ${until(link)}`}
          , angelegt am {createdDay.format(new Date(link.createdOn))}
        </span>
      </span>
      {form || (
        <span className="flex flex-wrap gap-2">
          <Button data-change={link.id} onClick={onChange}>
            Ändern{which}
          </Button>
          <Button look="danger" onClick={onEnd}>
            Beenden{which}
          </Button>
        </span>
      )}
    </li>
  );
}

const REFUSED = {
  personal_area:
    "Boards in einem persönlichen Bereich lassen sich nicht mit Gästen teilen. Verschiebe das Board dafür in ein Projekt oder einen Teamspace.",
  switched_off:
    "Der Owner hat Links für Gäste in diesem Workspace abgeschaltet. Solange öffnet keiner etwas.",
};

/** The sheet "Teilen" of a board: the links with which guests come to it. */
export function GuestLinksSheet({
  board,
  isReadOnly,
  onClose,
}: {
  board: { id: string; name: string };
  /** Nobody can draw at the place now, as when it is archived. */
  isReadOnly: boolean;
  onClose: () => void;
}) {
  const id = useId();
  const [state, setState] = useState<GuestLinkAnswer["state"]>();
  const [message, setMessage] =
    useState<Pick<GuestLinkAnswer, "tone" | "message">>();
  /** The address of a link that was made here. Closed, the sheet has forgotten it. */
  const [created, setCreated] = useState<string>();
  const [changing, setChanging] = useState<string>();
  const [ending, setEnding] = useState<GuestLink>();
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  /** Takes the focus once it is there: what was used is gone. */
  const focus = useRef<string>(null);
  useEffect(() => {
    const next =
      focus.current && box.current?.querySelector<HTMLElement>(focus.current);
    if (!next) return;
    focus.current = null;
    next.focus();
  }, [state, message, created, changing]);

  async function run<T extends GuestLinkAnswer>(work: () => Promise<T>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setMessage(undefined);
    const answer = await work().catch(
      () => ({ tone: "error", message: NO_ANSWER }) as GuestLinkAnswer as T,
    );
    sending.current = false;
    setBusy(false);
    if (answer.state !== undefined) setState(answer.state);
    if (answer.message) setMessage(answer);
    return answer;
  }
  const load = useRef(() => run(() => loadGuestLinksAction(board.id)));
  useEffect(() => void load.current(), []);
  // Ending the last link takes the mark away that may have opened the sheet.
  useFocusAfter();

  async function create(settings: Settings) {
    const answer = await run(() =>
      createGuestLinkAction({ boardId: board.id, ...settings }),
    );
    if (!answer?.url) return;
    focus.current = "[data-copy]";
    setCreated(answer.url);
  }
  async function change({ id, version }: GuestLink, settings: Settings) {
    const answer = await run(() =>
      changeGuestLinkAction({
        boardId: board.id,
        linkId: id,
        version,
        ...settings,
      }),
    );
    if (answer?.tone !== "info") return;
    focus.current = `[data-change="${id}"]`;
    setChanging(undefined);
  }
  async function end({ id, version }: GuestLink) {
    setEnding(undefined);
    focus.current = "[data-message]";
    await run(() =>
      endGuestLinkAction({ boardId: board.id, linkId: id, version }),
    );
    if (created?.includes(id)) setCreated(undefined);
  }

  const links = state?.links ?? [];
  const refused = state?.refused;
  const isFull =
    links.filter(({ isExpired }) => !isExpired).length >=
    GUEST_LIMITS.linksPerBoard;
  return (
    <>
      <Sheet title={`„${board.name}“ teilen`} onClose={onClose}>
        <div ref={box} className="flex min-w-0 flex-col gap-4 text-sm">
          {refused !== "personal_area" && (
            <p>
              Jeder mit dem Link kommt ohne Konto auf dieses Board, auch wenn
              der Link weitergegeben wurde. Gäste sehen alles, was darauf steht,
              und die Namen derer, die gerade da sind. Sonst sehen sie nichts
              aus diesem Workspace.
            </p>
          )}
          <div
            data-message
            tabIndex={-1}
            className="bg-surface sticky -top-4 z-10 py-1 empty:hidden"
          >
            {message && <Notice tone={message.tone}>{message.message}</Notice>}
          </div>
          {state === undefined && !message && (
            <p role="status">Wird geladen…</p>
          )}
          {refused && (
            <p className="bg-notice-soft rounded-box p-3">{REFUSED[refused]}</p>
          )}
          {state && !refused && isReadOnly && (
            <p className="bg-notice-soft rounded-box p-3">
              Der Ort ist archiviert. Bis er wieder offen ist, können Gäste das
              Board nur ansehen.
            </p>
          )}
          {created && (
            <section
              aria-label="Neuer Link"
              className="bg-raise rounded-box flex min-w-0 flex-col gap-2 p-3"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Icon name="link" />
                <span className="min-w-0 flex-1 basis-40 break-all">
                  {created}
                </span>
                <Button
                  data-copy
                  look="primary"
                  aria-label="Link für Gäste kopieren"
                  aria-describedby={`${id}-once`}
                  onClick={async () => {
                    const { tone, text } = await copyLink(created);
                    setMessage({ tone, message: text });
                  }}
                >
                  Kopieren
                </Button>
              </div>
              <p id={`${id}-once`}>
                Kopiere die Adresse jetzt. Sie lässt sich danach nicht mehr
                abrufen.
              </p>
            </section>
          )}
          {links.length > 0 && (
            <ul aria-label="Links für Gäste" className={flatList}>
              {links.map((link) => (
                <LinkRow
                  key={link.id}
                  link={link}
                  isResting={refused === "switched_off"}
                  onChange={() => {
                    focus.current = `[data-form="${link.id}"] input:checked`;
                    setChanging(link.id);
                  }}
                  onEnd={() => setEnding(link)}
                  form={
                    changing === link.id && (
                      <div data-form={link.id} className="w-full">
                        <LinkForm
                          link={link}
                          busy={busy}
                          submit="Speichern"
                          onSend={(settings) => void change(link, settings)}
                          onCancel={() => {
                            focus.current = `[data-change="${link.id}"]`;
                            setChanging(undefined);
                          }}
                        />
                      </div>
                    )
                  }
                />
              ))}
            </ul>
          )}
          {state && !refused && (
            <section
              aria-labelledby={`${id}-new`}
              className="flex flex-col gap-2.5"
            >
              <h3 id={`${id}-new`} className="font-semibold">
                Neuer Link für Gäste
              </h3>
              {isFull ? (
                <p>
                  Mehr als {GUEST_LIMITS.linksPerBoard} Links zugleich gibt es
                  je Board nicht. Beende einen, um einen neuen anzulegen.
                </p>
              ) : (
                <LinkForm
                  busy={busy}
                  submit="Link anlegen"
                  onSend={(settings) => void create(settings)}
                />
              )}
            </section>
          )}
        </div>
      </Sheet>
      {ending && (
        <ConfirmSheet
          title="Link beenden?"
          confirm="Link beenden"
          onClose={() => setEnding(undefined)}
          onConfirm={() => void end(ending)}
        >
          Der Link „{kindOf(ending)}“ bis {until(ending)} ist sofort ungültig,
          auch für alle, die gerade darüber auf dem Board sind. Er lässt sich
          nicht zurückholen. Was Gäste gezeichnet haben, bleibt.
        </ConfirmSheet>
      )}
    </>
  );
}

/** In the head of a board that guests can come to, the way to their links. */
export function GuestLinksMark({
  count,
  onOpen,
}: {
  count: number;
  onOpen: () => void;
}) {
  const text = count === 1 ? "1 Link für Gäste" : `${count} Links für Gäste`;
  return (
    <button
      type="button"
      aria-label={`${text}, Teilen öffnen`}
      data-tip={text}
      aria-haspopup="dialog"
      onClick={onOpen}
      className="rounded-control text-muted hover:bg-hover hover:text-fg inline-flex size-[26px] shrink-0 items-center justify-center pointer-coarse:size-[44px]"
    >
      <Icon name="link" className="size-4" />
    </button>
  );
}
