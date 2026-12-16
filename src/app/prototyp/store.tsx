"use client";

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useSearchParams } from "next/navigation";
import type { SaveState } from "../_ui/save-state";
import {
  anna,
  CATALOG,
  DOCUMENTS,
  DONE,
  FIELDS,
  petra,
  statusOf,
  TASKS,
  TODAY,
  type DocumentVersion,
  type ProjectDocument,
  type ProjectField,
  type Task,
} from "./data";
import { isEmptyValue } from "../_ui/custom-field";
import { revertChange } from "./undo";

export type Role = "manager" | "reader";
type Save = { state: SaveState; undo: () => void };

const PARAMS = ["ansicht", "aufgabe", "dokument", "modus"] as const;
type Place = Partial<Record<(typeof PARAMS)[number], string>>;

function useStore() {
  const search = useSearchParams();
  const place: Place = Object.fromEntries(
    PARAMS.map((name) => [name, search.get(name) ?? undefined]),
  );
  const [tasks, setTasks] = useState<Task[]>(TASKS);
  const [documents, setDocuments] = useState<ProjectDocument[]>(DOCUMENTS);
  const [fields, setFields] = useState<ProjectField[]>(FIELDS);
  const [catalog, setCatalog] = useState<ProjectField[]>(CATALOG);
  const [role, setRole] = useState<Role>("manager");
  const [serverFails, setServerFails] = useState(false);
  const [message, setMessage] = useState("");
  /** Unsent texts by object, so closing a sheet or a failure never loses one. */
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [saves, setSaves] = useState<Record<string, Save>>({
    "task:WS-8:description": {
      state: "failed",
      undo: () =>
        patch("WS-8", { description: "Formular mit Name und Nachricht." }),
    },
    "task:WS-5:planned": { state: "local", undo: () => {} },
  });
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const running = timers.current;
    return () => running.forEach(clearTimeout);
  }, []);

  function patch(id: string, change: Partial<Task>) {
    setTasks((all) => all.map((t) => (t.id === id ? { ...t, ...change } : t)));
  }

  /** Stands in for the server: the answer comes late, or not at all. */
  function send(key: string, undo: () => void) {
    const answer = (state: SaveState) =>
      setSaves((all) => ({ ...all, [key]: { state, undo } }));
    clearTimeout(timers.current.get(key));
    answer("local");
    timers.current.set(
      key,
      setTimeout(() => answer(serverFails ? "failed" : "confirmed"), 1200),
    );
  }

  /** Saves a change; as long as the server has not confirmed the previous one, undoing goes back past both. */
  function save(key: string, undo: () => void) {
    const previous = saves[key];
    send(
      key,
      previous && previous.state !== "confirmed"
        ? () => {
            undo();
            previous.undo();
          }
        : undo,
    );
  }

  function forget(key: string) {
    setSaves((all) => {
      const rest = { ...all };
      delete rest[key];
      return rest;
    });
  }

  function editTask(id: string, change: Partial<Task>, part: string) {
    const before = tasks.find((t) => t.id === id)!;
    patch(id, change);
    save(`task:${id}:${part}`, () =>
      setTasks((all) =>
        all.map((t) => (t.id === id ? revertChange(t, before, change) : t)),
      ),
    );
  }

  function missingFields(task: Task): ProjectField[] {
    return fields.filter((f) => f.required && isEmptyValue(task.fields[f.id]));
  }

  function setStatus(task: Task, status: string) {
    const missing = missingFields(task);
    if (statusOf(status).category === "done" && missing.length > 0) {
      setMessage(
        `${task.id} lässt sich erst erledigen, wenn ${missing.map((f) => `„${f.name}“`).join(", ")} ausgefüllt ist.`,
      );
      return;
    }
    setMessage("");
    editTask(task.id, { status }, "status");
  }

  return {
    place,
    /** Keeps the history of the browser, so swiping back closes a sheet. */
    go(next: Place) {
      setMessage("");
      const query = new URLSearchParams();
      for (const [name, value] of Object.entries({ ...place, ...next })) {
        if (value) query.set(name, value);
      }
      window.history.pushState(null, "", `?${query}`);
    },
    tasks,
    documents,
    fields,
    catalog,
    role,
    canEdit: role === "manager",
    me: role === "manager" ? anna : petra,
    setRole,
    serverFails,
    setServerFails,
    message,
    setMessage,
    drafts,
    setDraft: (key: string, text: string | undefined) =>
      setDrafts((all) => {
        const rest = { ...all };
        if (text === undefined) delete rest[key];
        else rest[key] = text;
        return rest;
      }),
    saves,
    /** The state that needs attention most, over all parts of an object. */
    saveStateOf(prefix: string): SaveState | undefined {
      const states = Object.entries(saves)
        .filter(([key]) => key === prefix || key.startsWith(`${prefix}:`))
        .map(([, save]) => save.state);
      return (["failed", "local", "confirmed"] as const).find((s) =>
        states.includes(s),
      );
    },
    retry: (key: string) => send(key, saves[key]!.undo),
    discard(key: string) {
      saves[key]!.undo();
      forget(key);
    },
    editTask,
    setStatus,
    toggleDone: (task: Task) =>
      setStatus(
        task,
        statusOf(task.status).category === "done" ? "offen" : DONE,
      ),
    missingFields,
    openDependencies: (task: Task) =>
      task.dependsOn
        .map((id) => tasks.find((t) => t.id === id)!)
        .filter((t) => statusOf(t.status).category === "open"),
    addTask(title: string, section: string): string {
      const id = `WS-${Math.max(...tasks.map((t) => Number(t.id.slice(3)))) + 1}`;
      const task: Task = {
        id,
        title,
        section,
        status: "offen",
        dependsOn: [],
        documents: [],
        description: "",
        fields: Object.fromEntries(fields.map((f) => [f.id, f.defaultValue])),
        comments: [],
        history: [
          { actor: anna, at: "gerade eben", text: "hat die Aufgabe angelegt" },
        ],
        changed: TODAY,
      };
      setTasks((all) => [...all, task]);
      save(`task:${id}:new`, () =>
        setTasks((all) => all.filter((t) => t.id !== id)),
      );
      return id;
    },
    saveDocument(id: string, text: string, note: string) {
      const version = { actor: anna, at: "gerade eben", note, text, number: 0 };
      const setVersions = (
        change: (versions: DocumentVersion[]) => DocumentVersion[],
      ) =>
        setDocuments((all) =>
          all.map((d) =>
            d.id === id
              ? {
                  ...d,
                  changed: TODAY,
                  versions: change(d.versions).map((v, at) =>
                    v.number === at + 1 ? v : { ...v, number: at + 1 },
                  ),
                }
              : d,
          ),
        );
      setVersions((versions) => [...versions, version]);
      save(`document:${id}`, () =>
        setVersions((versions) =>
          versions.filter((v) => v.text !== text || v.note !== note),
        ),
      );
    },
    saveField(field: ProjectField) {
      const before = fields.find((f) => f.id === field.id);
      const replace = (by: ProjectField) =>
        setFields((all) => all.map((f) => (f.id === field.id ? by : f)));
      if (before) replace(field);
      else setFields((all) => [...all, field]);
      save(`field:${field.id}`, () =>
        before
          ? replace(before)
          : setFields((all) => all.filter((f) => f.id !== field.id)),
      );
    },
    moveField(at: number, by: number) {
      const ids = fields.map((f) => f.id);
      const next = [...fields];
      next.splice(at + by, 0, ...next.splice(at, 1));
      setFields(next);
      const rank = (f: ProjectField) =>
        ids.includes(f.id) ? ids.indexOf(f.id) : ids.length;
      save("field:order", () =>
        setFields((all) => [...all].sort((a, b) => rank(a) - rank(b))),
      );
    },
    /** Moves a definition between the catalogue and the project; values stay. */
    bindField(field: ProjectField, bound: boolean) {
      const bind = (on: boolean) => {
        const without = (all: ProjectField[]) =>
          all.filter((f) => f.id !== field.id);
        setFields((all) => (on ? [...without(all), field] : without(all)));
        setCatalog((all) => (on ? without(all) : [...without(all), field]));
      };
      bind(bound);
      save(`field:${field.id}`, () => bind(!bound));
    },
  };
}

const Store = createContext<ReturnType<typeof useStore> | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  return <Store.Provider value={useStore()}>{children}</Store.Provider>;
}

export function usePrototype() {
  return useContext(Store)!;
}
