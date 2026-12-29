"use client";

import { startTransition, useActionState, useState } from "react";
import {
  AGENT_DESCRIPTION_MAX_LENGTH,
  AGENT_NAME_MAX_LENGTH,
} from "@/lib/agents/text";
import { Button } from "@/app/_ui/button";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { useDraft } from "@/app/_ui/draft";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { InstructionsField } from "@/app/_ui/instructions/field";
import type { InstructionsView } from "@/app/_ui/instructions/view";
import { Menu } from "@/app/_ui/menu";
import { Sheet } from "@/app/_ui/sheet";
import {
  deleteAgentAction,
  saveAgentAction,
  type DeleteAgentState,
  type SaveAgentState,
} from "./agent-actions";
import { SetUpNotice } from "./set-up-notice";
import { CreateTokenForm, type Offered } from "./token-forms";

export type AgentRow = {
  id: string;
  name: string;
  description: string;
  instructions?: InstructionsView | null;
};

/** The main action of the page. */
export function NewAgentButton() {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <span className="noscript:hidden">
      <Button look="primary" icon="plus" compact onClick={() => setOpen(true)}>
        Agent
      </Button>
      {open && (
        <Sheet title="Agent anlegen" footer={null} onClose={close}>
          <AgentForm onDone={close} />
        </Sheet>
      )}
    </span>
  );
}

function AgentForm({
  agent,
  onDone,
}: {
  agent?: AgentRow;
  onDone: () => void;
}) {
  const [state, action, pending] = useActionState(
    async (_previous: SaveAgentState, data: FormData) => {
      const refused = await saveAgentAction(data);
      if (!refused) onDone();
      return refused;
    },
    null,
  );
  const { shown, form } = useDraft(
    {
      name: [agent?.name ?? ""],
      description: [agent?.description ?? ""],
    } as Record<string, string[]>,
    { answer: state, unsaved: state?.entered, fields: (values) => values },
  );
  return (
    <form {...form} action={action} className="flex flex-col gap-4">
      {agent && <input type="hidden" name="agentId" value={agent.id} />}
      <Field
        label="Name"
        name="name"
        defaultValue={shown.name![0]}
        placeholder="Zum Beispiel Martina"
        autoComplete="off"
        maxLength={AGENT_NAME_MAX_LENGTH}
        required
      />
      <Field
        label="Rolle"
        name="description"
        defaultValue={shown.description![0]}
        placeholder="Wofür ist er da?"
        autoComplete="off"
        maxLength={AGENT_DESCRIPTION_MAX_LENGTH}
      />
      {state && <Notice tone="error">{state.message}</Notice>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={onDone}>Abbrechen</Button>
        <SubmitButton busy={pending}>
          {agent ? "Speichern" : "Anlegen"}
        </SubmitButton>
      </div>
    </form>
  );
}

export function AgentMenu({
  agent,
  tokenIds = [],
  offered,
  onNotice,
  isConnected = false,
}: {
  agent: AgentRow;
  /** Of its tokens that deleting it revokes. */
  tokenIds?: string[];
  /** With a live connection of an assistant, which needs no token. */
  isConnected?: boolean;
  /** Null when no token can be created for want of the choices. */
  offered: Offered | null;
  /** The row of a deleted agent is gone, its message stands above the list. */
  onNotice: (notice: DeleteAgentState | null) => void;
}) {
  const [open, setOpen] = useState<
    "edit" | "instructions" | "token" | "delete" | null
  >(null);
  const close = () => setOpen(null);

  function remove() {
    close();
    onNotice(null);
    startTransition(async () => onNotice(await deleteAgentAction(agent.id)));
  }

  return (
    <span className="noscript:hidden">
      <Menu
        look="quiet"
        label={`Aktionen für ${agent.name}`}
        items={[
          { id: "edit", label: "Bearbeiten…" },
          ...(agent.instructions
            ? [{ id: "instructions", label: "Anweisungen…" }]
            : []),
          ...(offered && !isConnected
            ? [{ id: "token", label: "Token anlegen…" }]
            : []),
          { id: "delete", label: "Löschen…", separated: true, danger: true },
        ]}
        onSelect={(id) => setOpen(id as NonNullable<typeof open>)}
      />
      {open === "edit" && (
        <Sheet title="Agent bearbeiten" footer={null} onClose={close}>
          <AgentForm agent={agent} onDone={close} />
        </Sheet>
      )}
      {open === "instructions" && agent.instructions && (
        <Sheet
          title={`Anweisungen für „${agent.name}“`}
          footer={null}
          onClose={close}
        >
          <div className="flex flex-col gap-3">
            <p className="text-muted text-sm">
              Gilt nur für diesen Agent. Lesen können es nur du und der Agent.
            </p>
            <InstructionsField
              view={agent.instructions}
              placeholder="Wie soll er arbeiten?"
            />
          </div>
        </Sheet>
      )}
      {open === "token" && offered && (
        <Sheet
          title={`Token für „${agent.name}“`}
          footer={null}
          onClose={close}
        >
          <CreateTokenForm {...offered} agent={agent} onDone={close} />
        </Sheet>
      )}
      {open === "delete" && (
        <ConfirmSheet
          title="Agent löschen"
          confirm="Jetzt löschen"
          onClose={close}
          onConfirm={remove}
        >
          {isConnected
            ? `Die Verbindung von „${agent.name}“ wird getrennt und alle Tokens werden widerrufen. `
            : `Alle Tokens von „${agent.name}“ werden widerrufen. `}
          Wer eines nutzt, verliert sofort den Zugang zur API. Vergangene
          Einträge behalten seinen Namen. Das lässt sich nicht rückgängig
          machen.
          <SetUpNotice tokenIds={tokenIds} />
        </ConfirmSheet>
      )}
    </span>
  );
}
