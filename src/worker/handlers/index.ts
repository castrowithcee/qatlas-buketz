import { collectHandlers } from "../registry";
import { plattformHandlers } from "./plattform";
import { zugriffHandlers } from "./zugriff";
import { katalogeHandlers } from "./kataloge";
import { aufgabenHandlers } from "./aufgaben";
import { felderHandlers } from "./felder";
import { projektwissenHandlers } from "./projektwissen";
import { sucheHandlers } from "./suche";
import { agentenarbeitHandlers } from "./agentenarbeit";
import { syncHandlers } from "./sync";
import { uebernahmeHandlers } from "./uebernahme";
import { basesHandlers } from "./bases";
import { betriebHandlers } from "./betrieb";
import { dateienHandlers } from "./dateien";
import { boardsHandlers } from "./boards";
import { chatHandlers } from "./chat";
import { automatisierungHandlers } from "./automatisierung";
import { zusammenarbeitHandlers } from "./zusammenarbeit";
import { kalenderHandlers } from "./kalender";

/** Every area is registered already: a new job type only changes the file of its area. */
export const handlers = collectHandlers([
  plattformHandlers,
  zugriffHandlers,
  katalogeHandlers,
  aufgabenHandlers,
  felderHandlers,
  projektwissenHandlers,
  sucheHandlers,
  agentenarbeitHandlers,
  syncHandlers,
  uebernahmeHandlers,
  betriebHandlers,
  dateienHandlers,
  boardsHandlers,
  chatHandlers,
  automatisierungHandlers,
  zusammenarbeitHandlers,
  basesHandlers,
  kalenderHandlers,
]);
