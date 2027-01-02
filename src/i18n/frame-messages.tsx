import { NextIntlClientProvider } from "next-intl";
import { loadMessages, type MessageArea } from "./messages";
import { requestLocale } from "./request-locale";

/** Gives the browser the texts of the frame and the navigation, and those of the areas named. */
export async function FrameMessages({
  more = [],
  children,
}: {
  more?: MessageArea[];
  children: React.ReactNode;
}) {
  const locale = await requestLocale();
  return (
    <NextIntlClientProvider
      locale={locale}
      messages={await loadMessages(locale, ["frame", ...more])}
    >
      {children}
    </NextIntlClientProvider>
  );
}
