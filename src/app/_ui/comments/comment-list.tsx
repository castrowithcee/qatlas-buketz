"use client";

import {
  useActionState,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { markReadAction } from "@/app/(app)/hinweise/actions";
import { Actor, Avatar, actorLabel } from "@/app/_ui/actor";
import { buttonClass, Button } from "@/app/_ui/button";
import { MarkdownField } from "@/app/_ui/editor/markdown-field";
import { Notice } from "@/app/_ui/form";
import { useIsDeleted } from "@/app/_ui/item-deleted";
import { OlderButton } from "@/app/_ui/older-button";
import { LostInputs } from "@/app/_ui/own-text";
import { SaveBar, SaveMark } from "@/app/_ui/save-state";
import { sectionClass, sectionHeading } from "@/app/_ui/section";
import { notificationsRead } from "@/app/_ui/unread";
import { useHeightVar } from "@/app/_ui/use-height-var";
import { useOlder } from "@/app/_ui/use-older";
import {
  discardUnsent,
  outcomeOf,
  useSave,
  useUnsent,
} from "@/app/_ui/use-save";
import { useTextEditor } from "@/app/_ui/use-text-editor";
import { COMMENT_MAX_LENGTH } from "@/lib/tasks/rules";
import { SafeMarkdown } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/markdown";
import type { CommentFocus, CommentItem } from "./comment-data";
import type {
  CommentAnswer,
  DeleteAnswer,
  Draft,
  NewCommentAnswer,
  Text,
} from "./comment-writes";

type Action<Answer> = (
  previous: Answer | null,
  form: FormData,
) => Promise<Answer>;
type FieldProps = Parameters<typeof MarkdownField>[0];
export type CommentPageItems = { items: CommentItem[]; next: string | null };

/** What the comments are written on, and how they get there. */
export type CommentPlace = {
  /** Where useSave keeps what is entered. It begins with the account and the place of the object. */
  prefix: string;
  /** Names the object in the forms. */
  target: Record<string, string>;
  /** What the editor needs to know of the object. */
  tools: Pick<
    FieldProps,
    "mentions" | "loadTitles" | "findTargets" | "previews"
  >;
  actions: {
    add: Action<NewCommentAnswer>;
    change: Action<CommentAnswer>;
    remove: Action<DeleteAnswer>;
    older: (after: string) => Promise<CommentPageItems | null>;
  };
};

/** What the two comment fields share. */
const fieldProps = ({ tools }: CommentPlace) => ({
  name: "body",
  compact: true,
  required: true,
  maxLength: COMMENT_MAX_LENGTH,
  mentionStyle: "link" as const,
  ...tools,
});

function formData(fields: Record<string, string>) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
}

function Hidden({ fields }: { fields: Record<string, string> }) {
  return Object.entries(fields).map(([name, value]) => (
    <input key={name} type="hidden" name={name} value={value} />
  ));
}

/** The comments of an object, without the form for a new one. */
export function CommentSection({
  place,
  first,
  canComment,
  focus,
}: {
  place: CommentPlace;
  first: CommentPageItems;
  canComment: boolean;
  /** The comment that a notification led to. */
  focus?: CommentFocus;
}) {
  const list = useOlder(first, place.actions.older);
  return (
    <section className={`${sectionClass} ${commentsLine}`}>
      <CommentsHeading />
      <OlderButton list={list}>Ältere Kommentare laden</OlderButton>
      {list.items.length === 0 ? (
        <p className="text-muted">Noch keine Kommentare.</p>
      ) : (
        <ol className="flex flex-col">
          {list.items.toReversed().map((item) => (
            <Comment
              key={item.id}
              place={place}
              item={item}
              onChange={list.replace}
              focus={focus?.commentId === item.id ? focus : undefined}
            />
          ))}
        </ol>
      )}
      {!canComment && <LostComments prefix={place.prefix} />}
    </section>
  );
}

/** Comments stand by themselves at the end of the object. */
export const commentsLine = "border-line mt-4! border-t pt-3";

export const CommentsHeading = () => (
  <h3 className={sectionHeading}>Kommentare</h3>
);

/** What was written before the right to comment ended. It is back in its place with the right. */
function LostComments({ prefix }: { prefix: string }) {
  const inputs = useUnsent(prefix).filter(({ name }) =>
    name.startsWith("comment"),
  );
  if (inputs.length === 0) return null;
  return (
    <LostInputs
      texts={inputs.map(({ value }) => ({
        label: "Kommentar",
        text: (value as Text).body,
      }))}
      onDiscard={() =>
        inputs.forEach(({ name }) => discardUnsent(prefix + name))
      }
    >
      Du darfst hier nicht mehr kommentieren. Dein Text ist nicht gespeichert.
      Kopiere ihn, wenn du ihn noch brauchst.
    </LostInputs>
  );
}

