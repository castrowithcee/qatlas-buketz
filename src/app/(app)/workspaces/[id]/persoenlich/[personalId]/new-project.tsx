"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/app/_ui/button";
import { Field } from "@/app/_ui/form";
import { FormSheet } from "@/app/_ui/form-sheet";
import { projectPath } from "@/lib/auth/routes";
import { PROJECT_NAME_MAX_LENGTH } from "@/lib/projects/name";
import { createOwnProjectAction } from "../actions";

/** Asks for the name of a new own project and opens it. */
export function NewProjectSheet({
  workspaceId,
  onClose,
}: {
  workspaceId: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  return (
    <FormSheet
      title="Neues Projekt"
      submit="Anlegen"
      error={error}
      onClose={onClose}
      onSend={async (form) => {
        setError(undefined);
        const answer = await createOwnProjectAction(
          workspaceId,
          String(form.get("name")),
        ).catch(() => ({ error: "Anlegen fehlgeschlagen." }));
        if ("error" in answer) return setError(answer.error);
        onClose();
        router.push(projectPath(workspaceId, answer.id));
      }}
    >
      <Field
        label="Name"
        name="name"
        autoComplete="off"
        maxLength={PROJECT_NAME_MAX_LENGTH}
        required
        data-autofocus=""
      />
    </FormSheet>
  );
}

export function NewProjectButton({ workspaceId }: { workspaceId: string }) {
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <Button
        icon="plus"
        aria-haspopup="dialog"
        title="Eigenes Projekt anlegen"
        onClick={() => setOpen(true)}
      >
        Projekt
      </Button>
      {isOpen && (
        <NewProjectSheet
          workspaceId={workspaceId}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
