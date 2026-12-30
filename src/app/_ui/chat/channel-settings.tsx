import { useState } from "react";
import {
  CHAT_CHANNEL_DESCRIPTION_MAX_LENGTH,
  CHAT_CHANNEL_NAME_MAX_LENGTH,
} from "@/lib/chat/rules";
import { controlClass } from "../control-class";
import { useFieldError } from "../field-error";
import { FormSheet } from "../form-sheet";
import type { ChatChannel } from "./api";
import { asChatError, channelProblem } from "./chat-text";
import type { WorkspaceChat } from "./workspace-chat";

export function ChannelSettings({
  chat,
  channel,
  onClose,
}: {
  chat: WorkspaceChat;
  channel: ChatChannel;
  onClose: () => void;
}) {
  // As it was when the sheet opened: only what was changed here is sent.
  const [opened] = useState(channel);
  const [version, setVersion] = useState(channel.version);
  const [name, setName] = useState(channel.name);
  const [description, setDescription] = useState(channel.description);
  const needed = useFieldError();
  const [error, setError] = useState<string>();

  async function save() {
    setError(undefined);
    const change = {
      ...(name.trim() !== opened.name && { name: name.trim() }),
      ...(description !== opened.description && { description }),
    };
    if (Object.keys(change).length === 0) return onClose();
    try {
      chat.show(await chat.api.update(channel.id, { version, ...change }));
      onClose();
    } catch (problem) {
      if (asChatError(problem).code !== "version_conflict") {
        return setError(channelProblem(problem));
      }
      try {
        const now = await chat.api.channel(channel.id);
        chat.show(now);
        setVersion(now.version);
        setError(
          `Inzwischen wurde der Channel geändert, er heißt jetzt „${now.name}“. Deine Eingabe steht noch hier. Speichere erneut, um sie zu übernehmen.`,
        );
      } catch (again) {
        setError(channelProblem(again));
      }
    }
  }

  return (
    <FormSheet
      title="Einstellungen"
      submit="Speichern"
      ready={name.trim() !== ""}
      error={error}
      onSend={save}
      onClose={onClose}
    >
      <div className="flex flex-col gap-1">
        <label className="flex flex-col gap-1">
          Name
          <input
            required
            autoComplete="off"
            maxLength={CHAT_CHANNEL_NAME_MAX_LENGTH}
            {...needed.control}
            value={name}
            className={controlClass}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {needed.error}
      </div>
      <label className="flex flex-col gap-1">
        Beschreibung
        <textarea
          rows={3}
          maxLength={CHAT_CHANNEL_DESCRIPTION_MAX_LENGTH}
          value={description}
          className={`${controlClass} py-2`}
          onChange={(event) => setDescription(event.target.value)}
        />
      </label>
    </FormSheet>
  );
}
