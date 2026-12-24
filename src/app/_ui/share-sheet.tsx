"use client";

import Link from "next/link";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { pagePath, sharedPagePath } from "@/lib/auth/routes";
import type { PagePlace } from "@/lib/pages";
import type { PageShare, ShareRole } from "@/lib/shares";
import { Avatar } from "./actor";
import { Button } from "./button";
import { Check, controlClass } from "./choice";
import { ConfirmSheet } from "./confirm-sheet";
import { COPY, copyLink } from "./copy-link";
import { holderName } from "./ending-shares";
import { Notice } from "./form";
import { Icon, type IconName } from "./icons";
import { flatList } from "./property";
import { PublicShareSection } from "./public-share-section";
import {
  changeShareAction,
  endShareAction,
  loadSharesAction,
  sharePageAction,
  type ShareAnswer,
  type ShareList,
} from "./share-actions";
import { Sheet } from "./sheet";

const day = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium" });
const DETAIL = "text-muted text-[0.8125rem] leading-[1.125rem] wrap-anywhere";
const ROW = "flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm";

type Change = { roleId?: string; subpages?: boolean };
type Asked = { title: string; text: string; confirm: string; run: () => void };

function detailOf({ holder }: PageShare): string {
  switch (holder.kind) {
    case "account":
      return holder.external ? `${holder.email}, Gast, extern` : holder.email;
    case "group":
      if (holder.memberCount === null) return "";
      return holder.memberCount === 1
        ? "1 Person"
        : `${holder.memberCount} Personen`;
    case "invitation":
      return holder.expired
        ? "Einladung abgelaufen"
        : `Eingeladen, Link gilt bis ${day.format(new Date(holder.expiresAt))}`;
  }
}

function Sign({ icon }: { icon: IconName }) {
  return (
    <span className="bg-raise text-muted inline-flex size-[1.375rem] shrink-0 items-center justify-center rounded-full max-md:hidden">
      <Icon name={icon} className="size-3.5" />
    </span>
  );
}

function Holder({ share, detail }: { share: PageShare; detail: string }) {
  const { holder } = share;
  const name = holderName(share);
  return (
    <>
      {holder.kind === "account" ? (
        <span className="flex max-md:hidden">
          <Avatar name={name} id={holder.id} />
        </span>
      ) : (
        <Sign icon={holder.kind === "group" ? "users" : "mail"} />
      )}
      <span className="flex min-w-0 flex-1 basis-32 flex-col">
        <span className="font-semibold wrap-anywhere">{name}</span>
        <span className={DETAIL}>{detail}</span>
      </span>
    </>
  );
}

