import type { Metadata } from "next";
import Link from "next/link";
import { cache } from "react";
import { SignInForm } from "@/app/anmelden/sign-in-form";
import { appDeviceMetadata, AppManifestLink } from "@/app/_ui/apps/device";
import { LookTile } from "@/app/_ui/symbol";
import { readAppSignIn } from "@/lib/apps";
import { readAppAddress } from "@/lib/apps/address-rules";
import { appAddressPath, HOME_PATH, LICENSES_PATH } from "@/lib/auth/routes";
import { isBlockId } from "@/lib/pages/format/ids";

type Props = { params: Promise<{ ziel: string[] }> };

const readLook = cache(readAppSignIn);

/**
 * What the address is about. Without a look everything here is the same for every address, so that nobody learns whether
 * there is an app. Where the sign-in leads is made of what was read from the address, never the address itself.
 */
async function readTarget({ params }: Props) {
  const [asked, pageId] = (await params).ziel;
  const address = readAppAddress(asked);
  return {
    address,
    look: address ? await readLook(address) : null,
    to: address
      ? appAddressPath(address, isBlockId(pageId) ? pageId : null)
      : HOME_PATH,
  };
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { address, look } = await readTarget(props);
  return {
    robots: { index: false, follow: false },
    title: look ? look.name : "Anmelden – Buketz",
    ...(address && look && appDeviceMetadata(address, look.name)),
  };
}

/** The sign-in in the place of an app. The proxy leads here from the address of the app, which stays as it is. */
export default async function AppSignInPage(props: Props) {
  const { address, look, to } = await readTarget(props);
  return (
    <main
      className="bg-ground grid min-h-dvh place-items-center p-6"
      style={look?.color ? { backgroundColor: look.color } : undefined}
    >
      {address && look && <AppManifestLink address={address} />}
      <div className="bg-surface text-fg flex w-full max-w-[23.75rem] min-w-0 flex-col gap-3.5 rounded-2xl px-5 py-6 shadow-lg md:p-8">
        {look && (
          <LookTile
            kind="base"
            name={look.name}
            look={{ icon: look.icon, color: look.color, image: null }}
            size="large"
            fallback="appWindow"
          />
        )}
        <h1 className="text-2xl leading-8 font-semibold text-balance wrap-anywhere">
          {look ? look.name : "Anmelden"}
        </h1>
        <SignInForm to={to} appAddress={address} />
        <p className="text-muted flex flex-wrap items-center gap-x-3 text-[0.8125rem]">
          Anmeldung über Buketz
          <Link
            href={LICENSES_PATH}
            className="min-h-target inline-flex items-center underline"
          >
            Quellcode und Lizenzen
          </Link>
        </p>
      </div>
    </main>
  );
}
