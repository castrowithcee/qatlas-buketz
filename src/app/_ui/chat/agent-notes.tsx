import Link from "next/link";
import { use } from "react";
import { API_TOKENS_PATH, workspaceAgentsPath } from "@/lib/auth/routes";
import { useRunningAgents } from "./agent-state";
import type { ChatChannel } from "./api";
import { ManagesAgents } from "./chat-frame";
import type { RunningAgents } from "./running";

/** Above the field of a conversation with an agent: whether it runs, and what is to be known of writing to it. */
export function AgentNotes({
  workspaceId,
  agent,
  running,
}: {
  workspaceId: string;
  agent: NonNullable<ChatChannel["agent"]>;
  running: RunningAgents;
}) {
  const isRunning = useRunningAgents(running).has(agent.id);
  const managesAgents = use(ManagesAgents);
  const tokens = !agent.workspaceAgent
    ? API_TOKENS_PATH
    : managesAgents
      ? workspaceAgentsPath(workspaceId)
      : null;
  return (
    <div className="text-muted mx-3 mb-1.5 flex flex-col gap-0.5 text-sm md:mx-[1.375rem]">
      {agent.reachable ? (
        <p role="status">
          {isRunning
            ? `${agent.name} läuft gerade und antwortet`
            : `${agent.name} läuft gerade nicht und liest deine Nachricht beim nächsten Start.`}
        </p>
      ) : (
        <p>
          Sein Token darf den Chat nicht lesen.
          {tokens && (
            <>
              {" "}
              <Link href={tokens} className="underline">
                Zu den Tokens
              </Link>
            </>
          )}
        </p>
      )}
      {agent.workspaceAgent && (
        <p>Mitlesen kann, wer ein Token dieses Agents hat.</p>
      )}
    </div>
  );
}

const listed = new Intl.ListFormat("de-DE");

/** Below the text of a new message that mentions agents which do not run. */
export function AsleepLine({
  agents,
  running,
}: {
  agents: { id: string; name: string }[];
  running: RunningAgents;
}) {
  const awake = useRunningAgents(running);
  const asleep = agents.filter(({ id }) => !awake.has(id));
  const names = listed.format(asleep.map(({ name }) => name));
  return (
    <p
      role="status"
      className="text-muted basis-full px-1.5 text-sm empty:sr-only"
    >
      {asleep.length === 1
        ? `${names} läuft gerade nicht und liest das beim nächsten Start.`
        : asleep.length > 1
          ? `${names} laufen gerade nicht und lesen das beim nächsten Start.`
          : ""}
    </p>
  );
}
