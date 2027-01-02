import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import frame from "@/i18n/messages/de/frame.json";

/** The German texts of the frame, for tests of components that show them. */
export const WithFrameTexts = ({ children }: { children: ReactNode }) => (
  <NextIntlClientProvider locale="de" messages={{ frame }}>
    {children}
  </NextIntlClientProvider>
);
