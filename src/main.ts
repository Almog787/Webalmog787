import { Game3DEngine } from './game3d/Game3DEngine';

function bootstrap(): void {
  const host = document.getElementById('canvas-host');
  if (!host) {
    throw new Error('Missing #canvas-host element');
  }
  const engine = new Game3DEngine(host);
  (window as unknown as { __GAME_DEBUG__: unknown }).__GAME_DEBUG__ = engine.getDebugInfo();
}

bootstrap();