/**
 * The form for a new comment. It belongs beside the section and not into it, so that it can stay at the
 * bottom of the whole item.
 */
export function NewComment({
  place,
  draft,
}: {
  place: CommentPlace;
  /** Names the text of a form that is sent without JavaScript. */
  draft: string;
}) {
  const isDeleted = useIsDeleted();
  const empty: Draft = { body: "", draft: "" };
  const [answer, action] = useActionState(place.actions.add, null);
  const save = useSave<Draft>({
    key: `${place.prefix}comment-new`,
    value: empty,
    version: 0,
    initial: outcomeOf(answer, empty),
    send: (value) =>
      place.actions.add(null, formData({ ...place.target, ...value })),
  });
  const bar = useRef<HTMLFormElement>(null);
  useHeightVar(bar, "--pinned-bar");
  return (
    <form
      ref={bar}
      data-pinned
      data-control="comment-new"
      action={action}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        // The editor cannot say by itself that something is missing.
        if (!save.value.body) {
          event.currentTarget
            .querySelector<HTMLElement>(
              '[contenteditable="true"], textarea:not([hidden])',
            )
            ?.focus();
        }
        save.save();
      }}
      // The room for the bar of the editor goes with its focus. A button would move away under the finger.
      onMouseDown={(event) => {
        const isButton = (event.target as Element).closest("button");
        if (isButton && event.currentTarget.contains(document.activeElement)) {
          event.preventDefault();
        }
      }}
      // Last and at the bottom: of the window, above the bar of a phone, or of the sheet around it.
      className="bg-bg border-line sticky bottom-[calc(var(--phone-room)+env(safe-area-inset-bottom))] z-10 order-last mt-auto border-t py-3 in-[dialog]:bottom-0 in-[dialog]:-mx-(--inset) in-[dialog]:px-(--inset) in-[dialog]:pb-[max(0.75rem,env(safe-area-inset-bottom))] md:bottom-0 [@media(max-height:26rem)]:static"
    >
      <Hidden fields={{ ...place.target, draft: save.value.draft || draft }} />
      <SaveBar
        save={save}
        submitLabel="Senden"
        field={
          <MarkdownField
            {...fieldProps(place)}
            pinned
            label="Neuer Kommentar"
            placeholder="Kommentar schreiben"
            rows={1}
            readOnly={save.sending}
            disabled={isDeleted}
            value={save.value.body}
            onChange={(body) =>
              save.edit(
                body === ""
                  ? empty
                  : {
                      body,
                      draft:
                        save.value.draft ||
                        `${Date.now()}-${Math.random().toString(36).slice(2)}`,
                    },
              )
            }
          />
        }
      />
    </form>
  );
}

function Comment({
  place,
  item,
  onChange,
  focus,
}: {
  place: CommentPlace;
  item: CommentItem;
  onChange: (item: CommentItem) => void;
  focus?: CommentFocus;
}) {
  const { ref, lit } = useArrival(focus);
  return (
    <li
      ref={ref}
      tabIndex={focus ? -1 : undefined}
      className={`rounded-box -mx-2 flex flex-col gap-1 border p-2 transition-colors duration-700 motion-reduce:transition-none ${lit ? "bg-notice-soft border-accent" : "border-transparent"}`}
    >
      <div className="flex flex-wrap items-center gap-x-2">
        {item.author.type === "import" ? (
          <>
            <Avatar name={item.author.name} />
            <span className="min-w-0 break-words">{item.author.name}</span>
            <span className="text-muted">
              {`importiert durch ${actorLabel(item.author.importedBy)}`}
            </span>
          </>
        ) : (
          <span className="font-semibold">
            <Actor actor={item.author} />
          </span>
        )}
        <time dateTime={item.createdAt} className="text-muted text-xs">
          {item.time}
        </time>
        {item.body !== null && item.edited && (
          <span className="text-muted text-xs">bearbeitet</span>
        )}
      </div>
      {/* Below the name: beside the avatar and the gap after it. */}
      <div className="flex min-w-0 flex-col gap-1 pl-[1.875rem]">
        {item.body === null ? (
          <p className="text-muted text-sm">Kommentar gelöscht.</p>
        ) : item.editable ? (
          <EditableText place={place} item={item} onChange={onChange}>
            {item.deletable && (
              <Delete place={place} item={item} onChange={onChange} />
            )}
          </EditableText>
        ) : (
          <SafeMarkdown
            mentions={item.mentions}
            titles={item.references}
            previews={item.previews}
          >
            {item.body}
          </SafeMarkdown>
        )}
        {item.deletable && !item.editable && (
          <Delete place={place} item={item} onChange={onChange} />
        )}
      </div>
    </li>
  );
}

