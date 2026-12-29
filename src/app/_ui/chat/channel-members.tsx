import { useCallback, useEffect, useState } from "react";
import { ConfirmSheet } from "../confirm-sheet";
import { controlClass } from "../control-class";
import { Notice } from "../form";
import { Menu } from "../menu";
import { findOptions } from "../option";
import { PeopleButton } from "../people-button";
import { Sheet } from "../sheet";
import type { ChatChannel, ChatMember } from "./api";
import { channelProblem, memberCountText } from "./chat-text";
import type { WorkspaceChat } from "./workspace-chat";

/** More are found with the search. */
const LISTED = 50;

const LAST_MANAGER =
  "Ein privater Channel braucht eine Verwaltung. Mach zuerst jemand anderen zum Verwalter.";

export function ChannelMembers({
  chat,
  channel,
  accountId,
  mayInvite,
  onClose,
}: {
  chat: WorkspaceChat;
  channel: ChatChannel;
  accountId: string;
  mayInvite: boolean;
  onClose: () => void;
}) {
  const [members, setMembers] = useState<ChatMember[] | null>(null);
  const [query, setQuery] = useState("");
  const [removing, setRemoving] = useState<ChatMember | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(
    () =>
      chat.api.members(channel.id).then(setMembers, (error: unknown) => {
        setProblem(channelProblem(error));
      }),
    [chat, channel.id],
  );
  useEffect(() => {
    void load();
    return chat.watchChanges((id) => {
      if (id === null || id === channel.id) void load();
    });
  }, [chat, channel.id, load]);

  async function act(action: Promise<unknown>, taken?: string) {
    setProblem(null);
    try {
      await action;
    } catch (error) {
      setProblem(channelProblem(error, taken));
    }
    chat.refresh(channel.id);
    await load();
  }

  const found = members
    ? findOptions(members, query)
    : ([] as readonly ChatMember[]);
  const shown = found.slice(0, LISTED);
  return (
    <Sheet title="Mitglieder" onClose={onClose}>
      {problem && <Notice tone="error">{problem}</Notice>}
      {mayInvite && (
        <PeopleButton
          people={{
            scope: {
              kind: "chat_channel",
              workspaceId: chat.workspaceId,
              channelId: channel.id,
            },
          }}
          icon="userPlus"
          onPick={(id) =>
            void act(
              chat.api.invite(channel.id, id),
              "Die Person ist schon im Channel, oder er ist archiviert.",
            )
          }
        >
          Person einladen
        </PeopleButton>
      )}
      <input
        type="search"
        aria-label="Mitglieder suchen"
        placeholder="Mitglieder suchen"
        autoComplete="off"
        value={query}
        className={controlClass}
        onChange={(event) => setQuery(event.target.value)}
      />
      <p role="status" className="text-muted text-sm">
        {members === null
          ? "Wird geladen"
          : query.trim()
            ? `${found.length} gefunden`
            : memberCountText(members.length)}
      </p>
      <ul aria-label="Mitglieder">
        {shown.map((person) => (
          <li
            key={person.id}
            className="min-h-target flex items-center gap-2 text-sm"
          >
            <span className="min-w-0 flex-1 break-words">
              {person.name}
              {person.id === accountId && " (du)"}
              {person.external && <span className="text-muted">, Gast</span>}
              {person.manages && (
                <span className="text-muted">, Verwalter</span>
              )}
            </span>
            {channel.canManage && (
              <Menu
                label={`Aktionen für ${person.name}`}
                look="quiet"
                items={[
                  {
                    id: "manages",
                    label: person.manages
                      ? "Verwaltung beenden"
                      : "Zum Verwalter machen",
                  },
                  ...(channel.general || person.id === accountId
                    ? []
                    : [{ id: "remove", label: "Entfernen", danger: true }]),
                ]}
                onSelect={(id) =>
                  id === "remove"
                    ? setRemoving(person)
                    : void act(
                        chat.api.setManages(
                          channel.id,
                          person.id,
                          !person.manages,
                        ),
                        LAST_MANAGER,
                      )
                }
              />
            )}
          </li>
        ))}
      </ul>
      {found.length > shown.length && (
        <p className="text-muted text-sm">
          {`${found.length - shown.length} weitere. Gib mehr vom Namen ein.`}
        </p>
      )}
      {removing && (
        <ConfirmSheet
          title={`${removing.name} entfernen?`}
          confirm="Entfernen"
          onClose={() => setRemoving(null)}
          onConfirm={() => {
            setRemoving(null);
            void act(chat.api.removeMember(channel.id, removing.id));
          }}
        >
          {channel.kind === "private" || removing.external
            ? "Ohne Einladung kommt die Person nicht zurück."
            : "Die Person kann dem Channel wieder beitreten."}
        </ConfirmSheet>
      )}
    </Sheet>
  );
}
