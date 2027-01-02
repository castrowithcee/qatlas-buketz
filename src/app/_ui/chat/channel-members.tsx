import { useCallback, useEffect, useRef, useState } from "react";
import { PEOPLE_TEXT_MAX_LENGTH } from "@/lib/people/rules";
import { Avatar } from "../actor";
import { Button } from "../button";
import { ConfirmSheet } from "../confirm-sheet";
import { controlClass } from "../control-class";
import { Notice } from "../form";
import { Menu } from "../menu";
import { PeopleButton } from "../people-button";
import { Sheet } from "../sheet";
import { AgentPicker } from "./agent-picker";
import { AgentMark, AgentState } from "./agent-state";
import { MEMBERS_PER_PAGE, type ChatChannel, type ChatMember } from "./api";
import { channelProblem, memberCountText } from "./chat-text";
import type { WorkspaceChat } from "./workspace-chat";

const TYPING_MS = 250;

/** What came back for a text. */
type Found = { text: string; members: ChatMember[]; next: string | null };

const LAST_MANAGER =
  "Ein privater Channel braucht eine Verwaltung. Mach zuerst jemand anderen zum Verwalter.";

export function ChannelMembers({
  chat,
  channel,
  accountId,
  mayInvite,
  mayInviteAgent,
  onClose,
}: {
  chat: WorkspaceChat;
  channel: ChatChannel;
  accountId: string;
  mayInvite: boolean;
  /** Also in the general channel, where agents come in no other way. */
  mayInviteAgent: boolean;
  onClose: () => void;
}) {
  const [found, setFound] = useState<Found | null>(null);
  const [query, setQuery] = useState("");
  const [removing, setRemoving] = useState<ChatMember | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const text = query.trim();
  /** Whether the workspace has agents at all. */
  const [hasAgents, setHasAgents] = useState(false);
  useEffect(() => {
    if (!mayInviteAgent) return;
    let isLeft = false;
    chat.api.writableAgents("").then(
      (all) => {
        if (!isLeft) {
          setHasAgents(all.some(({ workspaceAgent }) => workspaceAgent));
        }
      },
      () => {},
    );
    return () => {
      isLeft = true;
    };
  }, [chat, mayInviteAgent]);

  /** How many stand there. A list that is read again has as many. */
  const shown = useRef(0);
  const latest = useRef(0);
  const load = useCallback(
    async (wanted: number) => {
      // The answer to an earlier request is dropped.
      const request = ++latest.current;
      const members: ChatMember[] = [];
      let next: string | null = null;
      try {
        do {
          const page: { data: ChatMember[]; nextCursor: string | null } =
            await chat.api.members(channel.id, { text, cursor: next });
          if (request !== latest.current) return;
          members.push(...page.data);
          next = page.nextCursor;
        } while (next && members.length < wanted);
      } catch (error) {
        if (request === latest.current) setProblem(channelProblem(error));
        return;
      }
      shown.current = members.length;
      setFound({ text, members, next });
    },
    [chat, channel.id, text],
  );
  useEffect(() => {
    shown.current = 0;
    const timer = setTimeout(() => void load(0), text ? TYPING_MS : 0);
    return () => clearTimeout(timer);
  }, [load, text]);
  useEffect(
    () =>
      chat.watchChanges((id) => {
        if (id === null || id === channel.id) void load(shown.current);
      }),
    [chat, channel.id, load],
  );

  async function act(action: Promise<unknown>, taken?: string) {
    setProblem(null);
    try {
      await action;
    } catch (error) {
      setProblem(channelProblem(error, taken));
    }
    chat.refresh(channel.id);
    await load(shown.current);
  }

  const { members = [], next = null } = found ?? {};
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
      {hasAgents && (
        <AgentPicker
          label="Agent einladen"
          icon="agent"
          // By its account, which is what gets invited.
          find={async (text) =>
            text
              ? (await chat.api.candidates(channel.id, text)).filter(
                  ({ agent }) => agent,
                )
              : []
          }
          onPick={({ id }) =>
            void act(
              chat.api.invite(channel.id, id),
              "Der Agent ist schon im Channel, oder er ist archiviert.",
            )
          }
        />
      )}
      <input
        type="search"
        aria-label="Mitglieder suchen"
        placeholder="Mitglieder suchen"
        autoComplete="off"
        maxLength={PEOPLE_TEXT_MAX_LENGTH}
        value={query}
        className={controlClass}
        onChange={(event) => setQuery(event.target.value)}
      />
      <p role="status" className="text-muted text-sm">
        {found === null
          ? "Wird geladen"
          : found.text
            ? `${next ? "Mehr als " : ""}${members.length} gefunden`
            : memberCountText(channel.memberCount)}
      </p>
      <ul aria-label="Mitglieder">
        {members.map((person) => (
          <li
            key={person.id}
            className="min-h-target flex items-center gap-2 text-sm"
          >
            <Avatar
              name={person.name}
              id={person.id}
              agent={Boolean(person.agent)}
            />
            <span className="min-w-0 flex-1 break-words">
              {person.name}
              {person.agent && (
                <>
                  {" "}
                  <AgentMark />{" "}
                  <AgentState running={chat.running} id={person.agent.id} />
                </>
              )}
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
                  ...(person.agent
                    ? []
                    : [
                        {
                          id: "manages",
                          label: person.manages
                            ? "Verwaltung beenden"
                            : "Zum Verwalter machen",
                        },
                      ]),
                  // Only agents leave the general channel.
                  ...((channel.general && !person.agent) ||
                  person.id === accountId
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
      {next && (
        <Button
          look="quiet"
          className="self-start"
          onClick={() => void load(members.length + MEMBERS_PER_PAGE)}
        >
          Weitere Mitglieder laden
        </Button>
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
          {removing.agent
            ? "Ohne Einladung kommt der Agent nicht zurück."
            : channel.kind === "private" || removing.external
              ? "Ohne Einladung kommt die Person nicht zurück."
              : "Die Person kann dem Channel wieder beitreten."}
        </ConfirmSheet>
      )}
    </Sheet>
  );
}
