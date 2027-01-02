import { collectEndpoints } from "../registry";
import { plattformEndpoints } from "./plattform";
import { zugriffEndpoints } from "./zugriff";
import { zugriffsuebersichtEndpoints } from "./zugriffsuebersicht";
import { rollenEndpoints } from "./rollen";
import { katalogeEndpoints } from "./kataloge";
import { aufgabenEndpoints } from "./aufgaben";
import { zeitplanEndpoints } from "./zeitplan";
import { felderEndpoints } from "./felder";
import { projektwissenEndpoints } from "./projektwissen";
import { kalenderEndpoints } from "./kalender";
import { geteilteSeitenEndpoints } from "./geteilte-seiten";
import { sucheEndpoints } from "./suche";
import { agentenarbeitEndpoints } from "./agentenarbeit";
import { syncEndpoints } from "./sync";
import { uebernahmeEndpoints } from "./uebernahme";
import { seitenimportEndpoints } from "./seitenimport";
import { betriebEndpoints } from "./betrieb";
import { dateienEndpoints } from "./dateien";
import { dateiablageEndpoints } from "./dateiablage";
import { dateiaufraeumenEndpoints } from "./dateiaufraeumen";
import { dateipapierkorbEndpoints } from "./dateipapierkorb";
import { ortspapierkorbEndpoints } from "./ortspapierkorb";
import { ansichtenEndpoints } from "./ansichten";
import { automatisierungEndpoints } from "./automatisierung";
import { zusammenarbeitEndpoints } from "./zusammenarbeit";
import { verweiseEndpoints } from "./verweise";
import { basesEndpoints } from "./bases";
import { boardInhaltEndpoints } from "./board-inhalt";
import { boardsEndpoints } from "./boards";
import { chatEndpoints } from "./chat";
import { chatInboxEndpoints } from "./chat-inbox";
import { persoenlichEndpoints } from "./persoenlich";
import { symboleEndpoints } from "./symbole";
import { uebergabeEndpoints } from "./uebergabe";
import { protokollEndpoints } from "./protokoll";
import { peopleEndpoints } from "./people";
import { templatesEndpoints } from "./templates";
import { workflowsEndpoints } from "./workflows";

/** Every area is registered already: a new endpoint only changes the file of its area. */
export const endpoints = collectEndpoints([
  plattformEndpoints,
  zugriffEndpoints,
  zugriffsuebersichtEndpoints,
  rollenEndpoints,
  katalogeEndpoints,
  aufgabenEndpoints,
  zeitplanEndpoints,
  felderEndpoints,
  projektwissenEndpoints,
  kalenderEndpoints,
  geteilteSeitenEndpoints,
  sucheEndpoints,
  agentenarbeitEndpoints,
  syncEndpoints,
  uebernahmeEndpoints,
  seitenimportEndpoints,
  betriebEndpoints,
  dateienEndpoints,
  dateiablageEndpoints,
  dateipapierkorbEndpoints,
  dateiaufraeumenEndpoints,
  ortspapierkorbEndpoints,
  ansichtenEndpoints,
  automatisierungEndpoints,
  zusammenarbeitEndpoints,
  verweiseEndpoints,
  basesEndpoints,
  boardsEndpoints,
  boardInhaltEndpoints,
  chatEndpoints,
  chatInboxEndpoints,
  persoenlichEndpoints,
  symboleEndpoints,
  uebergabeEndpoints,
  protokollEndpoints,
  peopleEndpoints,
  templatesEndpoints,
  workflowsEndpoints,
]);
