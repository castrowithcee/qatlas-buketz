"use client";

import {
  useActionState,
  useContext,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { markReadAction } from "@/app/(app)/hinweise/actions";
import { Actor, actorLabel } from "@/app/_ui/actor";
import { buttonClass, Button } from "@/app/_ui/button";
import { loadTaskTitlesAction } from "@/app/_ui/editor/actions";
import { MarkdownField } from "@/app/_ui/editor/markdown-field";
import type { LoadTitles } from "@/app/_ui/editor/titles";
import { Notice } from "@/app/_ui/form";
import { SaveBar, SaveMark } from "@/app/_ui/save-state";
import { notificationsRead } from "@/app/_ui/unread";
import { outcomeOf, taskKey, useSave, useUnsent } from "@/app/_ui/use-save";
import { COMMENT_MAX_LENGTH } from "@/lib/tasks/rules";
import {
  addCommentAction,
  changeCommentAction,
  deleteCommentAction,
  mentionableAction,
  olderCommentsAction,
  type CommentTarget,
  type Draft,
  type Text,
} from "../comment-actions";
import { SafeMarkdown } from "../markdown";
import type { CommentFocus, CommentItem } from "./comment-data";
import { LostInput } from "./lost-input";
import { OlderButton } from "@/app/_ui/older-button";
import { TaskDeleted } from "./task-stand";
import { useTextEditor } from "./text-editor";
import { useOlder } from "@/app/_ui/use-older";

type Place = { accountId: string; target: CommentTarget };

/** What the two comment fields share. */
const fieldProps = (target: CommentTarget) => ({
  name: "body",
  compact: true,
  required: true,
  maxLength: COMMENT_MAX_LENGTH,
  mentions: (name: string) => mentionableAction(target, name),
  loadTitles: (targets: Parameters<LoadTitles>[0]) =>
    loadTaskTitlesAction(target.taskId, targets),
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
    <section className="flex flex-col gap-3">
      <h3 className="text-base font-semibold">Kommentare</h3>
      <OlderButton list={list}>Ältere Kommentare laden</OlderButton>
      {list.items.length === 0 ? (
        <p className="text-muted text-sm">Noch keine Kommentare.</p>
      ) : (
        <ol className="flex flex-col gap-3">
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
      {canComment ? (
        <NewComment accountId={accountId} target={target} draft={draft} />
      ) : (
        <LostComments accountId={accountId} target={target} />
      )}
    </section>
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
  const isDeleted = useContext(TaskDeleted);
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
  return (
    <form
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
      className="flex flex-col gap-2"
    >
      <Hidden fields={{ ...place.target, draft: save.value.draft || draft }} />
      <MarkdownField
        {...fieldProps(place.target)}
        label="Neuer Kommentar"
        rows={3}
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
      <SaveBar save={save} submitLabel="Kommentieren" />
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
      className={`border-line rounded-box flex flex-col gap-2 border p-3 transition-colors duration-700 motion-reduce:transition-none ${lit ? "bg-notice-soft border-accent" : ""}`}
    >
      <div className="flex flex-wrap items-center gap-x-2 text-sm">
        {item.author.type === "import" ? (
          <>
            <span className="min-w-0 break-words">{item.author.name}</span>
            <span className="text-muted">
              {`importiert durch ${actorLabel(item.author.importedBy)}`}
            </span>
          </>
        ) : (
          <Actor actor={item.author} />
        )}
        <time dateTime={item.createdAt} className="text-muted">
          {item.time}
        </time>
        {item.body !== null && item.edited && (
          <span className="text-muted">bearbeitet</span>
        )}
      </div>
      {item.body === null ? (
        <p className="text-muted text-sm">Kommentar gelöscht.</p>
      ) : item.editable ? (
        <EditableText place={place} item={item} onChange={onChange} />
      ) : (
        <SafeMarkdown mentions={item.mentions}>{item.body}</SafeMarkdown>
      )}
      {item.deletable && (
        <Delete place={place} item={item} onChange={onChange} />
      )}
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
}: {
  place: Place;
  item: CommentItem;
  onChange: (item: CommentItem) => void;
}) {
  const isDeleted = useContext(TaskDeleted);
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
    <div className="flex flex-col gap-2">
      {!editing && (
        <SafeMarkdown mentions={item.mentions}>
          {save.confirmed.body}
        </SafeMarkdown>
      )}
      <div className="flex flex-wrap items-center gap-x-2">
        <SaveMark state={save.state} />
        {edit("Kommentar bearbeiten", "Bearbeiten")}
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
    <details>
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
