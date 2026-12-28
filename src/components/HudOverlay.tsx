import {
  Compass,
  Crosshair,
  Globe,
  Pause,
  RotateCcw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { FlightInput } from '../engine/aircraft/flightPhysics';
import type { HudSnapshot, QualityPreset } from '../engine/types';

interface HudOverlayProps {
  hud: HudSnapshot;
  onSelectQuality: (q: QualityPreset) => void;
  onToggleMute: () => void;
  onToggleAutoLevel: () => void;
  onRespawn: () => void;
  onNewWorld: () => void;
  onPause: () => void;
  onDropBomb: () => void;
  onTouchControl: (key: keyof FlightInput, active: boolean) => void;
}

const PRESETS: { id: QualityPreset; label: string }[] = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Med' },
  { id: 'high', label: 'High' },
];

const COMPASS_POINTS = [
  { deg: 0, label: 'N' },
  { deg: 30, label: '03' },
  { deg: 60, label: '06' },
  { deg: 90, label: 'E' },
  { deg: 120, label: '12' },
  { deg: 150, label: '15' },
  { deg: 180, label: 'S' },
  { deg: 210, label: '21' },
  { deg: 240, label: '24' },
  { deg: 270, label: 'W' },
  { deg: 300, label: '30' },
  { deg: 330, label: '33' },
];

