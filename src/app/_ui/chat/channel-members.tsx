import { useCallback, useEffect, useState } from "react";
import { Button } from "../button";
import { ConfirmSheet } from "../confirm-sheet";
import { controlClass } from "../control-class";
import { Notice } from "../form";
import { Menu } from "../menu";
import { findOptions } from "../option";
import { Sheet } from "../sheet";
import type { ChatCandidate, ChatChannel, ChatMember } from "./api";
import { channelProblem, memberCountText } from "./chat-text";
import type { WorkspaceChat } from "./workspace-chat";

/** More are found with the search. */
const LISTED = 50;
const SEARCH_MS = 300;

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
        <Invite
          chat={chat}
          channelId={channel.id}
          onInvite={({ id }) =>
            act(
              chat.api.invite(channel.id, id),
              "Die Person ist schon im Channel, oder er ist archiviert.",
            )
          }
        />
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

/** Finds somebody of the workspace who is not in the channel by typing. */
function Invite({
  chat,
  channelId,
  onInvite,
}: {
  chat: WorkspaceChat;
  channelId: string;
  onInvite: (person: ChatCandidate) => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{
    of: string;
    people: ChatCandidate[];
    problem?: string;
  } | null>(null);
  const wanted = query.trim();
  useEffect(() => {
    if (!wanted) return;
    let isLeft = false;
    const timer = setTimeout(() => {
      chat.api.candidates(channelId, wanted).then(
        (people) => !isLeft && setFound({ of: wanted, people }),
        (error: unknown) =>
          !isLeft &&
          setFound({
            of: wanted,
            people: [],
            problem: channelProblem(error),
          }),
      );
    }, SEARCH_MS);
    return () => {
      isLeft = true;
      clearTimeout(timer);
    };
  }, [chat, channelId, wanted]);
  const result = wanted && found?.of === wanted ? found : null;
  return (
    <div className="flex flex-col gap-1">
      <input
        type="search"
        aria-label="Person einladen"
        placeholder="Person einladen: Namen tippen"
        autoComplete="off"
        value={query}
        className={controlClass}
        onChange={(event) => setQuery(event.target.value)}
      />
      {result && (
        <ul aria-label="Gefundene Personen">
          {result.people.map((person) => (
            <li key={person.id}>
              <Button
                look="quiet"
                icon="plus"
                className="w-full justify-start!"
                onClick={() => {
                  setQuery("");
                  void onInvite(person);
                }}
              >
                {`${person.name}${person.external ? ", Gast" : ""} einladen`}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <p role="status" className="text-muted text-sm empty:hidden">
        {result?.problem ??
          (result?.people.length === 0 ? "Niemand gefunden." : "")}
      </p>
    </div>
  );
}
