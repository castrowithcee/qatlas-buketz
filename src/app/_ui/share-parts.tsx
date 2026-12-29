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
import type { PeopleScope } from "@/lib/people/rules";
import type { ShareHolder } from "@/lib/shares";
import { Avatar } from "./actor";
import { Button } from "./button";
import { Select } from "./choice";
import { ConfirmSheet } from "./confirm-sheet";
import { COPY, copyLink } from "./copy-link";
import { holderName } from "./ending-shares";
import { Notice } from "./form";
import { Icon, type IconName } from "./icons";
import { groupOptions } from "./people-search";
import { Sheet } from "./sheet";

/** What the sheets have in common that show who has access to a single page or app and change it. */

export const SHARE_DETAIL =
  "text-muted text-[0.8125rem] leading-[1.125rem] wrap-anywhere";
export const SHARE_ROW =
  "flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm";

const day = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium" });

export type SharingAnswer<List> = {
  tone: "info" | "error";
  message: string;
  /** As it is now. Null: the account may not manage the access, or not any more. Missing: unknown. */
  list?: List | null;
};
type Message = Pick<SharingAnswer<unknown>, "tone" | "message">;
type Asked = { title: string; text: string; confirm: string; run: () => void };

/** The list with everything that changes it, one after another. Each answer brings the list as it is then. */
export function useSharing<List, Change = never>(
  load: () => Promise<SharingAnswer<List>>,
) {
  const [list, setList] = useState<List | null>();
  const [message, setMessage] = useState<Message | null>(null);
  const [pending, setPending] = useState<{ id: string; change: Change }>();
  const [asked, setAsked] = useState<Asked | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const notice = useRef<HTMLDivElement>(null);

  /** Whether it was done. */
  async function run(
    work: () => Promise<SharingAnswer<List>>,
  ): Promise<boolean> {
    if (sending.current) return false;
    sending.current = true;
    setBusy(true);
    setMessage(null);
    const answer = await work().catch((): SharingAnswer<List> => ({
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
  const first = useRef(() => run(load));
  useEffect(() => void first.current(), []);

  return {
    list,
    message,
    setMessage,
    asked,
    setAsked,
    busy,
    notice,
    run,
    /** What was just chosen for this one and is not answered yet. */
    pendingOf: (id: string) =>
      pending?.id === id ? pending.change : undefined,
    change(
      id: string,
      change: Change,
      work: () => Promise<SharingAnswer<List>>,
    ) {
      if (sending.current) return;
      setPending({ id, change });
      void run(work);
    },
    async end(work: () => Promise<SharingAnswer<List>>) {
      await run(work);
      // Its row is gone with the button that had the focus.
      notice.current?.focus();
    },
  };
}
type Sharing = Pick<
  ReturnType<typeof useSharing<unknown>>,
  "list" | "message" | "setMessage" | "asked" | "setAsked"
>;

export function SharingSheet({
  title,
  path,
  sharing: { list, message, setMessage, asked, setAsked },
  onClose,
  children,
}: {
  title: string;
  /** Of what is shared, as those reach it whom it is shared with. Null while they do not. */
  path: string | null;
  sharing: Sharing;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <>
      <Sheet
        title={title}
        onClose={onClose}
        footer={
          <>
            {path && (
              <Button
                icon="link"
                className="mr-auto"
                onClick={async () => {
                  const { tone, text } = await copyLink(path);
                  setMessage({ tone, message: text });
                }}
              >
                {COPY.label}
              </Button>
            )}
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
        {children}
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

/** What became of the last change, in sight while what stands below it scrolls. */
export function SharingNotice({
  sharing: { notice, message },
}: {
  sharing: Pick<ReturnType<typeof useSharing<unknown>>, "notice" | "message">;
}) {
  return (
    <div
      ref={notice}
      tabIndex={-1}
      className="bg-surface sticky -top-4 z-10 py-1 empty:hidden"
    >
      {message && <Notice tone={message.tone}>{message.message}</Notice>}
    </div>
  );
}

type Choice = { id: string; name: string };

/** Adds somebody who is searched for, a group, or an address that nobody has yet. */
export function HolderForm({
  scope,
  takesGroups,
  groups,
  canInvite,
  label,
  choices,
  hint,
  note,
  busy,
  onAdd,
  children,
}: {
  scope: PeopleScope;
  takesGroups: boolean;
  /** Those that can be added. */
  groups: { id: string; name: string }[];
  /** Whether an unknown address is invited. */
  canInvite: boolean;
  /** Of what is chosen for them. */
  label: string;
  choices: readonly Choice[];
  /** Whom one can add. */
  hint: string;
  /** What the choices mean. */
  note: string;
  busy: boolean;
  /** Whether it was done. `who` is a HolderChoice, `choice` the id of one of the choices. */
  onAdd: (who: string, choice: string, entered: FormData) => Promise<boolean>;
  children?: ReactNode;
}) {
  const id = useId();
  /** Counts them: with each the choice begins anew. */
  const [added, setAdded] = useState(0);
  const what = takesGroups ? "Person oder Gruppe" : "Person";
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const entered = new FormData(form);
    const isDone = await onAdd(
      String(entered.get("who")),
      String(entered.get("choice")),
      entered,
    );
    // Everything else stays for the next one.
    if (isDone) setAdded((count) => count + 1);
  }
  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="flex flex-col gap-2 text-sm"
    >
      <div className="flex flex-wrap gap-2">
        <div className="min-w-0 flex-1 basis-full">
          <Select
            key={added}
            name="who"
            label={what}
            hideLabel
            aria-describedby={`${id}-hint`}
            empty={`${what} suchen`}
            people={{
              scope,
              besides: groupOptions(groups),
              address: canInvite ? "Als Gast einladen" : "E-Mail-Adresse",
            }}
            required
          />
        </div>
        <div className="min-w-0 flex-1 basis-32">
          <Select
            name="choice"
            label={label}
            hideLabel
            aria-describedby={`${id}-note`}
            options={choices}
            defaultValue={choices[0]?.id}
          />
        </div>
        {/* Not disabled while it waits: that would lose the focus. */}
        <Button type="submit" look="primary" aria-busy={busy}>
          Einladen
        </Button>
      </div>
      {children}
      <p id={`${id}-hint`} className={SHARE_DETAIL}>
        {hint}
      </p>
      <p id={`${id}-note`} className={SHARE_DETAIL}>
        {note}
      </p>
    </form>
  );
}

export function HolderSign({ icon }: { icon: IconName }) {
  return (
    <span className="bg-raise text-muted inline-flex size-[1.375rem] shrink-0 items-center justify-center rounded-full max-md:hidden">
      <Icon name={icon} className="size-3.5" />
    </span>
  );
}

function detailOf(holder: ShareHolder): string {
  switch (holder.kind) {
    case "account":
      return [holder.email, holder.external && "Gast, extern"]
        .filter(Boolean)
        .join(", ");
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

export function Holder({
  holder,
  detail = detailOf(holder),
}: {
  holder: ShareHolder;
  /** In place of what there is to say of the holder. */
  detail?: string;
}) {
  const name = holderName({ holder });
  return (
    <>
      {holder.kind === "account" ? (
        <span className="flex max-md:hidden">
          <Avatar name={name} id={holder.id} />
        </span>
      ) : (
        <HolderSign icon={holder.kind === "group" ? "users" : "mail"} />
      )}
      <span className="flex min-w-0 flex-1 basis-32 flex-col">
        <span className="font-semibold wrap-anywhere">{name}</span>
        <span className={SHARE_DETAIL}>{detail}</span>
      </span>
    </>
  );
}

/** Somebody with access, and what can be changed of it. What takes access away is asked before. */
export function HolderRow({
  holder,
  label,
  choices,
  value,
  chosen = value,
  isFixed = false,
  ending,
  onAsk,
  onChange,
  onEnd,
  onInvite,
  children,
}: {
  holder: ShareHolder;
  /** Of what is chosen for the holder. */
  label: string;
  /** What allows least first. */
  choices: readonly Choice[];
  value: string;
  /** What was just chosen and is not answered yet. */
  chosen?: string;
  /** Whether it can only be taken away. */
  isFixed?: boolean;
  /** What the holder loses with it. */
  ending: string;
  onAsk: (asked: Asked) => void;
  onChange: (choice: string) => void;
  onEnd: () => void;
  /** Sends an expired invitation anew. Missing for whoever may not. */
  onInvite?: () => void;
  children?: ReactNode;
}) {
  const name = holderName({ holder });
  const at = (id: string) => choices.findIndex((choice) => choice.id === id);
  const nameOf = (id: string) => choices[at(id)]?.name;
  const invite = holder.kind === "invitation" && holder.expired && onInvite;
  return (
    <li className={SHARE_ROW}>
      <Holder holder={holder} />
      <span className="flex items-center gap-1">
        {isFixed ? (
          <span className="text-muted">{nameOf(value)}</span>
        ) : (
          <span className="w-[8.5rem]">
            <Select
              label={`${label} von ${name}`}
              hideLabel
              options={choices}
              value={chosen}
              onChange={({ target: { value: next } }) => {
                const run = () => onChange(next);
                if (at(next) > at(value)) return run();
                onAsk({
                  title: `${label} ändern`,
                  text: `„${nameOf(next)}“ statt „${nameOf(value)}“: ${name} darf hier dann weniger. Das gilt sofort.`,
                  confirm: `${label} ändern`,
                  run,
                });
              }}
            />
          </span>
        )}
        <Button
          look="quiet"
          icon="close"
          label={`${name} den Zugriff entziehen`}
          onClick={() =>
            onAsk({
              title: "Zugriff entziehen",
              text: ending,
              confirm: "Zugriff entziehen",
              run: onEnd,
            })
          }
        />
      </span>
      {(children || invite) && (
        <span className="flex w-full flex-wrap items-center gap-x-3 md:pl-[2.125rem]">
          {children}
          {invite && (
            <Button className="ml-auto" onClick={invite}>
              Erneut einladen
            </Button>
          )}
        </span>
      )}
    </li>
  );
}
