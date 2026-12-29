/** What somebody has to know before turning on the right to set up webhooks and rules. */
export function AutomateHint({ id }: { id: string }) {
  return (
    <p id={id} className="text-muted pl-8 text-sm">
      Webhooks und Regeln laufen weiter, auch wenn das Token widerrufen wird
      oder abläuft. Ein Webhook schickt Inhalte dauerhaft an einen fremden
      Server. Wirkt in Bereichen mit „Verwalten“.
    </p>
  );
}
