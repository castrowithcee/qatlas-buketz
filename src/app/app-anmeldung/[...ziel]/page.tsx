import type { Metadata } from "next";
import Link from "next/link";
import { cache } from "react";
import { SignInForm } from "@/app/anmelden/sign-in-form";
import { appDeviceMetadata, AppManifestLink } from "@/app/_ui/apps/device";
import { SignInLayout } from "@/app/_ui/apps/sign-in-layout";
import { readAppSignIn } from "@/lib/apps";
import { readAppAddress } from "@/lib/apps/address-rules";
import {
  appAddressPath,
  appSignInPicturePath,
  HOME_PATH,
  LICENSES_PATH,
} from "@/lib/auth/routes";
import { isProofAlwaysAsked } from "@/lib/auth/sign-in-protection";
import { withPublicPool } from "@/lib/db";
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
    title: look ? look.name : "Anmelden – Qatlas One",
    ...(address && look && appDeviceMetadata(address, look.name)),
  };
}

/** The sign-in in the place of an app. The proxy leads here from the address of the app, which stays as it is. */
export default async function AppSignInPage(props: Props) {
  const { address, look, to } = await readTarget(props);
  const isAlways = await withPublicPool(() => isProofAlwaysAsked(address));
  return (
    <main>
      {address && look && <AppManifestLink address={address} />}
      <SignInLayout
        look={look}
        page={look?.page ?? null}
        picture={address && appSignInPicturePath(address)}
        className="min-h-dvh"
        foot={
          <p className="text-muted flex flex-wrap items-center gap-x-3 text-[0.8125rem]">
            Anmeldung über Qatlas One
            <Link
              href={LICENSES_PATH}
              className="min-h-target inline-flex items-center underline"
            >
              Quellcode und Lizenzen
            </Link>
          </p>
        }
      >
        <SignInForm
          to={to}
          appAddress={address}
          isProofAlwaysAsked={isAlways}
        />
      </SignInLayout>
    </main>
  );
}
