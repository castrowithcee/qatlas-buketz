import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { cookies } from "next/headers";
import { THEME_COOKIE, themeColor, themeOf } from "./_ui/theme";
import { ThemeSync } from "./_ui/theme-switch";
import "./globals.css";

const sans = localFont({
  src: "./_fonts/hanken-grotesk-variable.woff2",
  weight: "100 900",
  variable: "--font-hanken",
  fallback: ["system-ui", "sans-serif"],
});

export const metadata: Metadata = {
  title: "Buketz",
  description:
    "Mobile-first project management with custom fields, files and chat.",
  appleWebApp: { capable: true, title: "Buketz", statusBarStyle: "default" },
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
  return (
    <html
      lang="de"
      className={sans.variable}
      data-theme={theme === "system" ? undefined : theme}
    >
      <body className="min-h-dvh font-sans antialiased">
        <ThemeSync />
        {children}
      </body>
    </html>
  );
}
