import type { ReactNode } from "react";
import type { SignInScene } from "@/lib/apps/format";

/** The pictures that come with Qatlas One, drawn so that they are sharp in every size and need no request. */

const HEIGHT = 900;
/** Hills from this height down to the ground, rising and falling by the swing. */
const hill = (y: number, swing: number) =>
  `M0 ${y}C250 ${y - swing} 420 ${y + swing * 0.6} 700 ${y - swing * 0.3}S1050 ${y - swing} 1200 ${y - swing * 0.2}V${HEIGHT}H0Z`;
const barrels = [120, 320, 520, 720, 920, 1120];

const SCENES: Record<SignInScene, { sky: string; drawn: ReactNode }> = {
  vineyard: {
    sky: "#e9d9b4",
    drawn: (
      <>
        <circle cx="880" cy="230" r="90" fill="#f6efdc" />
        <path fill="#a9b36a" d={hill(430, 120)} />
        <path fill="#7d9148" d={hill(560, 90)} />
        <path fill="#55702f" d={hill(700, 80)} />
      </>
    ),
  },
  cellar: {
    sky: "#2b1d1a",
    drawn: (
      <>
        <path fill="#47302a" d="M0 480Q600 40 1200 480V0H0Z" />
        {barrels.map((x) => (
          <g key={x}>
            <circle cx={x} cy="720" r="95" fill="#6b4026" />
            <circle cx={x} cy="720" r="78" fill="#84532f" />
          </g>
        ))}
      </>
    ),
  },
  dawn: {
    sky: "#f3cfb0",
    drawn: (
      <>
        <path fill="#e6ab8f" d={hill(480, 110)} />
        <path fill="#c98582" d={hill(610, 90)} />
        <path fill="#8f6377" d={hill(740, 70)} />
      </>
    ),
  },
};

export function SceneImage({ name }: { name: SignInScene }) {
  const { sky, drawn } = SCENES[name];
  return (
    <svg
      viewBox={`0 0 1200 ${HEIGHT}`}
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      className="size-full"
    >
      <rect width="1200" height={HEIGHT} fill={sky} />
      {drawn}
    </svg>
  );
}
