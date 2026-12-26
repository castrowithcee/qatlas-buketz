import type { ReactNode } from "react";
import type { AppLook, ShownSignInPage } from "@/lib/apps";
import { PLAIN_SIGN_IN } from "@/lib/apps/format/sign-in";
import { LookTile } from "../symbol";
import { SceneImage } from "./sign-in-scene";

/**
 * The sign-in of an app around its inputs, at its address and as the preview in the editor. The inputs stand on a
 * surface of their own, so that they can be read on every background. How it is arranged follows the width of what it
 * stands in, not that of the window.
 */
export function SignInLayout({
  look,
  page,
  picture,
  className,
  children,
  foot,
}: {
  /** Null for an address that nothing is told of. */
  look: AppLook | null;
  page: ShownSignInPage | null;
  /** Where the picture comes from, if the page has one. */
  picture: string | null;
  /** How high it is at least. */
  className: string;
  /** The inputs. */
  children: ReactNode;
  foot: ReactNode;
}) {
  const { layout, background, showsSymbol, heading, text, note } =
    page ?? PLAIN_SIGN_IN;
  const isBeside = layout !== "center";
  const behind = (
    <div
      aria-hidden="true"
      data-sign-in-background={background.kind}
      className={
        isBeside
          ? `bg-ground relative overflow-hidden ${layout === "left" ? "@min-[45rem]:order-last" : ""}`
          : "bg-ground absolute inset-0 overflow-hidden"
      }
      style={look?.color ? { backgroundColor: look.color } : undefined}
    >
      <div className="absolute inset-0">
        {background.kind === "scene" && <SceneImage name={background.name} />}
        {background.kind === "file" && picture && (
          // next/image would fetch it again on the server, and it is already as small as it is needed.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={picture} alt="" className="size-full object-cover" />
        )}
      </div>
    </div>
  );
  const columns =
    layout === "left"
      ? "@min-[45rem]:grid-cols-[minmax(22.5rem,5fr)_7fr]"
      : "@min-[45rem]:grid-cols-[7fr_minmax(22.5rem,5fr)]";
  return (
    <div className={`@container grid ${className}`}>
      <div
        data-sign-in-layout={layout}
        className={
          isBeside
            ? `bg-surface grid min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[10rem_1fr] @min-[45rem]:grid-rows-1 ${columns}`
            : "relative grid min-w-0 grid-cols-[minmax(0,1fr)] place-items-center p-6"
        }
      >
        {behind}
        <div
          className={`text-fg flex w-full max-w-[23.75rem] min-w-0 flex-col gap-3.5 px-5 py-6 @min-[45rem]:p-8 ${
            isBeside
              ? "mx-auto @min-[45rem]:my-auto"
              : "bg-surface relative rounded-2xl shadow-lg"
          }`}
        >
          {look && showsSymbol && (
            <LookTile
              kind="base"
              name={look.name}
              look={{ icon: look.icon, color: look.color, image: null }}
              size="large"
              fallback="appWindow"
            />
          )}
          <h1 className="text-2xl leading-8 font-semibold text-balance wrap-anywhere hyphens-auto">
            {heading?.trim() || (look ? look.name : "Anmelden")}
          </h1>
          {text?.trim() && (
            <p className="text-[0.9375rem] wrap-anywhere whitespace-pre-line">
              {text}
            </p>
          )}
          {children}
          {note?.trim() && (
            <p className="text-muted text-sm wrap-anywhere whitespace-pre-line">
              {note}
            </p>
          )}
          {foot}
        </div>
      </div>
    </div>
  );
}
