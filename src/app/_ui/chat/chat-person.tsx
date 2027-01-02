"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useState } from "react";
import { chatChannelPath, chatPath } from "@/lib/auth/routes";
import { Button, buttonClass } from "../button";
import { isMomentary } from "./api";
import { ChatHead } from "./channel-view";
import { CHAT_CONTENT } from "./chat-grid";
import { asChatError, problemText } from "./chat-text";
import { chatOf } from "./workspace-chat";

/**
 * Opens the direct conversation with somebody and leads on to it, to write there. An address of its own, so that every
 * list of people can have links to it without a new conversation for each of them.
 */
export function ChatPerson({
  workspaceId,
  accountId,
  personId,
}: {
  workspaceId: string;
  accountId: string;
  personId: string;
}) {
  const chat = chatOf(workspaceId, accountId);
  const router = useRouter();
  const [attempt, setAttempt] = useState(0);
  const [problem, setProblem] = useState<{
    text: string;
    mayTryAgain: boolean;
  } | null>(null);
  const goOn = useEffectEvent((channelId: string) =>
    router.replace(chatChannelPath(workspaceId, channelId)),
  );
  useEffect(() => {
    let isLeft = false;
    chat.converse(personId).then(
      (channelId) => {
        if (!isLeft) goOn(channelId);
      },
      (error: unknown) => {
        if (isLeft) return;
        const mayTryAgain = isMomentary(error);
        setProblem({
          mayTryAgain,
          text: mayTryAgain
            ? `Die Unterhaltung lässt sich gerade nicht öffnen. ${problemText(asChatError(error))}`
            : "Du kannst dieser Person gerade nicht schreiben.",
        });
      },
    );
    return () => {
      isLeft = true;
    };
  }, [chat, personId, attempt]);
  return (
    <>
      <ChatHead
        title="Direktnachricht"
        back={{ href: chatPath(workspaceId), label: "Zurück zum Chat" }}
      />
      <div className={`${CHAT_CONTENT} flex flex-col gap-4 p-4 md:p-6`}>
        <p role="status" className={problem ? "" : "text-muted text-sm"}>
          {problem?.text ?? "Wird geöffnet"}
        </p>
        {problem?.mayTryAgain && (
          <Button
            className="self-start"
            onClick={() => {
              setProblem(null);
              setAttempt(attempt + 1);
            }}
          >
            Erneut versuchen
          </Button>
        )}
        {problem && !problem.mayTryAgain && (
          <Link
            href={chatPath(workspaceId)}
            className={`${buttonClass()} self-start`}
          >
            Zum Chat
          </Link>
        )}
      </div>
    </>
  );
}
