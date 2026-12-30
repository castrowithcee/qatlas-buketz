import { actorLabel } from "@/lib/tasks/actor-label";
import type { ChatMessage, ChatParticipant } from "./api";

/** Whether the account wrote it in person. What its agent wrote is as good as from somebody else. */
export const isWrittenBy = (
  { type, account }: ChatMessage["author"],
  accountId: string,
): boolean => type === "account" && account?.id === accountId;

export const participantName = ({ name, agent }: ChatParticipant): string =>
  agent ? actorLabel({ type: "agent", tokenName: agent.tokenName }) : name;
