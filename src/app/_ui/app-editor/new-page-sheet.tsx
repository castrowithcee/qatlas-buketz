import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { AppEditorOptions } from "@/lib/apps";
import { fillPage, lacksOf, type AppPage } from "@/lib/apps/format";
import { Button } from "../button";
import { Field, Notice } from "../form";
import { Sheet } from "../sheet";
import { createAppPageAction } from "./actions";
import {
  settledChoice,
  startChoice,
  TEMPLATE_FAILURES,
  TemplateChoice,
} from "./template-choice";

export function NewPageSheet({
  baseId,
  tables,
  onClose,
  onAdd,
}: {
  baseId: string;
  tables: AppEditorOptions["tables"];
  onClose: () => void;
  onAdd: (page: AppPage) => void;
}) {
  const form = useId();
  const [name, setName] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [isBusy, setBusy] = useState(false);
  const offered = useMemo(
    () =>
      tables.map(({ id, name, fields }) => ({
        ...{ id, name, lacks: lacksOf(fields) },
      })),
    [tables],
  );
  const [choice, setChoice] = useState(() => startChoice(offered));

  const isOpen = useRef(false);
  useEffect(() => {
    isOpen.current = true;
    return () => void (isOpen.current = false);
  }, []);

  async function add() {
    if (isBusy) return;
    const called = name.trim();
    if (called === "") return setMessage("Eine Seite braucht einen Namen.");
    const { template, tableId } = settledChoice(choice, offered);
    const table = tables.find(({ id }) => id === tableId) ?? null;
    const { page, views } = fillPage(template, called, table);
    if (views.length === 0 || !table) return onAdd(page);
    setBusy(true);
    setMessage(null);
    const answer = await createAppPageAction({
      ...{ baseId, template, name: called, tableId: table.id },
    }).catch(() => null);
    // Closed meanwhile, so the page is not wanted any more.
    if (!isOpen.current) return;
    if (answer?.status === "created") return onAdd(answer.page);
    setBusy(false);
    setMessage(
      answer
        ? TEMPLATE_FAILURES[answer.status]
        : "Keine Antwort vom Server. Versuche es noch einmal.",
    );
  }

  return (
    <Sheet
      title="Seite anlegen"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button
            type="submit"
            form={form}
            look="primary"
            disabled={isBusy}
            aria-busy={isBusy}
          >
            Anlegen
          </Button>
        </>
      }
    >
      <form
        id={form}
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <Field
          label="Name"
          placeholder="Zum Beispiel Kunden"
          data-autofocus=""
          maxLength={200}
          autoComplete="off"
          value={name}
          aria-invalid={(message !== null && name.trim() === "") || undefined}
          onChange={({ target }) => {
            setName(target.value);
            setMessage(null);
          }}
        />
        <TemplateChoice
          legend="Womit beginnt die Seite?"
          {...{ tables: offered, choice }}
          onChange={(next) => {
            setChoice(next);
            setMessage(null);
          }}
        />
        {message && <Notice tone="error">{message}</Notice>}
      </form>
    </Sheet>
  );
}
