import type { OFFERED_CALLOUT_KINDS } from "@/lib/pages/format/types";
import type { IconName } from "../icons";

/** The same shapes as the icons of the callouts in `globals.css`. */
export const CALLOUT_ICONS: Record<
  (typeof OFFERED_CALLOUT_KINDS)[number],
  IconName
> = {
  note: "info",
  success: "circleCheck",
  warning: "warning",
  danger: "octagonAlert",
};
