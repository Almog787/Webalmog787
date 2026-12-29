import React, { useEffect, useRef, useState } from 'react';
import { AftershockEngine } from './engine/AftershockEngine';
import type { HudSnapshot, MapId, QualityPreset, ToolId } from './engine/types';
import { StartOverlay } from './components/StartOverlay';
import { HudOverlay } from './components/HudOverlay';
import { MAP_CATALOG } from './engine/world/cityMaps';

const INITIAL_HUD: HudSnapshot = {
  phase: 'title',
  mapId: 'downtown',
  tool: 'rocket',
  quality: 'high',
  damagePct: 0,
  displacedBlocks: 0,
  totalBlocks: 0,
  activeAwakeBlocks: 0,
  c4Placed: 0,
  grappleActive: false,
  grappleReeling: false,
  rangeM: null,
  aimMaterial: null,
  flyMode: false,
  pointerLocked: false,
  muted: false,
  fps: 60,
  shotsFired: 0,
};

export function App(): React.ReactElement {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<AftershockEngine | null>(null);
  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const touchLookRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const host = canvasMountRef.current;
    if (!host) return;

    const engine = new AftershockEngine(host, (snap) => {
      setHud(snap);
    });
    engineRef.current = engine;

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (hud.phase !== 'playing') return;
    if (e.touches.length === 1) {
      touchLookRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (hud.phase !== 'playing' || !touchLookRef.current || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - touchLookRef.current.x;
    const dy = t.clientY - touchLookRef.current.y;
    touchLookRef.current = { x: t.clientX, y: t.clientY };
    engineRef.current?.setTouchLookDelta(dx, dy);
  };

  const handleTouchEnd = () => {
    touchLookRef.current = null;
  };

  return (
    <div className="relative w-full h-full overflow-hidden bg-[#08101c]">
      {/* Isolated WebGL2 Canvas Mount */}
      <div
        ref={canvasMountRef}
        data-testid="sim-canvas-host"
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        className="absolute inset-0 w-full h-full"
      />

      {hud.phase === 'title' && (
        <StartOverlay
          mapId={hud.mapId}
          quality={hud.quality}
          onSelectMap={(m: MapId) => {
            void engineRef.current?.loadMap(m);
          }}
          onSelectQuality={(q: QualityPreset) => engineRef.current?.setQuality(q)}
          onStart={() => engineRef.current?.startGame()}
        />
      )}

      {hud.phase === 'playing' && (
        <HudOverlay
          hud={hud}
          onSelectTool={(t: ToolId) => engineRef.current?.setTool(t)}
          onSelectMap={(m: MapId) => {
            void engineRef.current?.loadMap(m);
          }}
          onPrimaryFire={() => engineRef.current?.triggerPrimaryAction()}
          onSecondaryFire={() => engineRef.current?.triggerSecondaryAction()}
          onSecondaryRelease={() => engineRef.current?.releaseSecondaryAction()}
          onRebuild={() => {
            void engineRef.current?.rebuildCity();
          }}
          onToggleFly={() => engineRef.current?.toggleFlyMode()}
          onToggleMute={() => engineRef.current?.toggleMute()}
          onPause={() => engineRef.current?.pauseGame()}
          onTouchMove={(x, z) => engineRef.current?.setTouchMove(x, z)}
        />
      )}

      {hud.phase === 'paused' && (
        <div className="fixed inset-0 z-30 flex items-center justify-center p-4 bg-black/55">
          <div
            className="w-full max-w-sm rounded border border-slate-700 p-6 text-slate-100 shadow-2xl"
            style={{ backgroundColor: 'rgba(11, 17, 29, 0.96)' }}
          >
            <div className="text-xs font-mono-tabular uppercase tracking-widest text-amber-400">
              Simulation Paused
            </div>
            <h2 className="text-2xl font-black mt-1">{MAP_CATALOG[hud.mapId].name}</h2>

            <div className="grid grid-cols-2 gap-2.5 my-4">
              <div className="p-3 rounded bg-slate-900 border border-slate-800">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">
                  Destruction
                </div>
                <div className="text-xl font-black font-mono-tabular text-amber-400 mt-0.5">
                  {hud.damagePct}%
                </div>
              </div>
              <div className="p-3 rounded bg-slate-900 border border-slate-800">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">
                  Displaced Blocks
                </div>
                <div className="text-xl font-black font-mono-tabular text-white mt-0.5">
                  {hud.displacedBlocks}
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => engineRef.current?.resumeGame()}
                className="w-full py-2.5 rounded font-bold text-sm uppercase tracking-wider bg-amber-500 hover:bg-amber-400 text-slate-950 cursor-pointer"
              >
                Resume Demolition
              </button>
              <button
                type="button"
                onClick={() => {
                  void engineRef.current?.rebuildCity();
                }}
                className="w-full py-2.5 rounded font-bold text-sm bg-slate-800 hover:bg-slate-700 text-slate-100 cursor-pointer"
              >
                Rebuild City
              </button>
              <button
                type="button"
                onClick={() => engineRef.current?.returnToTitle()}
                className="w-full py-2 rounded font-semibold text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                Back to District Select
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
