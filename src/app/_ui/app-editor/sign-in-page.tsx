import Link from "next/link";
import { useRef, useState } from "react";
import type { AppEditor } from "@/lib/apps";
import {
  MAX_SIGN_IN_HEADING,
  MAX_SIGN_IN_PICTURE_BYTES,
  MAX_SIGN_IN_TEXT,
  PLAIN_SIGN_IN,
  SIGN_IN_SCENES,
  type AppDocument,
  type AppSignInPage,
  type SignInScene,
} from "@/lib/apps/format";
import { fileContentPath } from "@/lib/auth/routes";
import { SignInLayout } from "../apps/sign-in-layout";
import { SceneImage } from "../apps/sign-in-scene";
import { Button } from "../button";
import { Check, controlClass } from "../choice";
import { Icon } from "../icons";
import { SymbolImageError, toSignInPicture } from "../symbol-image";
import {
  placeFilesUrl,
  removeUpload,
  startUpload,
  useUploads,
} from "../uploads/uploads";
import { Problems, TextInput } from "./inputs";
import { withValue } from "./pages";

/** In the address of the editor, where otherwise the id of a page stands. */
export const SIGN_IN_ID = "anmeldung";

export const changeSignIn = (
  document: AppDocument,
  change: (page: AppSignInPage) => AppSignInPage,
): AppDocument => ({
  ...document,
  signIn: change(document.signIn ?? PLAIN_SIGN_IN),
});

export function SignInEntry({
  href,
  isOpen,
  onOpen,
}: {
  href: string;
  isOpen: boolean;
  onOpen: () => void;
}) {
  return (
    <nav aria-label="Anmeldung">
      <Link
        href={href}
        prefetch={false}
        aria-current={isOpen ? "page" : undefined}
        onNavigate={(event) => {
          event.preventDefault();
          onOpen();
        }}
        className="text-muted hover:bg-hover hover:text-fg aria-[current]:bg-active aria-[current]:text-fg rounded-control flex min-h-9 items-center gap-2 px-2 text-sm aria-[current]:font-semibold pointer-coarse:min-h-11"
      >
        <Icon name="lock" />
        Anmeldeseite
      </Link>
    </nav>
  );
}

/** As strangers will see it, but for the inputs, which nobody can use here and no password manager may fill. */
export function SignInPreview({
  app,
  page,
  hasPicture,
}: {
  app: Pick<AppEditor["app"], "name" | "icon" | "color">;
  page: AppSignInPage | undefined;
  /** False when the file behind it cannot be shown. */
  hasPicture: boolean;
}) {
  const background = page?.background;
  return (
    <section
      aria-label="Vorschau der Anmeldeseite"
      className="border-line rounded-content overflow-hidden border"
    >
      <div inert>
        <SignInLayout
          look={app}
          page={page ?? null}
          picture={
            background?.kind === "file" && hasPicture
              ? `${fileContentPath(background.fileId)}?disposition=inline`
              : null
          }
          className="min-h-[40rem]"
          foot={
            <p className="text-muted text-[0.8125rem]">
              Anmeldung über Qatlas One
            </p>
          }
        >
          {["E-Mail", "Passwort"].map((label) => (
            <div key={label} className="flex flex-col gap-1 text-sm">
              {label}
              <span className={controlClass} />
            </div>
          ))}
          <Button look="primary">Anmelden</Button>
          <span className="text-sm underline">Passwort vergessen?</span>
        </SignInLayout>
      </div>
    </section>
  );
}

const LAYOUTS: { id: AppSignInPage["layout"]; label: string }[] = [
  { id: "left", label: "Links" },
  { id: "center", label: "Mitte" },
  { id: "right", label: "Rechts" },
];
const SCENE_NAMES: Record<SignInScene, string> = {
  vineyard: "Weinberg",
  cellar: "Keller",
  dawn: "Morgenlicht",
};
const TILE =
  "border-control rounded-control aria-pressed:outline-accent flex h-10 min-w-0 items-center justify-center overflow-hidden border aria-pressed:outline-2 aria-pressed:outline-offset-2 disabled:opacity-60 pointer-coarse:h-11";

const SEEN: Record<AppEditor["app"]["signIn"], string> = {
  shown:
    "Alle, die die Adresse der App kennen, sehen diese Seite, sobald sie veröffentlicht ist. Abschalten lässt sie sich unter „Zugang“.",
  off: "Unter „Zugang“ ist abgeschaltet, dass Fremde die App erkennen. Sie sehen deshalb weder Bild noch Texte, sondern die gewöhnliche Anmeldung.",
  personal:
    "Die App liegt über einer persönlichen Base. Fremde sehen deshalb weder Bild noch Texte, sondern die gewöhnliche Anmeldung.",
};

