"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Button } from "@/app/_ui/button";
import { Field, Notice } from "@/app/_ui/form";
import { FormSheet } from "@/app/_ui/form-sheet";
import {
  HOME_PATH,
  TOTP_SETUP_PATH,
  workspaceExportPath,
} from "@/lib/auth/routes";
import { deleteWorkspaceAction, type DeleteAnswer } from "./delete-actions";

type Refusal = Extract<DeleteAnswer, { status: "refused" }>;

const NO_ANSWER: Refusal = {
  status: "refused",
  field: null,
  message:
    "Der Server hat nicht geantwortet. Prüfe die Verbindung und versuche es erneut.",
};

function DeleteWorkspaceSheet({
  id,
  name,
  onClose,
}: {
  id: string;
  name: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const [entered, setEntered] = useState({ name: "", code: "" });
  const [refusal, setRefusal] = useState<Refusal>();
  const nameBox = useRef<HTMLDivElement>(null);
  const codeBox = useRef<HTMLDivElement>(null);
  const ready = entered.name !== "" && entered.code.trim() !== "";

  async function send() {
    if (!ready) return;
    setRefusal(undefined);
    const answer = await deleteWorkspaceAction(id, entered).catch(
      () => NO_ANSWER,
    );
    if (answer.status === "deleted") {
      // Not a full load, which WebKit takes back when the frame refreshes for the loss meanwhile.
      router.replace(HOME_PATH);
      // The frame still lists the workspace.
      router.refresh();
      return;
    }
    setRefusal(answer);
    // A code counts once, so it has to be entered anew.
    setEntered((now) => ({ ...now, code: "" }));
    const box = answer.field === "name" ? nameBox : codeBox;
    if (answer.field) box.current?.querySelector("input")?.focus();
  }

  const field = (key: "name" | "code") => {
    const wrong = refusal?.field === key;
    return {
      name: key,
      value: entered[key],
      autoComplete: key === "code" ? "one-time-code" : "off",
      "aria-invalid": wrong || undefined,
      "aria-describedby": wrong ? `delete-${key}-error` : undefined,
      onChange: ({ target }: { target: { value: string } }) =>
        setEntered((now) => ({ ...now, [key]: target.value })),
    };
  };
  const error = (key: "name" | "code") =>
    refusal?.field === key && (
      <div id={`delete-${key}-error`}>
        <Notice tone="error">{refusal.message}</Notice>
      </div>
    );

  return (
    <FormSheet
      title={`Workspace „${name}“ löschen?`}
      submit="Workspace löschen"
      look="danger"
      ready={ready}
      error={refusal && !refusal.field ? refusal.message : undefined}
      onClose={onClose}
      onSend={send}
    >
      {refusal?.setup && (
        <Link
          href={TOTP_SETUP_PATH}
          className="min-h-target inline-flex items-center underline"
        >
          Zwei-Faktor-Anmeldung einrichten
        </Link>
      )}
      <p>
        Alle Mitglieder und Gäste verlieren sofort den Zugang. Alle Tokens,
        Webhooks und öffentlichen Links für diesen Workspace enden. Auch die
        persönlichen Bereiche der Mitglieder gehen mit.
      </p>
      <p>
        Ein Owner kann den Workspace 30 Tage lang zurückholen. Danach wird er
        endgültig gelöscht, und es gibt keinen Weg zurück.
      </p>
      <p>
        Sichere vorher, was du behalten willst. Der Export des Workspace enthält
        Projekte, Wissen, Bases und Dateien, die du lesen darfst, aber keine
        persönlichen Bereiche.{" "}
        <Link href={workspaceExportPath(id)} className="underline">
          Zum Export
        </Link>
      </p>
      <div ref={nameBox} className="flex flex-col gap-2">
        <Field
          label={`Gib zur Bestätigung „${name}“ ein`}
          {...field("name")}
          autoCapitalize="off"
          spellCheck={false}
          required
        />
        {error("name")}
      </div>
      <div ref={codeBox} className="flex flex-col gap-2">
        <Field
          label="Code aus der Authenticator-App"
          {...field("code")}
          inputMode="numeric"
          required
        />
        {error("code")}
      </div>
    </FormSheet>
  );
}

/** For owners, at the end of the general settings. */
export function DeleteWorkspaceSetting({
  id,
  name,
}: {
  id: string;
  name: string;
}) {
  const [isAsking, setAsking] = useState(false);
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm noscript:hidden">
      <p className="text-muted min-w-0 flex-1 basis-60">
        Alle verlieren sofort den Zugang. Ein Owner kann den Workspace 30 Tage
        lang zurückholen.
      </p>
      <Button
        look="danger"
        aria-haspopup="dialog"
        onClick={() => setAsking(true)}
      >
        Löschen
      </Button>
      {isAsking && (
        <DeleteWorkspaceSheet
          id={id}
          name={name}
          onClose={() => setAsking(false)}
        />
      )}
    </div>
  );
}
