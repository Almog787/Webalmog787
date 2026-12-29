import React from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Pause,
  RotateCcw,
  Volume2,
  VolumeX,
  Wind,
} from 'lucide-react';
import type { HudSnapshot, MapId, ToolId } from '../engine/types';
import { MAP_CATALOG } from '../engine/world/cityMaps';

interface HudOverlayProps {
  hud: HudSnapshot;
  onSelectTool: (t: ToolId) => void;
  onSelectMap: (m: MapId) => void;
  onPrimaryFire: () => void;
  onSecondaryFire: () => void;
  onSecondaryRelease: () => void;
  onRebuild: () => void;
  onToggleFly: () => void;
  onToggleMute: () => void;
  onPause: () => void;
  onTouchMove: (x: number, z: number) => void;
}

const TOOLS: {
  id: ToolId;
  key: string;
  label: string;
  hint: string;
}[] = [
  { id: 'rocket', key: '1', label: 'Rocket', hint: 'Blast' },
  { id: 'c4', key: '2', label: 'C4', hint: 'Plant / F' },
  { id: 'grapple', key: '3', label: 'Grapple', hint: 'Pull / E' },
  { id: 'airstrike', key: '4', label: 'Strike', hint: 'Bunker' },
];

const MATERIAL_LABELS: Record<string, string> = {
  concrete: 'CONCRETE',
  pillar: 'LOAD PILLAR',
  glass: 'CURTAIN GLASS',
  steel: 'STEEL TRUSS',
  explosive: 'VOLATILE SILO',
};

