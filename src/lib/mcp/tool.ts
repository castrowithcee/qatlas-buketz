import type { z } from "zod";
import type { Output } from "./answer";
import type { Api } from "./api";

export type Tool = {
  name: string;
  title: string;
  description: string;
  /**
   * read: changes nothing and calls GET alone. write and destructive take an idempotency key, which goes with every
   * change of the call, so such a tool sends one write request. destructive: something is gone or overwritten afterwards.
   */
  effect: "read" | "write" | "destructive";
  /** Only for whoever has a level in the chat: read for what reads, write for what changes something. */
  inChat?: true;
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
