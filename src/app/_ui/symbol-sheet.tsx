"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  PALETTE,
  SYMBOL_COLORS,
  symbolImagePath,
  type SymbolState,
} from "@/lib/symbols/rules";
import { SYMBOL_LIBRARY } from "@/lib/symbols/library";
import { Button } from "./button";
import { controlClass } from "./choice";
import { Notice } from "./form";
import { Icon } from "./icons";
import { Sheet } from "./sheet";
import type {
  readSymbolAction,
  saveSymbolAction,
  WantedSymbol,
} from "./symbol-actions";
import { SymbolImageError, toSymbolImage } from "./symbol-image";
import { LibraryIcon, LookTile, useShownSymbol, type Look } from "./symbol";
import type { SymbolSubject } from "./symbol-window";

export type SymbolActions = {
  read: typeof readSymbolAction;
  save: typeof saveSymbolAction;
};

const NO_ANSWER =
  "Der Server hat nicht geantwortet. Deine Auswahl ist noch da. Prüfe die Verbindung und versuche es erneut.";

const COLOR_NAMES = [
  "Rot",
  "Orange",
  "Ocker",
  "Gelb",
  "Hellgrün",
  "Grün",
  "Smaragdgrün",
  "Türkis",
  "Petrol",
  "Hellblau",
  "Blau",
  "Dunkelblau",
  "Indigo",
  "Violett",
  "Lila",
  "Pink",
  "Weinrot",
  "Braun",
  "Grau",
  "Anthrazit",
];
const FIRST_COLOR = "#4a7fe0";

const labelOf = (words: string) => {
  const [first = ""] = words.split(" ");
  return first[0]!.toUpperCase() + first.slice(1);
};
const LABELS = new Map(
  SYMBOL_LIBRARY.flatMap(({ symbols }) =>
    symbols.map(([name, words]) => [name, labelOf(words)] as const),
  ),
);

/** What is chosen in the window, stored or not. */
type Draft = {
  icon: string | null;
  color: string | null;
  showsImage: boolean;
  /** The stored image, as long as it is not removed. */
  hasStored: boolean;
  /** Made ready in this browser, takes the place of the stored one. */
  own: { blob: Blob; url: string } | null;
};

const draftOf = (state: SymbolState, color: string | null): Draft => ({
  icon: state.icon,
  color,
  showsImage: state.showsImage,
  hasStored: state.image !== null,
  own: null,
});

const pictureOf = (draft: Draft, state: SymbolState) =>
  draft.own?.url ??
  (draft.hasStored && state.image ? symbolImagePath(state.image.id) : null);

const lookOf = (draft: Draft, state: SymbolState): Look => ({
  icon: draft.icon,
  color: draft.color,
  image: draft.showsImage ? pictureOf(draft, state) : null,
});

/** What differs from what is stored; null when nothing does. */
function wantedOf(draft: Draft, before: Draft): WantedSymbol | null {
  const showsImage =
    draft.showsImage && (draft.own !== null || draft.hasStored);
  const wanted: WantedSymbol = {
    ...(draft.icon !== before.icon && { icon: draft.icon }),
    ...(draft.color !== before.color && { color: draft.color }),
    ...(!draft.own && before.hasStored && !draft.hasStored
      ? { removesImage: true }
      : // A new image shows by itself.
        showsImage !== (before.showsImage || draft.own !== null) && {
          showsImage,
        }),
  };
  return draft.own || Object.keys(wanted).length > 0 ? wanted : null;
}

function describe({ icon, color, image }: Look): string {
  if (image) return "Bild";
  const at = SYMBOL_COLORS.findIndex((one) => one === color);
  return [
    icon ? `Symbol ${LABELS.get(icon) ?? icon}` : "ohne Symbol",
    color ? `Farbe ${COLOR_NAMES[at] ?? color}` : "ohne Farbe",
  ].join(", ");
}

const TABS = [
  { id: "icon", name: "Symbol" },
  { id: "color", name: "Farbe" },
  { id: "image", name: "Bild" },
] as const;
type Tab = (typeof TABS)[number]["id"];

