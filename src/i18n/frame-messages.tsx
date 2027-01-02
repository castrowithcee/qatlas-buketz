import { NextIntlClientProvider } from "next-intl";
import { loadMessages } from "./messages";
import { requestLocale } from "./request-locale";

/** Gives the browser the texts of the frame and the navigation, and no others. */
export async function FrameMessages({
  children,
}: {
  children: React.ReactNode;
}) {
  const locale = await requestLocale();
  return (
    <NextIntlClientProvider
      locale={locale}
      messages={await loadMessages(locale, ["frame"])}
    >
      {children}
    </NextIntlClientProvider>
  );
}
