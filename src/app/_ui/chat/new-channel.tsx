import { useRouter } from "next/navigation";
import { useState } from "react";
import { chatChannelPath } from "@/lib/auth/routes";
import { CHAT_CHANNEL_NAME_MAX_LENGTH } from "@/lib/chat/rules";
import { RadioRow } from "../choice";
import { controlClass } from "../control-class";
import { useFieldError } from "../field-error";
import { FormSheet } from "../form-sheet";
import { channelProblem } from "./chat-text";
import type { WorkspaceChat } from "./workspace-chat";

export function NewChannel({
  chat,
  workspaceId,
  onClose,
}: {
  chat: WorkspaceChat;
  workspaceId: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const needed = useFieldError();
  const [error, setError] = useState<string>();

  async function create(form: FormData) {
    setError(undefined);
    try {
      const channel = await chat.api.create({
        name: name.trim(),
        kind: form.get("kind") === "private" ? "private" : "open",
      });
      chat.show(channel);
      onClose();
      router.push(chatChannelPath(workspaceId, channel.id));
    } catch (problem) {
      setError(channelProblem(problem));
    }
  }

  return (
    <FormSheet
      title="Channel anlegen"
      submit="Anlegen"
      ready={name.trim() !== ""}
      error={error}
      onSend={create}
      onClose={onClose}
    >
      <div className="flex flex-col gap-1">
        <label className="flex flex-col gap-1">
          Name
          <input
            name="name"
            required
            data-autofocus=""
            autoComplete="off"
            placeholder="zum Beispiel einkauf"
            maxLength={CHAT_CHANNEL_NAME_MAX_LENGTH}
            {...needed.control}
            value={name}
            className={controlClass}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {needed.error}
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1">Art</legend>
        <RadioRow
          name="kind"
          value="open"
          defaultChecked
          label="Offen"
          detail="Jedes Mitglied kann beitreten und mitlesen"
        />
        <RadioRow
          name="kind"
          value="private"
          label="Privat"
          detail="Nur wer eingeladen ist, sieht ihn"
        />
        <p className="text-muted">Die Art lässt sich später nicht ändern.</p>
      </fieldset>
    </FormSheet>
  );
}