function Tabs({
  id,
  tab,
  onTab,
}: {
  id: string;
  tab: Tab;
  onTab: (tab: Tab) => void;
}) {
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const at = TABS.findIndex((one) => one.id === tab);
    const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: 2 }[
      event.key
    ];
    if (next === undefined) return;
    event.preventDefault();
    const { id: to } = TABS[(next + TABS.length) % TABS.length]!;
    onTab(to);
    document.getElementById(`${id}-${to}`)?.focus();
  }
  return (
    <div
      role="tablist"
      aria-label="Art des Zeichens"
      onKeyDown={onKeyDown}
      className="bg-active rounded-control flex p-0.5"
    >
      {TABS.map(({ id: one, name }) => (
        <button
          key={one}
          id={`${id}-${one}`}
          type="button"
          role="tab"
          aria-selected={one === tab}
          aria-controls={`${id}-panel`}
          tabIndex={one === tab ? 0 : -1}
          data-symbol-tab={one === tab ? "" : undefined}
          onClick={() => onTab(one)}
          className="text-muted aria-selected:bg-bg aria-selected:text-fg aria-selected:ring-control min-h-target flex-1 rounded-[0.375rem] px-1 text-sm aria-selected:font-semibold aria-selected:ring-1"
        >
          {name}
        </button>
      ))}
    </div>
  );
}

/** Covers its box, so that the whole of it can be clicked and scrolls into view with the focus. */
const COVER =
  "absolute inset-0 size-full min-h-0! min-w-0! cursor-pointer appearance-none";

/** The choice of nothing. It stays when it is used, and with it the focus. */
const NOTHING = "self-start aria-pressed:bg-active aria-pressed:text-fg";

export function IconPanel({
  draft,
  isKept,
  onChoose,
}: {
  draft: Pick<Draft, "icon" | "showsImage">;
  /** There is an image that the choice of an icon only hides. */
  isKept: boolean;
  onChoose: (icon: string | null) => void;
}) {
  const [query, setQuery] = useState("");
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const groups = SYMBOL_LIBRARY.flatMap(({ group, symbols }) => {
    const found = symbols.filter(([name, words]) => {
      const text = `${name} ${words} ${group.toLowerCase()}`;
      return terms.every((term) => text.includes(term));
    });
    return found.length > 0 ? [{ group, found }] : [];
  });
  const count = groups.reduce((sum, { found }) => sum + found.length, 0);
  const checked = draft.showsImage ? null : draft.icon;
  return (
    <>
      <input
        type="search"
        aria-label="Symbol suchen"
        placeholder="Suchen, zum Beispiel Lieferung"
        autoComplete="off"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        className={controlClass}
      />
      <p role="status" className="sr-only">
        {terms.length > 0 && (count === 1 ? "1 Symbol" : `${count} Symbole`)}
      </p>
      {isKept && !draft.showsImage && (
        <p className="text-muted text-sm">
          Das Bild bleibt im Reiter „Bild“ hinterlegt.
        </p>
      )}
      <div
        role="radiogroup"
        aria-label="Symbole"
        className="h-[min(18.75rem,32dvh)] min-h-40 overflow-y-auto overscroll-contain pr-1"
      >
        {groups.map(({ group, found }) => (
          <div key={group} role="group" aria-label={group}>
            <p aria-hidden="true" className="text-faint pt-3 pb-1 text-xs">
              {group}
            </p>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(2.75rem,1fr))] gap-0.5">
              {found.map(([name]) => (
                <label
                  key={name}
                  title={LABELS.get(name)}
                  className="text-muted hover:bg-hover hover:text-fg has-checked:bg-accent-soft has-checked:text-accent has-checked:ring-accent relative flex h-11 items-center justify-center rounded-lg has-checked:ring-2 has-checked:ring-inset"
                >
                  <input
                    type="radio"
                    name="symbol"
                    aria-label={LABELS.get(name)}
                    value={name}
                    checked={name === checked}
                    onChange={() => onChoose(name)}
                    className={`${COVER} rounded-lg`}
                  />
                  <LibraryIcon
                    name={name}
                    className="pointer-events-none size-5"
                  />
                </label>
              ))}
            </div>
          </div>
        ))}
        {count === 0 && (
          <p className="text-muted py-3 text-sm">
            Kein Symbol gefunden. Versuche ein anderes Wort.
          </p>
        )}
      </div>
      <Button
        look="quiet"
        aria-pressed={draft.icon === null}
        className={NOTHING}
        onClick={() => onChoose(null)}
      >
        Ohne Symbol
      </Button>
    </>
  );
}