export function SignInSettings({
  baseId,
  appId,
  color,
  seen,
  page = PLAIN_SIGN_IN,
  problems,
  isReadOnly,
  onChange,
}: {
  baseId: string;
  appId: string;
  color: string | null;
  seen: AppEditor["app"]["signIn"];
  page: AppSignInPage | undefined;
  problems: string[];
  isReadOnly: boolean;
  onChange: (
    change: (page: AppSignInPage) => AppSignInPage,
    gesture?: string,
  ) => void;
}) {
  const { layout, background } = page;
  const setBackground = (background: AppSignInPage["background"]) =>
    onChange((one) => ({ ...one, background }));
  const texts = [
    ["heading", "Überschrift", MAX_SIGN_IN_HEADING],
    ["text", "Text darunter", MAX_SIGN_IN_TEXT],
    ["note", "Hinweis am Ende", MAX_SIGN_IN_TEXT],
  ] as const;
  return (
    <>
      <h2 className="text-[0.8125rem] font-semibold">Anmeldeseite</h2>
      <Problems problems={problems} />
      <p className="text-muted text-xs">{SEEN[seen]}</p>
      <fieldset
        disabled={isReadOnly}
        className="flex min-w-0 flex-col gap-4 text-sm"
      >
        <div role="group" aria-label="Anordnung">
          <p aria-hidden="true" className="pb-1">
            Anordnung
          </p>
          <div className="border-control rounded-control flex gap-0.5 border p-0.5">
            {LAYOUTS.map(({ id, label }) => (
              <Button
                key={id}
                look="quiet"
                aria-pressed={layout === id}
                onClick={() => onChange((one) => ({ ...one, layout: id }))}
                className="aria-pressed:bg-active aria-pressed:text-fg flex-1 px-1! pointer-coarse:min-h-11"
              >
                {label}
              </Button>
            ))}
          </div>
        </div>
        <div role="group" aria-label="Hintergrund">
          <p aria-hidden="true" className="pb-1">
            Hintergrund
          </p>
          <div className="grid grid-cols-4 gap-2">
            {SIGN_IN_SCENES.map((name) => (
              <button
                key={name}
                type="button"
                aria-label={SCENE_NAMES[name]}
                data-tip={SCENE_NAMES[name]}
                aria-pressed={
                  background.kind === "scene" && background.name === name
                }
                onClick={() => setBackground({ kind: "scene", name })}
                className={TILE}
              >
                <SceneImage name={name} />
              </button>
            ))}
            <button
              type="button"
              aria-label="Nur Farbe"
              data-tip="Nur Farbe"
              aria-pressed={background.kind === "color"}
              onClick={() => setBackground({ kind: "color" })}
              className={`bg-ground ${TILE}`}
              style={color ? { backgroundColor: color } : undefined}
            />
          </div>
          <OwnPicture
            {...{ baseId, appId, isReadOnly }}
            isChosen={background.kind === "file"}
            onStored={(fileId) => setBackground({ kind: "file", fileId })}
          />
        </div>
        {texts.map(([key, label, maxLength]) => (
          <TextInput
            key={key}
            {...{ label, maxLength }}
            multiline={key !== "heading"}
            value={page[key] ?? ""}
            onChange={(value, visit) =>
              onChange(
                (one) => withValue(one, key, value || undefined),
                `sign-in:${key}:${visit}`,
              )
            }
          />
        ))}
        <Check
          checked={page.showsSymbol}
          onChange={({ target }) =>
            onChange((one) => ({ ...one, showsSymbol: target.checked }))
          }
        >
          Symbol der App zeigen
        </Check>
      </fieldset>
      <p className="text-muted text-xs">
        Ohne Überschrift steht dort der Name der App. Das Anmeldefeld selbst
        bleibt fest, damit die Anmeldung sicher ist.
      </p>
    </>
  );
}

/** Stores a picture among the files of the base, made as small as it is needed. */
function OwnPicture({
  baseId,
  appId,
  isChosen,
  isReadOnly,
  onStored,
}: {
  baseId: string;
  appId: string;
  isChosen: boolean;
  isReadOnly: boolean;
  onStored: (fileId: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const scope = `app-sign-in ${appId}`;
  const upload = useUploads(scope).at(-1);
  const [isReading, setReading] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const isBusy = isReading || upload?.status === "running";
  async function store(file: File) {
    if (upload) removeUpload(scope, upload.key);
    setRefused(null);
    setReading(true);
    try {
      startUpload(
        scope,
        placeFilesUrl({ kind: "base", id: baseId }),
        await toSignInPicture(file),
        ({ stored }) => stored && onStored(stored.id),
        MAX_SIGN_IN_PICTURE_BYTES,
        "Die Base gibt es nicht mehr.",
      );
    } catch (error) {
      if (!(error instanceof SymbolImageError)) throw error;
      setRefused(error.message);
    } finally {
      setReading(false);
    }
  }
  const problem =
    refused ?? (upload?.status === "failed" ? upload.message : null);
  return (
    <div className="flex flex-col gap-1 pt-2">
      <Button
        icon="upload"
        aria-pressed={isChosen}
        aria-busy={isBusy}
        disabled={isBusy || isReadOnly}
        onClick={() => input.current!.click()}
        className="aria-pressed:outline-accent aria-pressed:outline-2 aria-pressed:outline-offset-2"
      >
        {isBusy ? "Wird hochgeladen" : "Eigenes Bild"}
      </Button>
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        aria-label="Eigenes Bild wählen"
        onChange={({ target }) => {
          const file = target.files?.[0];
          if (file) void store(file);
          // The same file can be chosen again.
          target.value = "";
        }}
      />
      {upload?.stored?.scanStatus === "pending" && isChosen && (
        <p className="text-muted text-xs">
          Das Bild wird noch auf Viren geprüft. Andere sehen es erst danach.
        </p>
      )}
      {problem && (
        <p role="alert" className="text-negative text-xs wrap-anywhere">
          {problem}
        </p>
      )}
    </div>
  );
}
