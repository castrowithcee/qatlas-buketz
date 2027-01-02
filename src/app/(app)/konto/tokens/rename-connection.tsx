"use client";

import { useTranslations } from "next-intl";
import { useActionState, useState } from "react";
import { Button } from "@/app/_ui/button";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { TOKEN_NAME_MAX_LENGTH } from "@/lib/tokens/name";
import { renameConnectionAction } from "./actions";

export function RenameConnectionForm({
  connection,
  onDone,
  onSaved,
}: {
  connection: { id: string; name: string };
  onDone: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations("connections");
  // Controlled, so that a refused name stays.
  const [name, setName] = useState(connection.name);
  const [error, action, pending] = useActionState(async () => {
    const refused = await renameConnectionAction(connection.id, name);
    if (!refused) onSaved();
    return refused;
  }, null);
  return (
    <form action={action} className="flex flex-col gap-4">
      <Field
        label={t("name")}
        value={name}
        onChange={(event) => setName(event.target.value)}
        maxLength={TOKEN_NAME_MAX_LENGTH}
        autoComplete="off"
        required
      />
      {error && <Notice tone="error">{error}</Notice>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={onDone}>{t("cancel")}</Button>
        <SubmitButton busy={pending}>{t("save")}</SubmitButton>
      </div>
    </form>
  );
}
