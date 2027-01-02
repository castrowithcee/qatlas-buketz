import type { z } from "zod";
import type {
  ChatLevel,
  TokenArea,
  TokenLevel,
  TokenRight,
} from "@/lib/tokens/levels";
import type { Output } from "./answer";
import type { Api } from "./api";

/**
 * What a token needs for a tool: of the areas and the chat one that is named is enough, right is needed besides. Empty
 * for what every token can use. As much as the endpoints of the tool ask for, never more.
 */
export type Needs = Partial<Record<TokenArea, Exclude<TokenLevel, "none">>> & {
  chat?: Exclude<ChatLevel, "none">;
  right?: TokenRight;
};

export type Tool = {
  name: string;
  title: string;
  description: string;
  /**
   * read: changes nothing and calls GET alone. write and destructive take an idempotency key, which goes with every
   * change of the call, so such a tool sends one write request. One in front that nobody notices is a step, see Call. destructive: something is gone or overwritten afterwards.
   */
  effect: "read" | "write" | "destructive";
  needs: Needs;
  input: z.ZodObject;
  run: (api: Api, input: Record<string, unknown>) => Promise<Output>;
};

/** Checks run against the input of the tool. */
export const defineTool = <S extends z.ZodRawShape>(
  tool: Omit<Tool, "input" | "run"> & {
    input: z.ZodObject<S>;
    run: (api: Api, input: z.output<z.ZodObject<S>>) => Promise<Output>;
  },
): Tool => tool as unknown as Tool;
