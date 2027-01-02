import type { Locale } from "./locales";
import type appearance from "./messages/de/appearance.json";
import type connections from "./messages/de/connections.json";
import type frame from "./messages/de/frame.json";

// Makes an unknown key of a text fail the typecheck.
declare module "next-intl" {
  interface AppConfig {
    Locale: Locale;
    Messages: {
      frame: typeof frame;
      appearance: typeof appearance;
      connections: typeof connections;
    };
  }
}
