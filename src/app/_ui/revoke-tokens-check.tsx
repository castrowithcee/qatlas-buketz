import { Check } from "./choice";

/** Stands with every form for a new password. */
export function RevokeTokensCheck() {
  return (
    <div className="flex flex-col">
      <Check name="revokeTokens">Auch alle Tokens widerrufen</Check>
      <p className="text-muted pl-8 text-sm">
        Agenten und Integrationen verlieren damit sofort ihren Zugang. Ohne
        diese Auswahl gelten alle Tokens weiter.
      </p>
    </div>
  );
}