const LIT_MS = 3_000;

/** Brings the comment of a notification into view and marks the notification as read. */
function useArrival(focus: CommentFocus | undefined) {
  const ref = useRef<HTMLLIElement>(null);
  const [lit, setLit] = useState(false);
  const notificationId = focus?.notificationId;
  const target = focus?.commentId;
  useEffect(() => {
    if (!target) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // After the router has scrolled to the top of the new page.
    const start = setTimeout(() => {
      ref.current!.focus({ preventScroll: true });
      ref.current!.scrollIntoView({
        block: "center",
        behavior: still ? "auto" : "smooth",
      });
      setLit(true);
    });
    const end = setTimeout(() => setLit(false), LIT_MS);
    if (notificationId) {
      void markReadAction(notificationId).then(
        (read) => read && notificationsRead([notificationId]),
      );
    }
    return () => {
      clearTimeout(start);
      clearTimeout(end);
    };
  }, [target, notificationId]);
  return { ref, lit };
}

function EditableText({
  place,
  item,
  onChange,
  children,
}: {
  place: CommentPlace;
  item: CommentItem;
  onChange: (item: CommentItem) => void;
  /** What else can be done with the comment. */
  children: ReactNode;
}) {
  const isDeleted = useIsDeleted();
  const rendered: Text = { body: item.body! };
  const fields = { ...place.target, commentId: item.id };
  const [answer, action] = useActionState(place.actions.change, null);
  const save = useSave<Text>({
    key: `${place.prefix}comment:${item.id}`,
    value: rendered,
    version: item.version,
    initial: outcomeOf(answer, rendered),
    async send(value, base) {
      const result = await place.actions.change(
        null,
        formData({ ...fields, body: value.body, base: base.body }),
      );
      if (result.status === "saved") onChange(result.item);
      return result;
    },
  });
  const { form, editing, close, edit } = useTextEditor(save);
  return (
    <div className="flex flex-col gap-1">
      {!editing && (
        <SafeMarkdown
          mentions={item.mentions}
          titles={item.references}
          previews={item.previews}
        >
          {save.confirmed.body}
        </SafeMarkdown>
      )}
      <div className="-ml-2 flex flex-wrap items-start gap-x-1">
        {edit("Kommentar bearbeiten")}
        {children}
        <span className="min-h-target flex items-center">
          <SaveMark state={save.state} />
        </span>
      </div>
      <form
        ref={form}
        data-control={`comment-${item.id}`}
        action={action}
        onSubmit={(event) => {
          event.preventDefault();
          save.save();
          close();
        }}
        className={`flex-col gap-2 ${editing ? "flex" : "hidden noscript:flex"}`}
      >
        <Hidden fields={{ ...fields, base: save.base.body }} />
        <MarkdownField
          {...fieldProps(place)}
          label="Kommentar"
          rows={4}
          active={editing}
          disabled={isDeleted}
          value={save.value.body}
          onChange={(body) => save.edit({ body })}
        />
        <SaveBar
          save={save}
          editor
          current={save.current?.body}
          own={save.current && save.value.body}
          onDiscard={() => {
            save.discard();
            close();
          }}
        />
      </form>
    </div>
  );
}

function Delete({
  place,
  item,
  onChange,
}: {
  place: CommentPlace;
  item: CommentItem;
  onChange: (item: CommentItem) => void;
}) {
  const [answer, action, pending] = useActionState(place.actions.remove, null);
  const deleted = answer?.status === "deleted" ? answer.item : null;
  // A comment older than the first page does not come back with the refreshed page.
  useEffect(() => {
    if (deleted) onChange(deleted);
  }, [deleted]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <details className="open:basis-full">
      <summary className={`${buttonClass("quiet")} cursor-pointer`}>
        Löschen
      </summary>
      <form
        action={action}
        data-control={`delete-${item.id}`}
        className="flex flex-col items-start gap-2 pt-2"
      >
        <Hidden
          fields={{
            ...place.target,
            commentId: item.id,
            version: String(item.version),
          }}
        />
        <p className="text-sm">Der Text wird endgültig gelöscht.</p>
        <Button type="submit" look="danger" disabled={pending}>
          Endgültig löschen
        </Button>
        {answer?.status === "refused" && (
          <Notice tone="error">{answer.message}</Notice>
        )}
      </form>
    </details>
  );
}
