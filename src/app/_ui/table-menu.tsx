"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  addBaseTableAction,
  changeTableAction,
  type TableState,
} from "@/app/(app)/workspaces/[id]/bases/actions";
import { baseFieldsPath, basePath, baseTablePath } from "@/lib/auth/routes";
import type Texts from "@/i18n/messages/de/frame.json";
import {
  BASE_DESCRIPTION_MAX_LENGTH,
  BASE_NAME_MAX_LENGTH,
} from "@/lib/bases/rules";
import { DeleteBaseSheet } from "./delete-base";
import { FormSheet } from "./form-sheet";
import { Notice, TextArea } from "./form";
import type { MenuItem } from "./menu";
import type { NavTable } from "./nav-entries";
import { Rename } from "./rename";

/** The texts of the row menus. */
export type MenuTexts = ReturnType<typeof useTranslations<"frame.menu">>;

type Target = { baseId: string; table: NavTable };
/** `at`: the address of a new table, renamed once it is open. */
type Renaming = Target & { at?: string };

/** A table created on the page of another one: the bar of the new page takes it over. */
let handedOver: Renaming | null = null;

export const IMPORT_ITEM: MenuItem = {
  id: "import",
  label: "CSV importieren",
  icon: "upload",
};

export const DELETE_TABLE: MenuItem = {
  id: "delete",
  label: "Löschen",
  icon: "trash",
  separated: true,
  danger: true,
};

/** `more` stands before deleting, which comes last. */
export function tableItems(
  index: number,
  count: number,
  more: MenuItem[] = [],
  /** Without it in German, for a page whose texts are not moved yet. */
  t?: MenuTexts,
): MenuItem[] {
  const items: MenuItem[] = [
    { id: "rename", label: "Umbenennen", icon: "edit" },
    { id: "describe", label: "Beschreibung bearbeiten", icon: "text" },
    { id: "duplicate", label: "Duplizieren", icon: "copy" },
    { id: "up", label: "Nach oben", icon: "up", disabled: index === 0 },
    {
      id: "down",
      label: "Nach unten",
      icon: "down",
      disabled: index === count - 1,
    },
    ...more,
    DELETE_TABLE,
  ];
  if (!t) return items;
  const own = new Set(more.map(({ id }) => id));
  return items.map((item) =>
    own.has(item.id)
      ? item
      : { ...item, label: t(item.id as keyof (typeof Texts)["menu"]) },
  );
}

/**
 * Creating tables and what their menus do, for the sidebar and the page of a table. The state
 * lives in the caller and not in the rows, which come and go when the page reloads.
 */