function ColorPanel({
  draft,
  onChoose,
}: {
  draft: Draft;
  onChoose: (color: string | null) => void;
}) {
  const { color } = draft;
  const isOwn =
    color !== null && !SYMBOL_COLORS.some((offered) => offered === color);
  return (
    <>
      <div
        role="radiogroup"
        aria-label="Farben"
        className="grid grid-cols-5 gap-2 sm:grid-cols-10"
      >
        {SYMBOL_COLORS.map((offered, at) => (
          <label
            key={offered}
            title={COLOR_NAMES[at]}
            className="has-checked:outline-fg border-control relative flex min-h-9 items-center justify-center rounded-lg border has-checked:outline-2 has-checked:outline-offset-2 pointer-coarse:min-h-11"
            style={{ background: offered }}
          >
            <input
              type="radio"
              name="color"
              aria-label={COLOR_NAMES[at]}
              value={offered}
              checked={offered === color}
              onChange={() => onChoose(offered)}
              className={`${COVER} rounded-lg`}
            />
            {offered === color && (
              <span className="bg-bg text-fg pointer-events-none flex rounded-full p-0.5">
                <Icon name="check" className="size-3.5" />
              </span>
            )}
          </label>
        ))}
      </div>
      <label className="min-h-target flex items-center justify-between gap-3 text-sm">
        <span>
          Eigene Farbe
          {isOwn && <span className="text-muted"> ({color}, gewählt)</span>}
        </span>
        <input
          type="color"
          value={color ?? FIRST_COLOR}
          onChange={(event) => onChoose(event.target.value.toLowerCase())}
          className="border-control rounded-control h-9 w-16 shrink-0 cursor-pointer border bg-transparent p-1 pointer-coarse:h-11"
        />
      </label>
      {draft.showsImage && (
        <p className="text-muted text-sm">
          Solange das Bild gezeigt wird, ist die Farbe daran nicht zu sehen.
        </p>
      )}
      <Button
        look="quiet"
        aria-pressed={color === null}
        className={NOTHING}
        onClick={() => onChoose(null)}
      >
        Ohne Farbe
      </Button>
    </>
  );
}

function ImagePanel({
  subject,
  draft,
  picture,
  onFile,
  onShow,
  onRemove,
}: {
  subject: SymbolSubject;
  draft: Draft;
  picture: string | null;
  onFile: (file: File) => void;
  onShow: () => void;
  onRemove: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [isOver, setOver] = useState(false);
  return (
    <div
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        // The page below takes files as well.
        event.stopPropagation();
        setOver(false);
        const file = event.dataTransfer.files[0];
        if (file) onFile(file);
      }}
      className={`rounded-box border border-dashed p-4 ${isOver ? "border-accent bg-accent-soft" : "border-control"}`}
    >
      <div className="flex flex-wrap items-center gap-4">
        <span className={picture && !draft.showsImage ? "opacity-50" : ""}>
          {picture ? (
            <LookTile
              kind={subject.kind}
              name={subject.name}
              look={{ icon: null, color: null, image: picture }}
              size="preview"
            />
          ) : (
            <span className="bg-raise text-faint flex aspect-square w-28 max-w-full items-center justify-center rounded-[1.625rem]">
              <Icon name="image" className="size-7" />
            </span>
          )}
        </span>
        <div className="flex min-w-0 flex-1 basis-40 flex-col items-start gap-2">
          {picture && !draft.showsImage && (
            <Button look="primary" onClick={onShow}>
              Dieses Bild verwenden
            </Button>
          )}
          <Button icon="upload" onClick={() => input.current!.click()}>
            {picture ? "Anderes Bild" : "Bild wählen"}
          </Button>
          <input
            ref={input}
            type="file"
            accept="image/*"
            hidden
            aria-label="Bild wählen"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) onFile(file);
              // The same file can be chosen again.
              event.target.value = "";
            }}
          />
          {picture && (
            <Button look="quiet" icon="trash" onClick={onRemove}>
              Bild entfernen
            </Button>
          )}
        </div>
      </div>
      <p className="text-muted pt-3 text-sm">
        {picture && !draft.showsImage
          ? "Dieses Bild ist hinterlegt und wird gerade nicht gezeigt."
          : "Zum Beispiel ein Logo. Wähle ein Bild oder ziehe es hierher. Es erscheint vollständig auf einer quadratischen Fläche."}
      </p>
    </div>
  );
}

