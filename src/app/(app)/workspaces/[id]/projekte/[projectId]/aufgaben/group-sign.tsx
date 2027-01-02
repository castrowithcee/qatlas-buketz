import type { ReactNode } from "react";
import { OptionSign } from "@/app/_ui/option-sign";
import { Avatar } from "@/app/_ui/actor";
import { fieldOf } from "@/app/_ui/display-options";
import { Status, statusLook } from "@/app/_ui/status";
import { Sign } from "@/app/_ui/symbol";
import type { ListGroup } from "./list-data";
import type { ViewSource } from "./view-options";

/** What stands for a group or column beside its name. */
export function signOf(
  source: ViewSource,
  by: string,
  { value, name }: Pick<ListGroup, "value" | "name">,
): ReactNode {
  if (typeof value !== "string") return null;
  // A status is its own label, see labelOf.
  if (by === "status") return null;
  if (by === "projekt") {
    const color = source.projects?.find(({ id }) => id === value)?.color;
    return <Sign kind="project" id={value} color={color} />;
  }
  if (by === "agent") return <Avatar name="" agent />;
  const field = fieldOf(source.fields, by);
  const option = field?.options.find(({ id }) => id === value);
  if (option) return <OptionSign color={option.color} icon={option.icon} />;
  return by === "zustaendig" || field?.type === "person" ? (
    <Avatar name={name} id={value} />
  ) : null;
}

/** In place of the name in the heading of a group by status. */
export function labelOf(
  source: ViewSource,
  by: string,
  { value, name }: Pick<ListGroup, "value" | "name">,
): ReactNode {
  if (by !== "status" || typeof value !== "string") return undefined;
  const look = statusLook(source.statuses, value);
  return look && <Status name={name} {...look} />;
}
