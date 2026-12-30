import { useRef, useState } from "react";
import { Avatar } from "../actor";
import { Button, type ButtonLook } from "../button";
import type { IconName } from "../icons";
import { AgentState } from "./agent-state";
import { FindPopover, FoundLook, isFocusLost } from "./find-popover";
import type { RunningAgents } from "./running";

type Choice = { id: string; name: string; workspaceAgent?: boolean };

/** A button that opens a search through agents and tells which one was chosen. */
export function AgentPicker({
  label,
  icon,
  look,
  iconOnly = false,
  running,
  find,
  onPick,
}: {
  label: string;
  icon: IconName;
  look?: ButtonLook;
  /** The label is only its accessible name. */
  iconOnly?: boolean;
  /** With it each hit tells whether it runs. */
  running?: RunningAgents;
  find: (text: string) => Promise<Choice[]>;
  onPick: (agent: Choice) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [isOpen, setOpen] = useState(false);
  /** A press on the button of an open list closes it before the click comes, which must not open it again. */
  const wasOpen = useRef(false);
  return (
    <>
      <Button
        ref={button}
        look={look}
        icon={icon}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        label={iconOnly ? label : undefined}
        className="self-start"
        onPointerDown={() => {
          wasOpen.current = isOpen;
        }}
        onClick={() => {
          setOpen(!wasOpen.current);
          wasOpen.current = false;
        }}
      >
        {!iconOnly && label}
      </Button>
      {isOpen && (
        <FindPopover
          label={label}
          placeholder="Agent suchen"
          none={{
            found: "Nichts gefunden.",
            yet: "Tippe den Namen eines Agents.",
          }}
          find={async (text) =>
            (await find(text)).map((agent) => ({
              id: agent.id,
              value: agent,
              look: (
                <FoundLook
                  sign={<Avatar name={agent.name} id={agent.id} agent />}
                  name={
                    <>
                      {agent.name}{" "}
                      {running && (
                        <AgentState running={running} id={agent.id} />
                      )}
                    </>
                  }
                  detail={
                    agent.workspaceAgent === undefined
                      ? null
                      : agent.workspaceAgent
                        ? "Agent des Workspace"
                        : "Dein Agent"
                  }
                />
              ),
            }))
          }
          onPick={onPick}
          anchor={() => button.current!.getBoundingClientRect()}
          onClose={() => {
            setOpen(false);
            if (isFocusLost()) button.current!.focus();
          }}
        />
      )}
    </>
  );
}