/** One share of this page. What takes access away is asked before. */
function ShareRow({
  share,
  roles,
  pending,
  canInvite,
  onChange,
  onEnd,
  onAsk,
  onInvite,
}: {
  share: PageShare;
  /** The one with the fewest permissions first. */
  roles: ShareRole[];
  /** What was just chosen and is not answered yet. */
  pending: Change | undefined;
  canInvite: boolean;
  onChange: (change: Change) => void;
  onEnd: () => void;
  onAsk: (asked: Asked) => void;
  onInvite: () => void;
}) {
  const { holder } = share;
  const name = holderName(share);
  const place = (id: string) => roles.findIndex((role) => role.id === id);
  const isInvitation = holder.kind === "invitation";
  return (
    <li className={ROW}>
      <Holder share={share} detail={detailOf(share)} />
      <span className="flex items-center gap-1">
        <select
          aria-label={`Rolle von ${name}`}
          value={pending?.roleId ?? share.role.id}
          className={`${controlClass} w-[8.5rem]!`}
          onChange={({ target: { value } }) => {
            const run = () => onChange({ roleId: value });
            if (place(value) > place(share.role.id)) return run();
            onAsk({
              title: "Rolle ändern",
              text: `„${roles[place(value)]!.name}“ statt „${share.role.name}“: ${name} darf hier dann weniger. Das gilt sofort.`,
              confirm: "Rolle ändern",
              run,
            });
          }}
        >
          {roles.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <Button
          look="quiet"
          icon="close"
          label={`${name} den Zugriff entziehen`}
          onClick={() =>
            onAsk({
              title: "Zugriff entziehen",
              text: isInvitation
                ? `Die Einladung an ${name} öffnet diese Seite dann nicht mehr.`
                : `${name} verliert diese Freigabe${share.subpages ? " mit allen Unterseiten" : ""} sofort, auch wenn die Seite gerade offen ist. Zugriff über den Ort oder eine andere Freigabe bleibt.`,
              confirm: "Zugriff entziehen",
              run: onEnd,
            })
          }
        />
      </span>
      <span className="flex w-full flex-wrap items-center gap-x-3 md:pl-[2.125rem]">
        <Check
          aria-label={`Mit Unterseiten für ${name}`}
          checked={pending?.subpages ?? share.subpages}
          onChange={({ target: { checked } }) => {
            const run = () => onChange({ subpages: checked });
            if (checked) return run();
            onAsk({
              title: "Ohne Unterseiten teilen",
              text: `${name} verliert über diese Freigabe sofort den Zugriff auf alle Unterseiten.`,
              confirm: "Unterseiten entziehen",
              run,
            });
          }}
        >
          Mit Unterseiten
        </Check>
        {isInvitation && holder.expired && canInvite && (
          <Button className="ml-auto" onClick={onInvite}>
            Erneut einladen
          </Button>
        )}
      </span>
    </li>
  );
}

/** Whom a single page is shared with, and sharing it with more people and groups. */
export function ShareSheet({
  workspaceId,
  place,
  placeName,
  page,
  onClose,
}: {
  workspaceId: string;
  place: PagePlace;
  placeName: string;
  page: { id: string; title: string };
  onClose: () => void;
}) {
  const id = useId();
  const [list, setList] = useState<ShareList | null>();
  const [message, setMessage] = useState<Pick<
    ShareAnswer,
    "tone" | "message"
  > | null>(null);
  const [pending, setPending] = useState<{ id: string; change: Change }>();
  const [asked, setAsked] = useState<Asked | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const notice = useRef<HTMLDivElement>(null);

  /** Whether it was done. */
  async function run(work: () => Promise<ShareAnswer>): Promise<boolean> {
    if (sending.current) return false;
    sending.current = true;
    setBusy(true);
    setMessage(null);
    const answer = await work().catch((): ShareAnswer => ({
      tone: "error",
      message: NO_ANSWER,
    }));
    sending.current = false;
    setBusy(false);
    setPending(undefined);
    if (answer.list !== undefined) setList(answer.list);
    if (answer.message) setMessage(answer);
    return answer.tone === "info";
  }
  const load = useRef(() => run(() => loadSharesAction(page.id)));
  useEffect(() => void load.current(), []);

  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const entered = new FormData(form);
    const isDone = await run(() =>
      sharePageAction({
        pageId: page.id,
        who: String(entered.get("who")),
        roleId: String(entered.get("roleId")),
        subpages: entered.has("subpages"),
      }),
    );
    // Role and subpages stay for the next one.
    if (isDone) {
      form.querySelector<HTMLInputElement>("[name=who]")!.value = "";
    }
  }

  function change(share: PageShare, change: Change) {
    if (sending.current) return;
    setPending({ id: share.id, change });
    void run(() =>
      changeShareAction({
        pageId: page.id,
        shareId: share.id,
        version: share.version,
        ...change,
      }),
    );
  }
  async function end(share: PageShare) {
    await run(() =>
      endShareAction({
        pageId: page.id,
        shareId: share.id,
        version: share.version,
      }),
    );
    // Its row is gone with the button that had the focus.
    notice.current?.focus();
  }

  const isPersonal = place.kind === "personal";
  const what =
    list?.takesGroups === false
      ? "E-Mail-Adresse"
      : "E-Mail-Adresse oder Gruppe";
  const rows = (own: boolean): PageShare[] =>
    list?.shares.filter((share) => (share.page.id === page.id) === own) ?? [];
  let body: ReactNode = null;
  if (list) {
    body = (
      <>
        <form
          onSubmit={(event) => void invite(event)}
          className="flex flex-col gap-2 text-sm"
        >
          <div className="flex flex-wrap gap-2">
            <input
              name="who"
              aria-label={what}
              aria-describedby={`${id}-hint`}
              placeholder={what}
              list={`${id}-groups`}
              autoComplete="off"
              autoCapitalize="none"
              required
              className={`${controlClass} flex-1 basis-full`}
            />
            <datalist id={`${id}-groups`}>
              {list.groups.map((name, at) => (
                <option key={at} value={name} />
              ))}
            </datalist>
            <select
              name="roleId"
              aria-label="Rolle"
              aria-describedby={`${id}-roles`}
              defaultValue={list.roles[0]?.id}
              className={`${controlClass} w-auto! flex-1 basis-32`}
            >
              {list.roles.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
            {/* Not disabled while it waits: that would lose the focus. */}
            <Button type="submit" look="primary" aria-busy={busy}>
              Einladen
            </Button>
          </div>
          <Check name="subpages">Mit Unterseiten, auch späteren</Check>
          <p id={`${id}-hint`} className={DETAIL}>
            {list.canInvite
              ? "Eine unbekannte E-Mail wird als Gast eingeladen und sieht nur diese Freigabe."
              : "Du kannst mit allen teilen, die schon im Workspace sind. Neue Personen lädt ein Owner oder Admin des Workspace ein."}
          </p>
          <p id={`${id}-roles`} className={DETAIL}>
            Bearbeiter ändern Titel und Inhalt, alle anderen lesen. Kommentare
            gibt es auf Seiten noch nicht.
          </p>
        </form>
        <div
          ref={notice}
          tabIndex={-1}
          className="bg-surface sticky -top-4 z-10 py-1 empty:hidden"
        >
          {message && <Notice tone={message.tone}>{message.message}</Notice>}
        </div>
        <ul aria-label="Zugriff" className={flatList}>
          <li className={ROW}>
            <Sign icon={isPersonal ? "lock" : "users"} />
            <span className="flex min-w-0 flex-1 basis-32 flex-col">
              <span className="font-semibold wrap-anywhere">
                {isPersonal
                  ? "Alle mit Zugriff auf deinen persönlichen Bereich"
                  : `Alle mit Zugriff auf ${placeName}`}
              </span>
              <span className={DETAIL}>Übernommen</span>
            </span>
          </li>
          {rows(true).map((share) => (
            <ShareRow
              key={share.id}
              share={share}
              roles={list.roles}
              canInvite={list.canInvite}
              pending={pending?.id === share.id ? pending.change : undefined}
              onChange={(next) => change(share, next)}
              onEnd={() => void end(share)}
              onAsk={setAsked}
              onInvite={() =>
                void run(() =>
                  sharePageAction({
                    pageId: page.id,
                    who: holderName(share),
                    roleId: share.role.id,
                    subpages: share.subpages,
                  }),
                )
              }
            />
          ))}
          {rows(false).map((share) => (
            <li key={share.id} className={ROW}>
              <Holder
                share={share}
                detail={`${share.role.name}, übernommen von „${share.page.title}“`}
              />
              <Link
                href={pagePath(workspaceId, place, share.page.id)}
                aria-label={`Dort ändern: „${share.page.title}“`}
                onClick={onClose}
                className="min-h-target inline-flex items-center underline"
              >
                Dort ändern
              </Link>
            </li>
          ))}
        </ul>
        {!isPersonal && (
          <PublicShareSection target={{ kind: "page", id: page.id }} />
        )}
      </>
    );
  }

  return (
    <>
      <Sheet
        title={`„${page.title}“ teilen`}
        onClose={onClose}
        footer={
          <>
            <Button
              icon="link"
              className="mr-auto"
              onClick={async () => {
                const { tone, text } = await copyLink(
                  sharedPagePath(workspaceId, page.id),
                );
                setMessage({ tone, message: text });
              }}
            >
              {COPY.label}
            </Button>
            <Button look="primary" onClick={onClose}>
              Fertig
            </Button>
          </>
        }
      >
        {list === undefined && !message && <p role="status">Wird geladen…</p>}
        {!list && message && (
          <Notice tone={message.tone}>{message.message}</Notice>
        )}
        {body}
      </Sheet>
      {asked && (
        <ConfirmSheet
          title={asked.title}
          confirm={asked.confirm}
          onClose={() => setAsked(null)}
          onConfirm={() => {
            setAsked(null);
            asked.run();
          }}
        >
          {asked.text}
        </ConfirmSheet>
      )}
    </>
  );
}
