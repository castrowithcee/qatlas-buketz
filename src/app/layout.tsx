import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { requestLocale } from "@/i18n/request-locale";
import { sans } from "./_ui/font";
import { THEME_COOKIE, themeColor, themeOf } from "./_ui/theme";
import { ThemeSync } from "./_ui/theme-switch";
import { Tooltips } from "./_ui/tooltips";
import "./globals.css";

export const metadata: Metadata = {
  title: "Qatlas One",
  description:
    // eslint-disable-next-line qatlas/translated-text -- link previews and search engines get the English of the product.
    "Mobile-first project management with custom fields, files and chat.",
  appleWebApp: {
    capable: true,
    title: "Qatlas One",
    statusBarStyle: "default",
  },
};

async function chosenTheme() {
  return themeOf((await cookies()).get(THEME_COOKIE)?.value);
}

export async function generateViewport(): Promise<Viewport> {
  const theme = await chosenTheme();
  return {
    width: "device-width",
    initialScale: 1,
    viewportFit: "cover",
    // Both entries also for a fixed theme, so that the client can switch back to the system.
    themeColor: (["light", "dark"] as const).map((system) => ({
      media: `(prefers-color-scheme: ${system})`,
      color: themeColor(theme, system),
    })),
  };
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const theme = await chosenTheme();
  const locale = await requestLocale();
  return (
    <html
      lang={locale}
      className={sans.variable}
      data-theme={theme === "system" ? undefined : theme}
      // focus-look.ts may have set an attribute before React takes over.
      suppressHydrationWarning
    >
      <body className="min-h-dvh font-sans antialiased">
        <ThemeSync />
        <Tooltips />
        {children}
      </body>
    </html>
  );
}
