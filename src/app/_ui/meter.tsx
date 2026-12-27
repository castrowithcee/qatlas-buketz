/** How full a storage is, of what is used and what is free. Nothing where free space is unknown. */
export function Meter({
  used,
  free,
  className = "",
}: {
  used: number;
  free: number | null;
  className?: string;
}) {
  if (free === null || used + free === 0) return null;
  const percent = Math.round((used / (used + free)) * 100);
  return (
    <div
      role="meter"
      aria-label="Belegung"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={`${percent} Prozent belegt`}
      className={`bg-active h-2 overflow-hidden rounded-full ${className}`}
    >
      <div className="bg-accent h-full" style={{ width: `${percent}%` }} />
    </div>
  );
}
