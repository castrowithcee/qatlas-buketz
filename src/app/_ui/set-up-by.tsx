import { Actor } from "./actor";

/** That an agent, not the person, set up a webhook or a rule. */
export function SetUpBy({
  tokenName,
  account,
}: {
  tokenName: string | null;
  account: { id: string; name: string };
}) {
  return (
    <p>
      <Actor
        actor={{ type: "agent", tokenName, account }}
        prefix="Eingerichtet von "
      />
    </p>
  );
}
