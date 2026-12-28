import type { QualityPreset } from '../engine/types';

interface StartOverlayProps {
  quality: QualityPreset;
  seed: number;
  onStart: () => void;
  onSelectQuality: (q: QualityPreset) => void;
  onNewWorld: () => void;
}

const PRESETS: { id: QualityPreset; label: string }[] = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Med' },
  { id: 'high', label: 'High' },
];

export function StartOverlay({
  quality,
  seed,
  onStart,
  onSelectQuality,
  onNewWorld,
}: StartOverlayProps) {
  return (
    <section
      aria-label="Flight Simulator Launch Screen"
      className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-5 sm:p-10"
    >
      {/* Top-left title emblem anchored in calm sky negative space */}
      <div className="pointer-events-auto max-w-md rounded-2xl border border-slate-700/70 bg-[#08101c]/82 p-5 sm:p-7 shadow-2xl">
        <svg
          viewBox="0 0 365 56"
          className="h-12 w-auto max-w-full"
          aria-label="Horizon Strike 3D"
          role="img"
        >
          <path
            d="M4 28 L26 20 L48 28 L26 26 Z"
            fill="#f59e0b"
            stroke="#fef3c7"
            strokeWidth="1.2"
          />
          <line x1="2" y1="38" x2="62" y2="38" stroke="#38bdf8" strokeWidth="2" />
          <text
            x="62"
            y="30"
            fill="#f8fafc"
            fontSize="24"
            fontWeight="800"
            letterSpacing="2"
            fontFamily="ui-sans-serif, system-ui, sans-serif"
          >
            HORIZON STRIKE
          </text>
          <text
            x="63"
            y="48"
            fill="#94a3b8"
            fontSize="11"
            fontWeight="600"
            letterSpacing="2.4"
            fontFamily="ui-monospace, SFMono-Regular, monospace"
          >
            OPEN-WORLD 3D FLIGHT SIMULATOR
          </text>
        </svg>

        <div className="mt-5 flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            data-start="true"
            onClick={onStart}
            className="inline-flex h-12 items-center justify-center rounded-xl bg-amber-500 px-6 text-sm font-bold tracking-wide text-slate-950 transition-colors hover:bg-amber-400 focus-visible:outline-2 focus-visible:outline-white whitespace-nowrap"
          >
            Launch Sortie
          </button>

          <button
            type="button"
            onClick={onNewWorld}
            className="inline-flex h-12 items-center justify-center rounded-xl border border-slate-600 bg-slate-800/90 px-4 text-xs font-semibold text-slate-200 transition-colors hover:bg-slate-700 whitespace-nowrap"
          >
            Seed #{seed}
          </button>
        </div>

        <div className="mt-4 flex items-center gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Quality
          </span>
          <div className="inline-flex rounded-lg border border-slate-700 bg-slate-900/90 p-0.5">
            {PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => onSelectQuality(p.id)}
                className={`h-8 min-w-[44px] rounded-md px-2.5 text-xs font-semibold transition-colors ${
                  quality === p.id
                    ? 'bg-sky-500 text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Flat inline control hint along bottom safe margin */}
      <p className="font-mono-tabular text-center text-[11px] font-medium tracking-wide text-slate-200 drop-shadow-[0_1px_2px_rgba(0,0,0,0.95)]">
        WASD / Arrows Pitch &amp; Roll · Q / E Rudder · Shift Afterburner · Ctrl Airbrake · Space Bomb · M Auto-Level · R Respawn · Esc Pause
      </p>
    </section>
  );
}
