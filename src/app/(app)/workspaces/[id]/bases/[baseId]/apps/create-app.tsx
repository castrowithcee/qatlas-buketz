"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import {
  settledChoice,
  startChoice,
  TemplateChoice,
  TEMPLATE_FAILURES,
} from "@/app/_ui/app-editor/template-choice";
import { Button } from "@/app/_ui/button";
import { Field, Notice } from "@/app/_ui/form";
import { Sheet } from "@/app/_ui/sheet";
import type { OfferedTable } from "@/lib/apps/format";
import { baseAppEditorPath } from "@/lib/auth/routes";
import { createAppAction, type CreateAppAnswer } from "./actions";

const FAILURES: Record<
  Exclude<CreateAppAnswer["status"], "created">,
  string
> = {
  invalid_name: "Gib der App einen Namen, der nicht zu lang ist.",
  ...TEMPLATE_FAILURES,
  failed: "Die App ließ sich nicht anlegen.",
};

/** Adds an app with a first page and leads into its editor, which needs more room than a phone has. */
export function CreateApp({
  workspaceId,
  baseId,
  tables,
}: {
  workspaceId: string;
  baseId: string;
  tables: OfferedTable[];
}) {
  const router = useRouter();
  const [isOpen, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [choice, setChoice] = useState(() => startChoice(tables));
  const [isBusy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function create(event: FormEvent) {
    event.preventDefault();
    if (isBusy) return;
    setBusy(true);
    setMessage(null);
    const answer = await createAppAction({
      ...{ baseId, name },
      ...settledChoice(choice, tables),
    }).catch(() => null);
    if (answer?.status === "created") {
      return router.push(baseAppEditorPath(workspaceId, answer.appId));
    }
    setBusy(false);
    // The tables are not what was offered any more.
    if (answer?.status === "unknown_table" || answer?.status === "unfit_table")
      router.refresh();
    setMessage(
      answer
        ? FAILURES[answer.status]
        : "Keine Antwort vom Server. Sieh in der Liste nach, ob die App schon da ist.",
    );
  }

  return (
    <div className="max-[699px]:hidden">
      <Button
        icon="plus"
        aria-haspopup="dialog"
        onClick={() => {
          setName("");
          setChoice(startChoice(tables));
          setMessage(null);
          setOpen(true);
        }}
      >
        App
      </Button>
      {isOpen && (
        <Sheet title="App anlegen" onClose={() => setOpen(false)} footer={null}>
          <form onSubmit={create} className="flex flex-col gap-3">
            <Field
              label="Name"
              placeholder="Zum Beispiel Wareneingang"
              value={name}
              required
              data-autofocus
              autoComplete="off"
              onChange={(event) => setName(event.target.value)}
            />
            <TemplateChoice
              legend="Womit beginnt die App? Weitere Seiten kommen später dazu."
              {...{ tables, choice }}
              onChange={setChoice}
            />
            {message && <Notice tone="error">{message}</Notice>}
            <div className="flex justify-end gap-2">
              <Button onClick={() => setOpen(false)}>Abbrechen</Button>
              <Button
                type="submit"
                look="primary"
                disabled={isBusy}
                aria-busy={isBusy}
              >
                Anlegen
              </Button>
            </div>
          </form>
        </Sheet>
      )}
    </div>
  );
}
