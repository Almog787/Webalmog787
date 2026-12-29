import React from 'react';
import { Building2, Play } from 'lucide-react';
import type { MapId, QualityPreset } from '../engine/types';
import { MAP_CATALOG } from '../engine/world/cityMaps';

interface StartOverlayProps {
  mapId: MapId;
  quality: QualityPreset;
  onSelectMap: (m: MapId) => void;
  onSelectQuality: (q: QualityPreset) => void;
  onStart: () => void;
}

const MAPS: MapId[] = ['downtown', 'twintowers', 'industrial'];
const QUALITIES: { id: QualityPreset; label: string }[] = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Med' },
  { id: 'high', label: 'High' },
];

export const StartOverlay: React.FC<StartOverlayProps> = ({
  mapId,
  quality,
  onSelectMap,
  onSelectQuality,
  onStart,
}) => {
  return (
    <div className="fixed inset-0 z-20 flex flex-col justify-between p-5 sm:p-10 pointer-events-none">
      {/* Subtle left-side scrim for crisp typography contrast over the live 3D orbital flyover */}
      <div
        className="fixed inset-y-0 left-0 w-full sm:w-[540px] pointer-events-none"
        style={{
          background:
            'linear-gradient(90deg, rgba(8,14,24,0.88) 0%, rgba(8,14,24,0.62) 68%, rgba(8,14,24,0) 100%)',
        }}
      />

      {/* Top / Left Anchor: Custom SVG Emblem & Selector */}
      <div className="relative z-10 max-w-md pt-2 sm:pt-6 pointer-events-auto">
        {/* Bespoke inline SVG Architectural Title Lockup */}
        <svg
          viewBox="0 0 420 96"
          className="w-full max-w-[360px] h-auto mb-3 select-none"
          role="img"
          aria-label="Aftershock Solo Mode"
        >
          {/* Structural beam bracket */}
          <path
            d="M4 14 H18 V82 H4 M4 48 H14"
            stroke="#f59e0b"
            strokeWidth="4"
            fill="none"
            strokeLinecap="square"
          />
          {/* Fractured tower glyph */}
          <path
            d="M32 76 L32 22 L46 22 L46 38 L58 28 L58 76 Z"
            fill="#e2e8f0"
          />
          <path
            d="M44 48 L59 37 L63 44 L48 56 Z"
            fill="#f59e0b"
          />
          <text
            x="76"
            y="52"
            fill="#f8fafc"
            fontSize="36"
            fontWeight="900"
            letterSpacing="2.5"
            fontFamily="ui-sans-serif, system-ui, sans-serif"
          >
            AFTERSHOCK
          </text>
          <text
            x="78"
            y="76"
            fill="#fbbf24"
            fontSize="14"
            fontWeight="700"
            letterSpacing="4.5"
            fontFamily="ui-monospace, monospace"
          >
            SOLO DEMOLITION SANDBOX
          </text>
        </svg>

        <p className="text-sm text-slate-300 leading-relaxed mb-5 max-w-sm">
          Blast load-bearing pillars, snap steel skybridges, detonate remote C4, or rip facades
          down with the physics grapple winch.
        </p>

        {/* Map Selector */}
        <div className="mb-4">
          <div className="text-[11px] font-bold uppercase tracking-widest text-amber-400/90 mb-2 flex items-center gap-1.5">
            <Building2 className="w-3.5 h-3.5" />
            Target District
          </div>
          <div className="grid grid-cols-1 gap-2">
            {MAPS.map((id) => {
              const active = mapId === id;
              const info = MAP_CATALOG[id];
              return (
                <button
                  key={id}
                  type="button"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    onSelectMap(id);
                  }}
                  className={`text-left px-3.5 py-2.5 rounded border transition-colors ${
                    active
                      ? 'bg-[#172336] border-amber-400 text-white'
                      : 'bg-[#0c1421]/90 border-slate-700/80 text-slate-300 hover:border-slate-500'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-sm">{info.name}</span>
                    {active && (
                      <span className="text-[10px] font-mono-tabular uppercase tracking-wider text-amber-400">
                        Selected
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-400 mt-0.5">{info.subtitle}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Quality Preset + Primary Launch CTA */}
        <div className="flex flex-wrap items-center gap-3 mb-4">
          <div className="inline-flex rounded border border-slate-700/80 bg-[#0c1421]/90 p-0.5">
            {QUALITIES.map((q) => (
              <button
                key={q.id}
                type="button"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onSelectQuality(q.id);
                }}
                className={`px-2.5 py-1.5 text-xs font-semibold rounded transition-colors ${
                  quality === q.id
                    ? 'bg-slate-700 text-amber-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {q.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            data-start="true"
            onClick={(e) => {
              e.currentTarget.blur();
              onStart();
            }}
            className="flex-1 min-w-[190px] inline-flex items-center justify-center gap-2 px-5 py-3 rounded font-bold text-sm uppercase tracking-wider bg-amber-500 hover:bg-amber-400 text-slate-950 transition-colors shadow-lg cursor-pointer"
          >
            <Play className="w-4 h-4 fill-current" />
            Enter Demolition
          </button>
        </div>
      </div>

      {/* Bottom Flat Control Hint (no border/card) */}
      <div className="relative z-10 text-[11px] sm:text-xs font-mono-tabular tracking-wide text-slate-300/90">
        WASD Move · Mouse Aim · Left Click Fire · Right Click / F Detonate &amp; Reel · 1–4 Tools · V Fly · R Rebuild
      </div>
    </div>
  );
};
