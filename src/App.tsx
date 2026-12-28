import { useEffect, useRef, useState } from 'react';
import { HudOverlay } from './components/HudOverlay';
import { StartOverlay } from './components/StartOverlay';
import { FlightSimEngine } from './engine/FlightSimEngine';
import type { HudSnapshot } from './engine/types';
import { DEFAULT_WORLD_SEED } from './engine/world/terrainMath';

const INITIAL_HUD: HudSnapshot = {
  phase: 'title',
  airspeedKt: 256,
  altitudeM: 195,
  aglM: 195,
  headingDeg: 0,
  pitchDeg: 0,
  rollDeg: 0,
  throttle: 0.58,
  afterburner: false,
  airbrake: false,
  autoLevel: true,
  bombsRemaining: 16,
  maxBombs: 16,
  score: 0,
  targetsDestroyed: 0,
  fps: 60,
  quality: 'high',
  muted: false,
  stallWarning: false,
  groundWarning: false,
  inCloud: false,
  ccipValid: false,
  ccipX: 0.5,
  ccipY: 0.5,
  ccipDistM: 0,
  seed: DEFAULT_WORLD_SEED,
};

export function App() {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<FlightSimEngine | null>(null);
  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);

  useEffect(() => {
    const host = canvasMountRef.current;
    if (!host) return;

    const engine = new FlightSimEngine(host, (snapshot) => {
      setHud(snapshot);
    });
    engineRef.current = engine;

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  return (
    <main className="relative h-full w-full overflow-hidden bg-[#08101c]">
      {/* Isolated WebGL canvas host mounted once via useRef */}
      <div
        ref={canvasMountRef}
        data-testid="sim-canvas-host"
        className="fixed inset-0 z-0 touch-none"
      />

      {hud.phase === 'title' && (
        <StartOverlay
          quality={hud.quality}
          seed={hud.seed}
          onStart={() => engineRef.current?.startGame()}
          onSelectQuality={(q) => engineRef.current?.setQuality(q)}
          onNewWorld={() => engineRef.current?.regenerateWorld()}
        />
      )}

      {hud.phase === 'playing' && (
        <HudOverlay
          hud={hud}
          onSelectQuality={(q) => engineRef.current?.setQuality(q)}
          onToggleMute={() => engineRef.current?.toggleMute()}
          onToggleAutoLevel={() => engineRef.current?.toggleAutoLevel()}
          onRespawn={() => engineRef.current?.respawn()}
          onNewWorld={() => engineRef.current?.regenerateWorld()}
          onPause={() => engineRef.current?.pauseGame()}
          onDropBomb={() => engineRef.current?.triggerBombDrop()}
          onTouchControl={(key, active) => engineRef.current?.setTouchControl(key, active)}
        />
      )}

      {hud.phase === 'paused' && (
        <section
          aria-label="Flight Paused"
          className="fixed inset-0 z-30 flex items-center justify-center bg-[#070b14]/75 p-4"
        >
          <div className="w-full max-w-sm rounded-2xl border border-slate-700/80 bg-[#0b1322] p-6 shadow-2xl">
            <h2 className="font-display text-2xl font-bold text-white">Flight Paused</h2>
            <p className="mt-1 text-xs text-slate-400">
              Sortie suspended. Score {hud.score} · Targets Hit {hud.targetsDestroyed}
            </p>
            <div className="mt-5 flex flex-col gap-2.5">
              <button
                type="button"
                onClick={() => engineRef.current?.resumeGame()}
                className="h-11 rounded-xl bg-amber-500 px-4 text-sm font-bold text-slate-950 hover:bg-amber-400"
              >
                Resume Sortie
              </button>
              <button
                type="button"
                onClick={() => {
                  engineRef.current?.respawn();
                  engineRef.current?.resumeGame();
                }}
                className="h-11 rounded-xl border border-slate-700 bg-slate-800 px-4 text-sm font-semibold text-slate-100 hover:bg-slate-700"
              >
                Respawn Aircraft
              </button>
              <button
                type="button"
                onClick={() => engineRef.current?.regenerateWorld()}
                className="h-11 rounded-xl border border-slate-700 bg-slate-800 px-4 text-sm font-semibold text-slate-200 hover:bg-slate-700"
              >
                New World Seed
              </button>
              <button
                type="button"
                onClick={() => engineRef.current?.returnToTitle()}
                className="h-11 rounded-xl border border-slate-700/80 bg-slate-900 px-4 text-sm font-medium text-slate-300 hover:bg-slate-800"
              >
                Return to Title
              </button>
            </div>
          </div>
        </section>
      )}
    </main>
  );
}
export default App;
