"use client";

import { useActionState, useEffect, type FormEvent } from "react";
import { Actor, actorLabel } from "@/app/_ui/actor";
import { buttonClass, Button } from "@/app/_ui/button";
import { controlClass } from "@/app/_ui/choice";
import { Notice } from "@/app/_ui/form";
import { SaveBar, SaveMark } from "@/app/_ui/save-state";
import { outcomeOf, useSave } from "@/app/_ui/use-save";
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
import type { CommentItem } from "./comment-data";
import { OlderButton } from "./older-button";
import { useTextEditor } from "./text-editor";
import { useOlder } from "./use-older";

type Place = { accountId: string; target: CommentTarget };

const commentKey = ({ accountId, target }: Place, name: string) =>
  `${accountId}:task:${target.taskId}:${name}`;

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
}: Place & {
  first: { items: CommentItem[]; next: string | null };
  canComment: boolean;
  /** Names the text of a form that is sent without JavaScript. */
  draft: string;
}) {
  const list = useOlder(first, (after) => olderCommentsAction(target, after));
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-lg font-semibold">Kommentare</h3>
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
            />
          ))}
        </ol>
      )}
      {canComment && (
        <NewComment accountId={accountId} target={target} draft={draft} />
      )}
    </section>
  );
}

function NewComment({ draft, ...place }: Place & { draft: string }) {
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
        save.save();
      }}
      className="flex flex-col gap-2"
    >
      <Hidden fields={{ ...place.target, draft: save.value.draft || draft }} />
      <label className="flex flex-col gap-1 text-sm">
        <span>Neuer Kommentar (Markdown)</span>
        <textarea
          name="body"
          rows={3}
          required
          maxLength={COMMENT_MAX_LENGTH}
          readOnly={save.sending}
          className={controlClass}
          value={save.value.body}
          onChange={({ target: { value: body } }) =>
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
      </label>
      <SaveBar save={save} submitLabel="Kommentieren" />
    </form>
  );
}

function Comment({
  place,
  item,
  onChange,
}: {
  place: Place;
  item: CommentItem;
  onChange: (item: CommentItem) => void;
}) {
  return (
    <li className="border-line rounded-box flex flex-col gap-2 border p-3">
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
        <SafeMarkdown>{item.body}</SafeMarkdown>
      )}
      {item.deletable && (
        <Delete place={place} item={item} onChange={onChange} />
      )}
    </li>
  );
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
      {!editing && <SafeMarkdown>{save.confirmed.body}</SafeMarkdown>}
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
        <label className="flex flex-col gap-1 text-sm">
          <span>Kommentar (Markdown)</span>
          <textarea
            name="body"
            rows={4}
            required
            maxLength={COMMENT_MAX_LENGTH}
            className={controlClass}
            value={save.value.body}
            onChange={({ target }) => save.edit({ body: target.value })}
          />
        </label>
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