const ToolSvgIcon: React.FC<{ tool: ToolId; active: boolean }> = ({ tool, active }) => {
  const stroke = active ? '#fbbf24' : '#cbd5e1';
  if (tool === 'rocket') {
    return (
      <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none">
        <path d="M4 15L14 5L19 5L19 10L9 20L4 15Z" stroke={stroke} strokeWidth="2" />
        <path d="M12 7L17 12" stroke="#f97316" strokeWidth="2" />
      </svg>
    );
  }
  if (tool === 'c4') {
    return (
      <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none">
        <rect x="4" y="7" width="16" height="11" rx="2" stroke={stroke} strokeWidth="2" />
        <circle cx="15.5" cy="11" r="1.8" fill="#ef4444" />
        <path d="M8 10V15M11 10V15" stroke={stroke} strokeWidth="1.6" />
      </svg>
    );
  }
  if (tool === 'grapple') {
    return (
      <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none">
        <path d="M5 19L15 9" stroke={stroke} strokeWidth="2" />
        <path d="M12 6L18 6L18 12" stroke="#fbbf24" strokeWidth="2.2" />
        <circle cx="5" cy="19" r="2.2" stroke={stroke} strokeWidth="1.8" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none">
      <path d="M12 3V16M8 12L12 16L16 12" stroke="#f97316" strokeWidth="2" />
      <ellipse cx="12" cy="19" rx="7" ry="2.2" stroke={stroke} strokeWidth="1.8" />
    </svg>
  );
};

export const HudOverlay: React.FC<HudOverlayProps> = ({
  hud,
  onSelectTool,
  onSelectMap,
  onPrimaryFire,
  onSecondaryFire,
  onSecondaryRelease,
  onRebuild,
  onToggleFly,
  onToggleMute,
  onPause,
  onTouchMove,
}) => {
  return (
    <div className="fixed inset-0 z-10 pointer-events-none select-none">
      {/* TOP BAR: Compact Destruction Meter (Left) & Utility Controls (Right) */}
      <div className="flex items-start justify-between gap-2 p-2.5 sm:p-4">
        {/* Destruction Readout */}
        <div
          className="px-3 py-2 rounded border border-slate-700/90 pointer-events-auto min-w-[146px] sm:min-w-[190px]"
          style={{ backgroundColor: 'rgba(10, 16, 26, 0.84)' }}
        >
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[10px] font-bold uppercase tracking-widest text-amber-400">
              Destruction
            </span>
            <span className="text-[10px] font-mono-tabular text-slate-400">
              {hud.displacedBlocks}/{hud.totalBlocks}
            </span>
          </div>
          <div className="flex items-baseline gap-1 mt-0.5">
            <span
              data-testid="damage-pct"
              className="text-2xl sm:text-3xl font-black font-mono-tabular text-white leading-none"
            >
              {hud.damagePct}%
            </span>
          </div>
          <div className="w-full h-1.5 bg-slate-800 rounded-sm overflow-hidden mt-1.5">
            <div
              className="h-full bg-amber-400"
              style={{ width: `${hud.damagePct}%` }}
            />
          </div>
        </div>

        {/* Top-Right Compact Utility Cluster */}
        <div className="flex items-center gap-1.5 pointer-events-auto flex-wrap justify-end">
          <select
            aria-label="Select District Map"
            value={hud.mapId}
            onChange={(e) => {
              e.currentTarget.blur();
              onSelectMap(e.target.value as MapId);
            }}
            className="hidden sm:block h-9 px-2.5 text-xs font-semibold rounded border border-slate-700/90 text-slate-100 cursor-pointer"
            style={{ backgroundColor: 'rgba(10, 16, 26, 0.84)' }}
          >
            {(Object.keys(MAP_CATALOG) as MapId[]).map((mId) => (
              <option key={mId} value={mId} className="bg-slate-900 text-slate-100">
                {MAP_CATALOG[mId].name}
              </option>
            ))}
          </select>

          <button
            type="button"
            tabIndex={-1}
            aria-label="Toggle Fly Mode"
            title="Fly Mode [V]"
            onClick={(e) => {
              e.currentTarget.blur();
              onToggleFly();
            }}
            className={`h-9 px-2.5 rounded border text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
              hud.flyMode
                ? 'border-amber-400 text-amber-300 bg-[#1a2638]'
                : 'border-slate-700/90 text-slate-200 hover:border-slate-500'
            }`}
            style={hud.flyMode ? undefined : { backgroundColor: 'rgba(10, 16, 26, 0.84)' }}
          >
            <Wind className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Fly</span>
          </button>

          <button
            type="button"
            tabIndex={-1}
            aria-label="Rebuild City"
            title="Rebuild City [R]"
            onClick={(e) => {
              e.currentTarget.blur();
              onRebuild();
            }}
            className="h-9 px-2.5 rounded border border-slate-700/90 text-slate-200 hover:border-amber-400 hover:text-amber-300 text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            style={{ backgroundColor: 'rgba(10, 16, 26, 0.84)' }}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Rebuild</span>
          </button>

          <button
            type="button"
            tabIndex={-1}
            aria-label={hud.muted ? 'Unmute Audio' : 'Mute Audio'}
            title="Mute [M]"
            onClick={(e) => {
              e.currentTarget.blur();
              onToggleMute();
            }}
            className="w-9 h-9 rounded border border-slate-700/90 text-slate-200 hover:border-slate-500 inline-flex items-center justify-center cursor-pointer"
            style={{ backgroundColor: 'rgba(10, 16, 26, 0.84)' }}
          >
            {hud.muted ? <VolumeX className="w-4 h-4 text-rose-400" /> : <Volume2 className="w-4 h-4" />}
          </button>

          <button
            type="button"
            tabIndex={-1}
            aria-label="Pause Game"
            title="Pause [Esc]"
            onClick={(e) => {
              e.currentTarget.blur();
              onPause();
            }}
            className="w-9 h-9 rounded border border-slate-700/90 text-slate-200 hover:border-slate-500 inline-flex items-center justify-center cursor-pointer"
            style={{ backgroundColor: 'rgba(10, 16, 26, 0.84)' }}
          >
            <Pause className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* CENTER CROSSHAIR + RAYCAST INSPECTOR */}
      <div className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 flex flex-col items-center pointer-events-none">
        <svg viewBox="0 0 36 36" className="w-8 h-8">
          <circle
            cx="18"
            cy="18"
            r="8"
            fill="none"
            stroke={hud.aimMaterial ? '#fbbf24' : 'rgba(255,255,255,0.65)'}
            strokeWidth="1.4"
          />
          <path
            d="M18 2V9 M18 27V34 M2 18H9 M27 18H34"
            stroke={hud.aimMaterial ? '#fbbf24' : 'rgba(255,255,255,0.75)'}
            strokeWidth="1.5"
          />
          <circle cx="18" cy="18" r="1.5" fill="#fbbf24" />
        </svg>

        {hud.aimMaterial && (
          <div
            className="mt-1 px-2 py-0.5 rounded text-[10px] font-mono-tabular font-bold tracking-wider text-amber-300"
            style={{ backgroundColor: 'rgba(10, 16, 26, 0.78)' }}
          >
            {MATERIAL_LABELS[hud.aimMaterial] ?? hud.aimMaterial.toUpperCase()} · {hud.rangeM}m
          </div>
        )}

        {hud.grappleActive && (
          <div
            className="mt-1 px-2 py-0.5 rounded text-[10px] font-mono-tabular font-bold tracking-wider text-amber-400 border border-amber-400/50"
            style={{ backgroundColor: 'rgba(10, 16, 26, 0.86)' }}
          >
            WINCH LOCKED · HOLD RIGHT-CLICK / E TO PULL · CLICK TO RELEASE
          </div>
        )}
      </div>

      {/* BOTTOM TOOL BELT + CONTEXTUAL DETONATE BUTTON + MOBILE PAD */}
      <div className="fixed inset-x-0 bottom-0 p-2.5 sm:p-4 flex flex-col items-center gap-2 pointer-events-none">
        {/* Contextual C4 Detonate / Grapple Pull Bar */}
        {(hud.c4Placed > 0 || hud.grappleActive) && (
          <div className="flex items-center gap-2 pointer-events-auto">
            {hud.c4Placed > 0 && (
              <button
                type="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onSecondaryFire();
                }}
                className="px-4 py-2 rounded font-bold text-xs uppercase tracking-wider bg-rose-600 hover:bg-rose-500 text-white shadow cursor-pointer"
              >
                Detonate {hud.c4Placed} C4 [F]
              </button>
            )}
            {hud.grappleActive && (
              <button
                type="button"
                tabIndex={-1}
                onMouseDown={onSecondaryFire}
                onMouseUp={onSecondaryRelease}
                onTouchStart={onSecondaryFire}
                onTouchEnd={onSecondaryRelease}
                className="px-4 py-2 rounded font-bold text-xs uppercase tracking-wider bg-amber-500 hover:bg-amber-400 text-slate-950 shadow cursor-pointer"
              >
                Hold Reel Winch [E]
              </button>
            )}
          </div>
        )}

        {/* Mobile Touch Controls (< md) */}
        <div className="w-full flex md:hidden items-end justify-between gap-2 pb-1 pointer-events-none">
          {/* Left Movement Pad */}
          <div className="grid grid-cols-3 gap-1 pointer-events-auto">
            <div />
            <button
              type="button"
              aria-label="Move Forward"
              onTouchStart={() => onTouchMove(0, 1)}
              onTouchEnd={() => onTouchMove(0, 0)}
              className="w-11 h-11 rounded border border-slate-700 text-slate-100 flex items-center justify-center"
              style={{ backgroundColor: 'rgba(10, 16, 26, 0.85)' }}
            >
              <ArrowUp className="w-4 h-4" />
            </button>
            <div />
            <button
              type="button"
              aria-label="Move Left"
              onTouchStart={() => onTouchMove(-1, 0)}
              onTouchEnd={() => onTouchMove(0, 0)}
              className="w-11 h-11 rounded border border-slate-700 text-slate-100 flex items-center justify-center"
              style={{ backgroundColor: 'rgba(10, 16, 26, 0.85)' }}
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              aria-label="Move Back"
              onTouchStart={() => onTouchMove(0, -1)}
              onTouchEnd={() => onTouchMove(0, 0)}
              className="w-11 h-11 rounded border border-slate-700 text-slate-100 flex items-center justify-center"
              style={{ backgroundColor: 'rgba(10, 16, 26, 0.85)' }}
            >
              <ArrowDown className="w-4 h-4" />
            </button>
            <button
              type="button"
              aria-label="Move Right"
              onTouchStart={() => onTouchMove(1, 0)}
              onTouchEnd={() => onTouchMove(0, 0)}
              className="w-11 h-11 rounded border border-slate-700 text-slate-100 flex items-center justify-center"
              style={{ backgroundColor: 'rgba(10, 16, 26, 0.85)' }}
            >
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>

          {/* Right Fire Action */}
          <button
            type="button"
            aria-label="Fire Tool"
            onClick={(e) => {
              e.currentTarget.blur();
              onPrimaryFire();
            }}
            className="h-12 px-5 rounded font-black text-xs uppercase tracking-wider bg-amber-500 text-slate-950 shadow-lg pointer-events-auto"
          >
            Fire
          </button>
        </div>

        {/* 4-Tool Belt */}
        <div
          className="grid grid-cols-4 sm:inline-flex items-center gap-1 sm:gap-1.5 p-1 sm:p-1.5 rounded border border-slate-700/90 pointer-events-auto w-full sm:w-auto max-w-full"
          style={{ backgroundColor: 'rgba(10, 16, 26, 0.88)' }}
        >
          {TOOLS.map((t) => {
            const active = hud.tool === t.id;
            return (
              <button
                key={t.id}
                type="button"
                tabIndex={-1}
                aria-label={`Select ${t.label}`}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onSelectTool(t.id);
                }}
                className={`min-h-[44px] px-1.5 sm:px-3.5 py-1.5 rounded border text-left flex items-center justify-center sm:justify-start gap-1.5 sm:gap-2 transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#1a273b] border-amber-400 text-white'
                    : 'bg-transparent border-transparent text-slate-300 hover:bg-slate-800/70'
                }`}
              >
                <ToolSvgIcon tool={t.id} active={active} />
                <div className="min-w-0">
                  <div className="flex items-center gap-1">
                    <span className="text-[11px] sm:text-xs font-bold leading-none truncate">
                      {t.label}
                    </span>
                    <span className="hidden sm:inline text-[10px] font-mono-tabular text-slate-400">
                      [{t.key}]
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-400 leading-tight mt-0.5 hidden sm:block">
                    {t.id === 'c4' && hud.c4Placed > 0 ? `${hud.c4Placed} armed` : t.hint}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
