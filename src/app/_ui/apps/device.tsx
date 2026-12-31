import type { Metadata } from "next";
import { appIconPath, appManifestPath } from "@/lib/auth/routes";

/** What makes an app one of its own on the home screen of a device, in place of that of Qatlas One. */

/** Without the manifest, whose link needs an attribute that Next.js does not write, see AppManifestLink. */
export const appDeviceMetadata = (address: string, name: string): Metadata => ({
  manifest: null,
  icons: {
    icon: { url: appIconPath(address, "192"), sizes: "192x192" },
    apple: { url: appIconPath(address, "180"), sizes: "180x180" },
  },
  appleWebApp: { capable: true, title: name, statusBarStyle: "default" },
});

/** Browsers ask for a manifest without cookies otherwise, and an app that hides its look would show it to nobody. */
export const AppManifestLink = ({ address }: { address: string }) => (
  <link
    rel="manifest"
    href={appManifestPath(address)}
    crossOrigin="use-credentials"
  />
);
