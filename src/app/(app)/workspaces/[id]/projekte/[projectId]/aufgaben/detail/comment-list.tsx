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
import { Actor, actorLabel } from "@/app/_ui/actor";
import { buttonClass, Button } from "@/app/_ui/button";
import { loadTaskTitlesAction } from "@/app/_ui/editor/actions";
import { previewsFrom } from "@/app/_ui/editor/links/source";
import { MarkdownField } from "@/app/_ui/editor/markdown-field";
import { mentionsFrom } from "@/app/_ui/editor/mention-search";
import { findFrom } from "@/app/_ui/editor/reference-search";
import type { LoadTitles } from "@/app/_ui/editor/titles";
import { Notice } from "@/app/_ui/form";
import { SaveBar, SaveMark } from "@/app/_ui/save-state";
import { sectionClass, sectionHeading } from "@/app/_ui/section";
import { notificationsRead } from "@/app/_ui/unread";
import { useHeightVar } from "@/app/_ui/use-height-var";
import { outcomeOf, taskKey, useSave, useUnsent } from "@/app/_ui/use-save";
import { COMMENT_MAX_LENGTH } from "@/lib/tasks/rules";
import {
  addCommentAction,
  changeCommentAction,
  deleteCommentAction,
  olderCommentsAction,
  type CommentTarget,
  type Draft,
  type Text,
} from "../comment-actions";
import { SafeMarkdown } from "../markdown";
import type { CommentFocus, CommentItem } from "./comment-data";
import { LostInput } from "./lost-input";
import { OlderButton } from "@/app/_ui/older-button";
import { useIsDeleted } from "./task-stand";
import { useTextEditor } from "./text-editor";
import { useOlder } from "@/app/_ui/use-older";

type Place = { accountId: string; target: CommentTarget };

/** What the two comment fields share. */
const fieldProps = (target: CommentTarget) => ({
  name: "body",
  compact: true,
  required: true,
  maxLength: COMMENT_MAX_LENGTH,
  mentions: mentionsFrom("task", target.taskId),
  mentionStyle: "link" as const,
  loadTitles: (targets: Parameters<LoadTitles>[0]) =>
    loadTaskTitlesAction(target.taskId, targets),
  findTargets: findFrom("task", target.taskId),
  previews: previewsFrom("task", target.taskId),
});

const commentKey = ({ accountId, target }: Place, name: string) =>
  taskKey(accountId, target.projectId, target.taskId) + name;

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

export function CommentList({
  accountId,
  target,
  first,
  canComment,
  draft,
  focus,
}: Place & {
  first: { items: CommentItem[]; next: string | null };
  canComment: boolean;
  /** Names the text of a form that is sent without JavaScript. */
  draft: string;
  /** The comment that a notification led to. */
  focus?: CommentFocus;
}) {
  const list = useOlder(first, (after) => olderCommentsAction(target, after));
  return (
    <>
      <section className={sectionClass}>
        <h3 className={sectionHeading}>Kommentare</h3>
        <OlderButton list={list}>Ältere Kommentare laden</OlderButton>
        {list.items.length === 0 ? (
          <p className="text-muted">Noch keine Kommentare.</p>
        ) : (
          <ol className="flex flex-col">
            {list.items.toReversed().map((item) => (
              <Comment
                key={item.id}
                place={{ accountId, target }}
                item={item}
                onChange={list.replace}
                focus={focus?.commentId === item.id ? focus : undefined}
              />
            ))}
          </ol>
        )}
        {!canComment && <LostComments accountId={accountId} target={target} />}
      </section>
      {/* Beside the section, so that it can stay at the bottom of the whole task. */}
      {canComment && (
        <NewComment accountId={accountId} target={target} draft={draft} />
      )}
    </>
  );
}

/** What was written before the right to comment ended. It is back in its place with the right. */
function LostComments(place: Place) {
  const prefix = commentKey(place, "");
  const inputs = useUnsent(prefix).filter(({ name }) =>
    name.startsWith("comment"),
  );
  if (inputs.length === 0) return null;
  return (
    <LostInput controls={[]} inputs={inputs} prefix={prefix}>
      Du darfst hier nicht mehr kommentieren. Dein Text ist nicht gespeichert.
      Kopiere ihn, wenn du ihn noch brauchst.
    </LostInput>
  );
}

function NewComment({ draft, ...place }: Place & { draft: string }) {
  const isDeleted = useIsDeleted();
  const empty: Draft = { body: "", draft: "" };
  const [answer, action] = useActionState(addCommentAction, null);
  const save = useSave<Draft>({
    key: commentKey(place, "comment-new"),
    value: empty,
    version: 0,
    initial: outcomeOf(answer, empty),
    send: (value) =>
      addCommentAction(null, formData({ ...place.target, ...value })),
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
      className="bg-bg border-line sticky bottom-[calc(var(--phone-bar,3.5rem)+1px+env(safe-area-inset-bottom))] z-10 order-last mt-auto border-t py-3 in-[dialog]:bottom-0 in-[dialog]:-mx-(--inset) in-[dialog]:px-(--inset) in-[dialog]:pb-[max(0.75rem,env(safe-area-inset-bottom))] md:bottom-0 [@media(max-height:26rem)]:static"
    >
      <Hidden fields={{ ...place.target, draft: save.value.draft || draft }} />
      <SaveBar
        save={save}
        submitLabel="Senden"
        field={
          <MarkdownField
            {...fieldProps(place.target)}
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
  place: Place;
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
  place: Place;
  item: CommentItem;
  onChange: (item: CommentItem) => void;
  /** What else can be done with the comment. */
  children: ReactNode;
}) {
  const isDeleted = useIsDeleted();
  const rendered: Text = { body: item.body! };
  const fields = { ...place.target, commentId: item.id };
  const [answer, action] = useActionState(changeCommentAction, null);
  const save = useSave<Text>({
    key: commentKey(place, `comment:${item.id}`),
    value: rendered,
    version: item.version,
    initial: outcomeOf(answer, rendered),
    async send(value, base) {
      const result = await changeCommentAction(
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
          {...fieldProps(place.target)}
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
  place: Place;
  item: CommentItem;
  onChange: (item: CommentItem) => void;
}) {
  const [answer, action, pending] = useActionState(deleteCommentAction, null);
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