function Preview({
  subject,
  before,
  now,
  isChanged,
}: {
  subject: SymbolSubject;
  before: Look;
  now: Look;
  isChanged: boolean;
}) {
  const figure = (look: Look, caption: string) => (
    <figure className="flex flex-col items-center gap-1">
      <LookTile
        kind={subject.kind}
        name={subject.name}
        look={look}
        size="large"
      />
      <figcaption className="text-muted text-xs">
        {caption}
        <span className="sr-only">: {describe(look)}</span>
      </figcaption>
    </figure>
  );
  return (
    <div
      aria-live="polite"
      className="text-faint flex min-h-19 flex-wrap items-center gap-4"
    >
      {isChanged ? (
        <>
          {figure(before, "Bisher")}
          <Icon name="forward" />
          {figure(now, "Neu")}
        </>
      ) : (
        figure(before, "Aktuell")
      )}
    </div>
  );
}

const waitsFor = (state: SymbolState | null) =>
  state?.pendingImage?.state === "pending";

/**
 * Chooses the symbol of a place, page or workspace. Everything in it is a preview until it is taken
 * over, so that a wrong click costs nobody an image.
 */
export function SymbolSheet({
  subject,
  actions,
  onSaved,
  onClose,
}: {
  subject: SymbolSubject;
  actions: SymbolActions;
  onSaved: () => void;
  onClose: () => void;
}) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const { kind, id: targetId, name } = subject;
  const palette = useShownSymbol(targetId)?.paletteColor;
  /** What is stored, as it was last read. Null: it is gone. */
  const [state, setState] = useState<SymbolState | null>();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [tab, setTab] = useState<Tab>("icon");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<"image" | "saving" | null>(null);
  /** Stored, and only the scan is missing. */
  const [isWaiting, setWaiting] = useState(false);

  const colorOf = (one: SymbolState) =>
    one.color ?? (palette ? PALETTE[palette] : null);

  const { read } = actions;
  useEffect(() => {
    let isGone = false;
    read({ kind, id: targetId }).then(
      (found) => {
        if (isGone) return;
        setState(found);
        if (found?.showsImage) setTab("image");
      },
      () => isGone || setError(NO_ANSWER),
    );
    return () => void (isGone = true);
  }, [read, kind, targetId]);

  const isLoaded = !!state;
  useEffect(() => {
    if (!isLoaded) return;
    // The dialog has it as long as there is nothing else in it.
    if (document.activeElement?.localName !== "dialog") return;
    document.querySelector<HTMLElement>("[data-symbol-tab]")?.focus();
  }, [isLoaded]);

  // Without a choice so far the window follows what is stored.
  const before = state && draftOf(state, colorOf(state));
  const now = draft ?? before;
  const wanted = before && now ? wantedOf(now, before) : null;

  const url = draft?.own?.url;
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);

  const choose = (change: Partial<Draft>) => {
    setError(undefined);
    // A file takes a moment, what is chosen meanwhile stays.
    setDraft((current) => ({ ...(current ?? before!), ...change }));
  };

  async function take(file: File) {
    setError(undefined);
    setBusy("image");
    try {
      const blob = await toSymbolImage(file);
      choose({
        own: { blob, url: URL.createObjectURL(blob) },
        showsImage: true,
      });
    } catch (failure) {
      setError(
        failure instanceof SymbolImageError
          ? failure.message
          : "Das Bild ließ sich nicht verkleinern. Wähle ein anderes.",
      );
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (busy || !state || !now || !wanted) return;
    setBusy("saving");
    setError(undefined);
    const form = new FormData();
    if (now.own) form.set("image", now.own.blob, "symbol");
    const seen = {
      icon: state.icon,
      color: state.color,
      showsImage: state.showsImage,
      imageId: state.image?.id ?? null,
      isWaiting: waitsFor(state),
    };
    const answer = await actions
      .save({ kind, id: targetId }, seen, wanted, form)
      .catch(() => null);
    setBusy(null);
    if (!answer) return setError(NO_ANSWER);
    if (answer.status === "saved") {
      onSaved();
      if (!now.own || !waitsFor(answer.symbol)) return onClose();
      setState(answer.symbol);
      setDraft(null);
      return setWaiting(true);
    }
    setError(answer.message);
    if (!answer.symbol) return;
    onSaved();
    setState(answer.symbol);
    // What was chosen stays, except an image that has arrived.
    setDraft({
      ...now,
      hasStored: answer.symbol.image !== null && now.hasStored,
      ...(answer.hasImage && { own: null }),
    });
  }

  const finding =
    state?.pendingImage?.state === "blocked" ? state.pendingImage : null;
  const picture = now && state ? pictureOf(now, state) : null;
  let content: ReactNode;
  if (state === null) {
    content = (
      <Notice tone="error">
        Das gibt es nicht mehr, oder du siehst es nicht.
      </Notice>
    );
  } else if (!state || !now || !before) {
    content = !error && <p role="status">Wird geladen…</p>;
  } else if (isWaiting) {
    content = (
      <>
        <Preview
          subject={subject}
          before={lookOf(before, state)}
          now={lookOf(before, state)}
          isChanged={false}
        />
        <div role="status" className="text-sm">
          Dein Bild ist gespeichert und wird auf Viren geprüft. Bis dahin sehen
          alle das bisherige Zeichen. Danach erscheint das Bild von selbst.
        </div>
      </>
    );
  } else {
    content = (
      <>
        <Preview
          subject={subject}
          before={lookOf(before, state)}
          now={lookOf(now, state)}
          isChanged={wanted !== null}
        />
        {finding && (
          <Notice tone="error">
            Dein letztes Bild wurde verworfen. Die Virenprüfung hat darin etwas
            gefunden: {finding.threat}
          </Notice>
        )}
        {waitsFor(state) && (
          <Notice>
            Ein Bild von dir wird noch auf Viren geprüft. Bis dahin gilt das
            bisherige Zeichen.
          </Notice>
        )}
        <Tabs id={id} tab={tab} onTab={setTab} />
        <div
          ref={panel}
          id={`${id}-panel`}
          role="tabpanel"
          tabIndex={-1}
          aria-labelledby={`${id}-${tab}`}
          className="flex min-w-0 flex-col gap-3 outline-none"
        >
          {tab === "icon" && (
            <IconPanel
              draft={now}
              isKept={picture !== null}
              onChoose={(icon) =>
                choose({ icon, ...(icon && { showsImage: false }) })
              }
            />
          )}
          {tab === "color" && (
            <ColorPanel draft={now} onChoose={(color) => choose({ color })} />
          )}
          {tab === "image" && (
            <ImagePanel
              subject={subject}
              draft={now}
              picture={picture}
              onFile={(file) => void take(file)}
              // The button in use goes with the choice.
              onShow={() => {
                panel.current!.focus();
                choose({ showsImage: true });
              }}
              onRemove={() => {
                panel.current!.focus();
                choose({ own: null, hasStored: false, showsImage: false });
              }}
            />
          )}
          {busy === "image" && <p role="status">Bild wird vorbereitet…</p>}
        </div>
      </>
    );
  }
  return (
    <Sheet
      title={`Symbol für „${name}“`}
      onClose={onClose}
      footer={
        isWaiting || !state ? undefined : (
          <>
            <Button onClick={onClose}>Abbrechen</Button>
            {/* Not disabled while it waits: that would lose the focus. */}
            <Button
              look="primary"
              disabled={!wanted}
              aria-busy={busy === "saving"}
              onClick={() => void save()}
            >
              {busy === "saving" ? "Wird gespeichert…" : "Übernehmen"}
            </Button>
          </>
        )
      }
    >
      {error && <Notice tone="error">{error}</Notice>}
      {content}
    </Sheet>
  );
}