export function HudOverlay({
  hud,
  onSelectQuality,
  onToggleMute,
  onToggleAutoLevel,
  onRespawn,
  onNewWorld,
  onPause,
  onDropBomb,
  onTouchControl,
}: HudOverlayProps) {
  const throttlePct = Math.round(hud.throttle * 100);

  return (
    <div className="pointer-events-none fixed inset-0 z-10 flex flex-col justify-between p-2.5 sm:p-4">
      {/* Top Perimeter Clusters & Heading Compass Tape */}
      <div className="flex items-start justify-between gap-1.5 sm:gap-2">
        {/* Top-Left Flight Telemetry Cluster */}
        <div className="flex flex-col gap-1 sm:gap-1.5 rounded-xl border border-slate-700/75 bg-[#08101c]/82 px-2.5 py-1.5 sm:px-3 sm:py-2 text-slate-100">
          <div className="flex items-baseline gap-2.5 sm:gap-4">
            <div>
              <div className="text-[9px] sm:text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                IAS KT
              </div>
              <div className="font-mono-tabular text-lg sm:text-2xl font-bold leading-none text-emerald-300">
                {hud.airspeedKt}
              </div>
            </div>
            <div>
              <div className="text-[9px] sm:text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                ALT M
              </div>
              <div className="font-mono-tabular text-lg sm:text-2xl font-bold leading-none text-sky-300">
                {hud.altitudeM}
              </div>
            </div>
            <div className="hidden sm:block">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                AGL
              </div>
              <div className="font-mono-tabular text-lg font-bold leading-none text-slate-200">
                {hud.aglM}m
              </div>
            </div>
          </div>

          {/* Throttle / Afterburner Bar */}
          <div className="flex items-center gap-1.5 sm:gap-2">
            <span className="font-mono-tabular text-[10px] font-semibold text-slate-300">
              {hud.afterburner ? 'AB' : hud.airbrake ? 'BRK' : 'THR'}
            </span>
            <div className="h-1.5 w-16 sm:w-24 overflow-hidden rounded-full bg-slate-800">
              <div
                className={`h-full transition-colors ${
                  hud.afterburner
                    ? 'bg-amber-400'
                    : hud.airbrake
                      ? 'bg-rose-400'
                      : 'bg-emerald-400'
                }`}
                style={{ width: `${throttlePct}%` }}
              />
            </div>
            <span className="font-mono-tabular text-[10px] text-slate-300">{throttlePct}%</span>
          </div>
        </div>

        {/* Top-Center Compass Tape */}
        <div className="hidden md:flex flex-col items-center rounded-xl border border-slate-700/75 bg-[#08101c]/80 px-3 py-1.5">
          <div className="font-mono-tabular text-xs font-bold text-emerald-300">
            {String(hud.headingDeg).padStart(3, '0')}°
          </div>
          <div className="relative mt-0.5 h-5 w-52 overflow-hidden">
            {COMPASS_POINTS.map((pt) => {
              let diff = pt.deg - hud.headingDeg;
              if (diff > 180) diff -= 360;
              if (diff < -180) diff += 360;
              if (Math.abs(diff) > 75) return null;
              const xPct = 50 + (diff / 75) * 48;
              return (
                <div
                  key={pt.deg}
                  className="absolute top-0 -translate-x-1/2 font-mono-tabular text-[10px] font-semibold text-slate-300"
                  style={{ left: `${xPct}%` }}
                >
                  {pt.label}
                </div>
              );
            })}
            <div className="absolute bottom-0 left-1/2 h-1.5 w-0.5 -translate-x-1/2 bg-amber-400" />
          </div>
        </div>

        {/* Top-Right Ordnance, Score & Compact Controls */}
        <div className="pointer-events-auto flex flex-col items-end gap-1 sm:gap-1.5">
          <div className="flex items-center gap-1 sm:gap-2 rounded-xl border border-slate-700/75 bg-[#08101c]/82 px-2 py-1.5 sm:px-2.5">
            <div className="flex items-baseline gap-2 sm:gap-3 pr-0.5 sm:pr-1">
              <div className="text-right">
                <div className="text-[9px] sm:text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  BOMBS
                </div>
                <div className="font-mono-tabular text-sm sm:text-lg font-bold leading-none text-amber-300">
                  {hud.bombsRemaining}/{hud.maxBombs}
                </div>
              </div>
              <div className="text-right">
                <div className="text-[9px] sm:text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  SCORE
                </div>
                <div className="font-mono-tabular text-sm sm:text-lg font-bold leading-none text-white">
                  {hud.score}
                </div>
              </div>
            </div>

            {/* Quality Preset Switcher */}
            <div className="hidden lg:inline-flex items-center rounded-lg border border-slate-700 bg-slate-900/90 p-0.5">
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  tabIndex={-1}
                  onClick={(e) => {
                    e.currentTarget.blur();
                    onSelectQuality(p.id);
                  }}
                  className={`h-8 rounded-md px-2 text-[11px] font-semibold ${
                    hud.quality === p.id
                      ? 'bg-sky-500 text-slate-950'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              tabIndex={-1}
              aria-label="Toggle Auto-Level"
              title="Auto-Level (M)"
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleAutoLevel();
              }}
              className={`hidden sm:inline-flex h-11 min-w-[44px] items-center justify-center rounded-lg border px-2 text-xs font-semibold ${
                hud.autoLevel
                  ? 'border-emerald-500/60 bg-emerald-500/20 text-emerald-300'
                  : 'border-slate-700 bg-slate-800/90 text-slate-300'
              }`}
            >
              <Compass className="h-4 w-4" />
            </button>

            <button
              type="button"
              tabIndex={-1}
              aria-label="New Seed World"
              title="Generate New World"
              onClick={(e) => {
                e.currentTarget.blur();
                onNewWorld();
              }}
              className="hidden sm:inline-flex h-11 min-w-[44px] items-center justify-center rounded-lg border border-slate-700 bg-slate-800/90 text-slate-200 hover:bg-slate-700"
            >
              <Globe className="h-4 w-4" />
            </button>

            <button
              type="button"
              tabIndex={-1}
              aria-label="Respawn Aircraft"
              title="Respawn (R)"
              onClick={(e) => {
                e.currentTarget.blur();
                onRespawn();
              }}
              className="hidden sm:inline-flex h-11 min-w-[44px] items-center justify-center rounded-lg border border-slate-700 bg-slate-800/90 text-slate-200 hover:bg-slate-700"
            >
              <RotateCcw className="h-4 w-4" />
            </button>

            <button
              type="button"
              tabIndex={-1}
              aria-label="Toggle Mute"
              title="Mute / Unmute"
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleMute();
              }}
              className="inline-flex h-11 min-w-[44px] items-center justify-center rounded-lg border border-slate-700 bg-slate-800/90 text-slate-200 hover:bg-slate-700"
            >
              {hud.muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </button>

            <button
              type="button"
              tabIndex={-1}
              aria-label="Pause Simulation"
              title="Pause (Esc)"
              onClick={(e) => {
                e.currentTarget.blur();
                onPause();
              }}
              className="inline-flex h-11 min-w-[44px] items-center justify-center rounded-lg border border-slate-700 bg-slate-800/90 text-slate-200 hover:bg-slate-700"
            >
              <Pause className="h-4 w-4" />
            </button>
          </div>

          <div className="font-mono-tabular flex items-center gap-2 rounded-md bg-[#08101c]/75 px-2 py-0.5 text-[10px] text-slate-300">
            <span>{hud.fps} FPS</span>
            <span>·</span>
            <span>{hud.targetsDestroyed} HIT</span>
            <span>·</span>
            <span>#{hud.seed}</span>
          </div>
        </div>
      </div>

      {/* Subtle Center Aircraft Bore Sight */}
      <div className="pointer-events-none fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 opacity-55">
        <svg viewBox="0 0 36 36" className="h-8 w-8">
          <line x1="6" y1="18" x2="14" y2="18" stroke="#e2e8f0" strokeWidth="1.5" />
          <line x1="22" y1="18" x2="30" y2="18" stroke="#e2e8f0" strokeWidth="1.5" />
          <line x1="18" y1="6" x2="18" y2="13" stroke="#e2e8f0" strokeWidth="1.5" />
          <circle cx="18" cy="18" r="1.6" fill="#38bdf8" />
        </svg>
      </div>

      {/* Projected 3D Ballistic CCIP Impact Reticle */}
      {hud.ccipValid && (
        <div
          className="pointer-events-none fixed -translate-x-1/2 -translate-y-1/2"
          style={{
            left: `${hud.ccipX * 100}%`,
            top: `${hud.ccipY * 100}%`,
          }}
        >
          <div className="flex flex-col items-center">
            <Crosshair className="h-6 w-6 text-emerald-300 drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]" />
            <span className="font-mono-tabular mt-0.5 rounded bg-[#08101c]/75 px-1 text-[10px] font-bold text-emerald-300">
              {hud.ccipDistM}m
            </span>
          </div>
        </div>
      )}

      {/* Bottom Warnings & Touch Controls */}
      <div className="flex flex-col items-center gap-2">
        <div className="flex flex-wrap items-center justify-center gap-2">
          {hud.groundWarning && (
            <div className="rounded-lg border border-rose-500/80 bg-rose-950/90 px-3.5 py-1 text-xs font-bold tracking-wider text-rose-200">
              PULL UP — LOW TERRAIN
            </div>
          )}
          {hud.stallWarning && (
            <div className="rounded-lg border border-amber-500/80 bg-amber-950/90 px-3.5 py-1 text-xs font-bold tracking-wider text-amber-200">
              STALL — ADD THRUST
            </div>
          )}
        </div>

        {/* Touch & Small-Viewport Flight Controls */}
        <div className="pointer-events-auto flex w-full max-w-md items-center justify-between gap-2 md:hidden">
          <div className="grid grid-cols-3 gap-1">
            <div />
            <button
              type="button"
              aria-label="Pitch Up"
              onPointerDown={() => onTouchControl('pitchUp', true)}
              onPointerUp={() => onTouchControl('pitchUp', false)}
              onPointerLeave={() => onTouchControl('pitchUp', false)}
              className="inline-flex h-11 min-w-[44px] items-center justify-center rounded-lg border border-slate-600 bg-slate-900/90 text-xs font-bold text-sky-300 active:bg-sky-500/30"
            >
              ▲
            </button>
            <div />
            <button
              type="button"
              aria-label="Roll Left"
              onPointerDown={() => onTouchControl('rollLeft', true)}
              onPointerUp={() => onTouchControl('rollLeft', false)}
              onPointerLeave={() => onTouchControl('rollLeft', false)}
              className="inline-flex h-11 min-w-[44px] items-center justify-center rounded-lg border border-slate-600 bg-slate-900/90 text-xs font-bold text-sky-300 active:bg-sky-500/30"
            >
              ◄
            </button>
            <button
              type="button"
              aria-label="Pitch Down"
              onPointerDown={() => onTouchControl('pitchDown', true)}
              onPointerUp={() => onTouchControl('pitchDown', false)}
              onPointerLeave={() => onTouchControl('pitchDown', false)}
              className="inline-flex h-11 min-w-[44px] items-center justify-center rounded-lg border border-slate-600 bg-slate-900/90 text-xs font-bold text-sky-300 active:bg-sky-500/30"
            >
              ▼
            </button>
            <button
              type="button"
              aria-label="Roll Right"
              onPointerDown={() => onTouchControl('rollRight', true)}
              onPointerUp={() => onTouchControl('rollRight', false)}
              onPointerLeave={() => onTouchControl('rollRight', false)}
              className="inline-flex h-11 min-w-[44px] items-center justify-center rounded-lg border border-slate-600 bg-slate-900/90 text-xs font-bold text-sky-300 active:bg-sky-500/30"
            >
              ►
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-label="Airbrake"
              onPointerDown={() => onTouchControl('airbrake', true)}
              onPointerUp={() => onTouchControl('airbrake', false)}
              onPointerLeave={() => onTouchControl('airbrake', false)}
              className="inline-flex h-11 min-w-[54px] items-center justify-center rounded-lg border border-rose-500/60 bg-slate-900/90 px-2.5 text-xs font-bold text-rose-300 active:bg-rose-500/30"
            >
              Brake
            </button>
            <button
              type="button"
              aria-label="Afterburner"
              onPointerDown={() => onTouchControl('afterburner', true)}
              onPointerUp={() => onTouchControl('afterburner', false)}
              onPointerLeave={() => onTouchControl('afterburner', false)}
              className="inline-flex h-11 min-w-[56px] items-center justify-center rounded-lg border border-cyan-500/60 bg-slate-900/90 px-2.5 text-xs font-bold text-cyan-300 active:bg-cyan-500/30"
            >
              Boost
            </button>
            <button
              type="button"
              aria-label="Drop Bomb"
              onClick={onDropBomb}
              className="inline-flex h-11 min-w-[70px] items-center justify-center rounded-lg bg-amber-500 px-3 text-xs font-bold text-slate-950 active:bg-amber-400"
            >
              Bomb
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
