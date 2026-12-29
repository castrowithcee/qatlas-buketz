import { Avatar } from "./actor";
import { Icon } from "./icons";

/** A person or group in a list of who has access: its sign, on wider screens, and its name with lines below. */
export function AccessLabel({
  kind,
  id,
  name,
  details,
  agent = false,
}: {
  kind: "user" | "group";
  id: string;
  name: string;
  details: string[];
  /** An agent of the workspace. */
  agent?: boolean;
}) {
  return (
    <>
      {kind === "group" ? (
        <span className="bg-raise text-muted inline-flex size-[1.375rem] shrink-0 items-center justify-center rounded-full max-md:hidden">
          <Icon name="users" className="size-3.5" />
        </span>
      ) : (
        <span className="flex max-md:hidden">
          <Avatar name={name} id={id} agent={agent} />
        </span>
      )}
      <span className="flex min-w-0 flex-1 basis-28 flex-col">
        <span className="font-semibold wrap-anywhere">{name}</span>
        {details.map((line, index) => (
          <span
            key={index}
            className="text-muted text-[0.8125rem] leading-[1.125rem] wrap-anywhere"
          >
            {line}
          </span>
        ))}
      </span>
    </>
  );
}