export function useTableActions({
  workspaceId,
  pathname,
  onPage = false,
  view = "entries",
}: {
  workspaceId: string;
  pathname: string;
  onPage?: boolean;
  /** Where a new table is opened. */
  view?: "entries" | "fields";
}) {
  const router = useRouter();
  const t = useTranslations("frame.menu");
  const [deleting, setDeleting] = useState<Target | null>(null);
  const busy = useRef(false);
  const [renaming, setRenaming] = useState<Renaming | null>(() =>
    onPage ? handedOver : null,
  );
  const [describing, setDescribing] = useState<
    (Target & { error?: string }) | null
  >(null);
  const [notice, setNotice] = useState<{
    tone: "info" | "error";
    text: string;
    path: string;
  } | null>(null);
  useEffect(() => {
    if (onPage) handedOver = null;
  }, [onPage]);
  if (renaming?.at === pathname) setRenaming({ ...renaming, at: undefined });

  const tell = (tone: "info" | "error", text: string) =>
    setNotice({ tone, text, path: pathname });

  function send(
    { baseId, table }: Target,
    command: string,
    more: Record<string, string> = {},
  ): Promise<TableState> {
    const form = new FormData();
    const sent = {
      workspaceId,
      baseId,
      tableId: table.id,
      version: String(table.version),
      command,
      ...more,
    };
    for (const [name, value] of Object.entries(sent)) form.set(name, value);
    return changeTableAction(null, form);
  }

  async function run(
    target: Target,
    command: string,
    more?: Record<string, string>,
  ) {
    setNotice(null);
    try {
      const state = await send(target, command, more);
      // The list shows a new order itself.
      if (state && (state.tone === "error" || command === "duplicate")) {
        tell(state.tone, state.message);
      }
    } catch {
      tell("error", t("changeFailed"));
    }
  }

  async function create(baseId: string) {
    if (busy.current) return;
    busy.current = true;
    setNotice(null);
    try {
      const form = new FormData();
      form.set("workspaceId", workspaceId);
      form.set("baseId", baseId);
      const added = await addBaseTableAction(null, form);
      if (added.status === "error") return tell("error", added.message);
      const path = view === "fields" ? baseFieldsPath : baseTablePath;
      const at = path(workspaceId, baseId, added.id);
      const { id, name, version } = added;
      const next = {
        baseId,
        table: { id, name, version, description: "" },
        at,
      };
      setRenaming(next);
      if (onPage) handedOver = next;
      router.push(at);
    } catch {
      tell("error", t("createFailed"));
    } finally {
      busy.current = false;
    }
  }

  return {
    create,
    select(baseId: string, table: NavTable, id: string) {
      if (id === "rename") setRenaming({ baseId, table });
      else if (id === "describe") setDescribing({ baseId, table });
      else if (id === DELETE_TABLE.id) setDeleting({ baseId, table });
      else void run({ baseId, table }, id);
    },
    move(baseId: string, table: NavTable, after: string | null) {
      void run({ baseId, table }, "move", { after: after ?? "" });
    },
    /** The input in place of the name while this table is renamed. */
    field(tableId: string) {
      if (renaming?.table.id !== tableId || renaming.at) return undefined;
      const target = renaming;
      return (
        <Rename
          name={target.table.name}
          label={t("tableName")}
          failed={t("saveFailed")}
          maxLength={BASE_NAME_MAX_LENGTH}
          save={async (name) => {
            const state = await send(target, "rename", { name });
            if (state?.tone === "error") return state.message;
          }}
          onClose={() =>
            setRenaming((now) =>
              now?.table.id === target.table.id ? null : now,
            )
          }
        />
      );
    },
    messages: (
      <>
        {notice?.path === pathname && (
          <div className="wrap-anywhere">
            <Notice tone={notice.tone}>{notice.text}</Notice>
          </div>
        )}
        {deleting && (
          <DeleteBaseSheet
            key={deleting.table.id}
            target={{
              kind: "table",
              baseId: deleting.baseId,
              tableId: deleting.table.id,
              version: deleting.table.version,
            }}
            name={deleting.table.name}
            leaves={pathname.includes(deleting.table.id)}
            onClose={() => setDeleting(null)}
            onDeleted={() => {
              if (!pathname.includes(deleting.table.id)) return;
              // The base leads to its first table, or says that it has none.
              router.replace(basePath(workspaceId, deleting.baseId));
              router.refresh();
            }}
          />
        )}
        {describing && (
          <FormSheet
            title={`Beschreibung von ${describing.table.name}`}
            submit="Speichern"
            error={describing.error}
            onClose={() => setDescribing(null)}
            onSend={async (form) => {
              const state = await send(describing, "describe", {
                description: String(form.get("description")),
              }).catch(() => ({
                tone: "error" as const,
                message: "Speichern fehlgeschlagen.",
                current: undefined,
              }));
              if (state?.tone !== "error") {
                setDescribing(null);
                if (state) tell(state.tone, state.message);
                return;
              }
              const { current } = state;
              setDescribing({
                ...describing,
                // The next send is based on what is stored now.
                table: {
                  ...describing.table,
                  version: current?.version ?? describing.table.version,
                },
                error: current
                  ? `${state.message} Gespeichert ist jetzt: „${current.description}“`
                  : state.message,
              });
            }}
          >
            <TextArea
              label="Beschreibung"
              name="description"
              defaultValue={describing.table.description}
              maxLength={BASE_DESCRIPTION_MAX_LENGTH}
              data-autofocus
            />
          </FormSheet>
        )}
      </>
    ),
  };
}

export type TableActions = ReturnType<typeof useTableActions>;
