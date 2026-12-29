import { answerMcp } from "@/lib/mcp/route";

export const dynamic = "force-dynamic";

const handler = (request: Request) => answerMcp(request);

export { handler as DELETE, handler as GET, handler as POST };
