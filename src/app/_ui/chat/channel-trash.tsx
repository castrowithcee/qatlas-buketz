import { useEffect, useState } from "react";
import { entryTime } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/entry-time";
import { actorLabel } from "../actor";
import { Button } from "../button";
import { Notice } from "../form";
import { Icon } from "../icons";
import type { TrashedChatChannel } from "./api";
import { asChatError, channelProblem } from "./chat-text";
import type { WorkspaceChat } from "./workspace-chat";

/** The deleted channels that the account may bring back. */
export function ChannelTrash({ chat }: { chat: WorkspaceChat }) {
  const [items, setItems] = useState<TrashedChatChannel[]>([]);
  const [next, setNext] = useState<string | null>(null);
  /** The page on its way. */
  const [wanted, setWanted] = useState<{ cursor: string | null } | null>({
    cursor: null,
  });
  const [problem, setProblem] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [restored, setRestored] = useState("");

  useEffect(() => {
    if (!wanted || problem) return;
    let isLeft = false;
    chat.api.trashed(wanted.cursor).then(
      (page) => {
        if (isLeft) return;
        setItems((before) =>
          wanted.cursor ? [...before, ...page.data] : page.data,
        );
        setNext(page.nextCursor);
        setWanted(null);
      },
      (error: unknown) => {
        if (!isLeft) setProblem(channelProblem(error));
      },
    );
    return () => {
      isLeft = true;
    };
  }, [chat, wanted, problem]);

  async function restore(item: TrashedChatChannel) {
    setRefusal(null);
    setRestored("");
    setRestoring(item.id);
    try {
      const channel = await chat.api.restore(item.id, item.version);
      // An open one that the account is not in stays out of its list.
      if (channel.joined) chat.show(channel);
      setItems((before) => before.filter(({ id }) => id !== item.id));
      setRestored(`„${item.name}“ ist zurück.`);
    } catch (error) {
      setRefusal(
        asChatError(error).code === "version_conflict"
          ? "Der Channel wurde inzwischen geändert. Versuch es noch einmal."
          : channelProblem(error),
      );
      // What is shown may be out of date.
      setWanted({ cursor: null });
    }
    setRestoring(null);
  }

  return (
    <>
      {problem && (
        <div className="flex max-w-xl flex-col items-start gap-2">
          <Notice tone="error">{problem}</Notice>
          <Button onClick={() => setProblem(null)}>Erneut versuchen</Button>
        </div>
      )}
      {refusal && <Notice tone="error">{refusal}</Notice>}
      <p role="status" className="text-muted text-sm">
        {wanted && !problem
          ? "Wird geladen"
          : restored || (items.length === 0 ? "Nichts gelöscht." : "")}
      </p>
      <ul className="max-w-2xl">
        {items.map((item) => (
          <li
            key={item.id}
            className="border-line flex items-center gap-3 border-b py-2"
          >
            <div className="flex min-w-0 flex-1 flex-col px-2">
              <span className="flex items-center gap-2 text-sm font-semibold break-words">
                <Icon name={item.kind === "private" ? "lock" : "hash"} />
                {item.name}
                {item.kind === "private" && (
                  <span className="sr-only">, privat</span>
                )}
              </span>
              <span className="text-muted text-sm break-words">
                {`Gelöscht am ${entryTime(item.deletedAt)} von ${actorLabel(item.deletedBy)}`}
              </span>
              <span className="text-muted text-sm">
                {item.restorableUntil
                  ? `Zurückholbar bis ${entryTime(item.restorableUntil)}`
                  : "Zurückholbar ohne Frist"}
              </span>
            </div>
            <Button
              aria-label={`${item.name} zurückholen`}
              disabled={restoring !== null}
              onClick={() => void restore(item)}
            >
              Zurückholen
            </Button>
          </li>
        ))}
      </ul>
      {next && !wanted && (
        <Button
          className="self-start"
          onClick={() => setWanted({ cursor: next })}
        >
          Mehr anzeigen
        </Button>
      )}
    </>
  );
}
