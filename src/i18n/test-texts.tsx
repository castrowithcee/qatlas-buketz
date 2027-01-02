import { render, type RenderOptions } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement, ReactNode } from "react";
import connections from "@/i18n/messages/de/connections.json";
import frame from "@/i18n/messages/de/frame.json";

/** The German texts of the frame and the connections, for tests of components that show them. */
export const WithFrameTexts = ({ children }: { children: ReactNode }) => (
  <NextIntlClientProvider locale="de" messages={{ frame, connections }}>
    {children}
  </NextIntlClientProvider>
);

/** `render` of Testing Library with these texts around. */
export const renderWithTexts = (ui: ReactElement, options?: RenderOptions) =>
  render(ui, { wrapper: WithFrameTexts, ...options });
