"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/app/_ui/button";
import { Field } from "@/app/_ui/form";
import { FormSheet } from "@/app/_ui/form-sheet";
import { basePath, projectPath } from "@/lib/auth/routes";
import { BASE_NAME_MAX_LENGTH } from "@/lib/bases/rules";
import { PROJECT_NAME_MAX_LENGTH } from "@/lib/projects/name";
import { createOwnBaseAction, createOwnProjectAction } from "../actions";

const KINDS = {
  project: {
    noun: "Projekt",
    title: "Neues Projekt",
    hint: "Eigenes Projekt anlegen",
    maxLength: PROJECT_NAME_MAX_LENGTH,
    create: createOwnProjectAction,
    path: projectPath,
  },
  base: {
    noun: "Base",
    title: "Neue Base",
    hint: "Eigene Base anlegen",
    maxLength: BASE_NAME_MAX_LENGTH,
    create: createOwnBaseAction,
    path: basePath,
  },
};
export type NewPlaceKind = keyof typeof KINDS;

/** Asks for the name of a new own project or base and opens it. */
export function NewPlaceSheet({
  workspaceId,
  kind,
  onClose,
}: {
  workspaceId: string;
  kind: NewPlaceKind;
  onClose: () => void;
}) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const { title, maxLength, create, path } = KINDS[kind];
  return (
    <FormSheet
      title={title}
      submit="Anlegen"
      error={error}
      onClose={onClose}
      onSend={async (form) => {
        setError(undefined);
        const answer = await create(
          workspaceId,
          String(form.get("name")),
        ).catch(() => ({ error: "Anlegen fehlgeschlagen." }));
        if ("error" in answer) return setError(answer.error);
        onClose();
        router.push(path(workspaceId, answer.id));
      }}
    >
      <Field
        label="Name"
        name="name"
        autoComplete="off"
        maxLength={maxLength}
        required
        data-autofocus=""
      />
    </FormSheet>
  );
}

export function NewPlaceButton({
  workspaceId,
  kind,
}: {
  workspaceId: string;
  kind: NewPlaceKind;
}) {
  const [isOpen, setOpen] = useState(false);
  const { noun, hint } = KINDS[kind];
  return (
    <>
      <Button
        icon="plus"
        aria-haspopup="dialog"
        data-tip={hint}
        aria-description={hint}
        onClick={() => setOpen(true)}
      >
        {noun}
      </Button>
      {isOpen && (
        <NewPlaceSheet
          workspaceId={workspaceId}
          kind={kind}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
