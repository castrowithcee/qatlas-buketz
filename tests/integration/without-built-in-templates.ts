import { BUILT_INS } from "@/lib/templates/built-in";
import { admin, ws } from "./persoenlicher-bereich-daten";

/** Switches off what comes with the app, for tests of the templates that somebody saves. */
export const withoutBuiltInTemplates = () =>
  admin(
    `INSERT INTO app.built_in_template_off (workspace_id, template_id) VALUES
  ${BUILT_INS.map(({ id }) => `('${ws.own}', '${id}')`).join(",")};`,
  );
