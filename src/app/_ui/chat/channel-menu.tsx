import { useState } from "react";
import {
  CHAT_NOTIFY_LEVELS,
  isConversationKind,
  type ChatNotifyLevel,
} from "@/lib/chat/rules";
import { ConfirmSheet } from "../confirm-sheet";
import { Menu, type MenuItem } from "../menu";
import type { ChatChannel } from "./api";
import { ChannelMembers } from "./channel-members";
import { ChannelSettings } from "./channel-settings";
import { asChatError, channelProblem } from "./chat-text";
import type { WorkspaceChat } from "./workspace-chat";

const LEVEL_LABELS: Record<ChatNotifyLevel, string> = {
  all: "Alles",
  mentions: "Nur Erwähnungen",
  muted: "Stumm",
};
const LEVEL = "notify:";

/** The choice of what is told, for whoever is in the channel. */
function levelItems({ notify, kind }: ChatChannel): MenuItem[] {
  if (!notify) return [];
  const isDirect = isConversationKind(kind);
  const group = "Benachrichtigungen";
  return [
    ...CHAT_NOTIFY_LEVELS.filter(
      (level) => !isDirect || level !== "mentions",
    ).map((level) => ({
      id: `${LEVEL}${level}`,
      label: LEVEL_LABELS[level],
      checked: level === notify,
      group,
    })),
    {
      id: `${LEVEL}note`,
      info: true,
      group,
      label: isDirect
        ? "Alles meldet jede Nachricht auf dem Handy. Stumm meldet nichts."
        : "Alles meldet jede Nachricht auf dem Handy. Stumm meldet nichts, auch keine Erwähnungen.",
    },
  ];
}

type Open = "settings" | "members" | "delete" | "leave" | null;

/** What can be done with a channel, as far as the account may. The server checks it again. */
export function ChannelMenu({
  chat,
  channel,
  accountId,
  isMember,
  onGone,
  onProblem,
}: {
  chat: WorkspaceChat;
  channel: ChatChannel;
  accountId: string;
  /** Of the workspace, so no guest. */
  isMember: boolean;
  /** Deleted, or left so that it cannot be read any more. */
  onGone: () => void;
  onProblem: (text: string | null) => void;
}) {
  const [open, setOpen] = useState<Open>(null);
  const { id, kind, general, archived, joined, canManage, hidden } = channel;
  // Its members, archive and end follow from the place, and a direct conversation has none.
  const isFixed = kind === "place" || isConversationKind(kind);
  const items: MenuItem[] = [
    ...(canManage
      ? [{ id: "settings", label: "Einstellungen", icon: "settings" as const }]
      : []),
    ...(isFixed
      ? [
          {
            id: "hide",
            label: hidden ? "Einblenden" : "Ausblenden",
            icon: hidden ? ("eye" as const) : ("eyeOff" as const),
          },
        ]
      : [{ id: "members", label: "Mitglieder", icon: "users" as const }]),
    ...(canManage && !general && !isFixed
      ? [
          {
            id: "archive",
            label: archived ? "Zurückholen" : "Archivieren",
            icon: "archive" as const,
          },
        ]
      : []),
    ...(joined && !general && !isFixed
      ? [{ id: "leave", label: "Verlassen", icon: "signOut" as const }]
      : []),
    ...(canManage && !general && !isFixed
      ? [
          {
            id: "delete",
            label: "Löschen",
            icon: "trash" as const,
            danger: true,
          },
        ]
      : []),
  ];
  const mayInvite =
    isMember &&
    !general &&
    !archived &&
    (kind === "private" ? canManage : joined);

  // Agents of the workspace are invited into the general channel as well.
  const mayInviteAgent =
    isMember && !archived && (kind === "private" ? canManage : joined);

  async function change(action: () => Promise<unknown>, taken?: string) {
    onProblem(null);
    try {
      await action();
    } catch (error) {
      onProblem(
        asChatError(error).code === "version_conflict"
          ? "Der Channel wurde inzwischen geändert. Versuch es noch einmal."
          : channelProblem(error, taken),
      );
      chat.refresh(id);
      return false;
    }
    chat.refresh(id);
    return true;
  }

  async function select(picked: string) {
    if (picked.startsWith(LEVEL)) {
      const level = picked.slice(LEVEL.length) as ChatNotifyLevel;
      if (level === channel.notify) return;
      onProblem(null);
      try {
        await chat.setNotify(channel, level);
      } catch (error) {
        onProblem(channelProblem(error));
      }
      return;
    }
    if (picked === "hide") {
      await change(async () => {
        await chat.api.hide(id, !hidden);
        chat.show({ ...channel, hidden: !hidden });
      });
      return;
    }
    if (picked !== "archive") return setOpen(picked as Open);
    await change(async () =>
      chat.show(
        await chat.api.update(id, {
          version: channel.version,
          archived: !archived,
        }),
      ),
    );
  }

  async function remove() {
    setOpen(null);
    if (await change(() => chat.api.trash(id, channel.version))) onGone();
  }

  async function leave() {
    setOpen(null);
    const left = await change(
      () => chat.api.leave(id),
      "Diesen Channel kann man nicht verlassen.",
    );
    // An open one stays readable for everybody but the guests.
    if (left && (kind === "private" || !isMember)) onGone();
  }

  return (
    <>
      <Menu
        label={
          isConversationKind(kind) ? "Menü der Unterhaltung" : "Channel-Menü"
        }
        look="quiet"
        items={[
          ...levelItems(channel),
          ...items.map((item, at) =>
            at === 0 ? { ...item, separated: true } : item,
          ),
        ]}
        onSelect={(picked) => void select(picked)}
      />
      {open === "settings" && (
        <ChannelSettings
          chat={chat}
          channel={channel}
          onClose={() => setOpen(null)}
        />
      )}
      {open === "members" && (
        <ChannelMembers
          chat={chat}
          channel={channel}
          accountId={accountId}
          mayInvite={mayInvite}
          mayInviteAgent={mayInviteAgent}
          onClose={() => setOpen(null)}
        />
      )}
      {open === "delete" && (
        <ConfirmSheet
          title="Channel löschen?"
          confirm="Löschen"
          onClose={() => setOpen(null)}
          onConfirm={() => void remove()}
        >
          „{channel.name}“ verschwindet sofort für alle, mit allen Nachrichten.
          {isMember &&
            " Zurückholen kannst du ihn unter „Channels durchsuchen“ bei „Gelöschte“."}
        </ConfirmSheet>
      )}
      {open === "leave" && (
        <ConfirmSheet
          title="Channel verlassen?"
          confirm="Verlassen"
          onClose={() => setOpen(null)}
          onConfirm={() => void leave()}
        >
          {kind === "private" || !isMember
            ? "Ohne Einladung kommst du nicht zurück."
            : "Du kannst jederzeit wieder beitreten."}
          {kind === "private" &&
            channel.memberCount === 1 &&
            ` Du bist die letzte Person darin, deshalb kommt der Channel in den Papierkorb.${
              isMember
                ? " Du findest ihn unter „Channels durchsuchen“ bei „Gelöschte“."
                : ""
            }`}
        </ConfirmSheet>
      )}
    </>
  );
}
