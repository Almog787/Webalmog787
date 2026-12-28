import { buildChunkGeometryData } from './terrainMath';

interface ChunkRequestMsg {
  type: 'generate';
  key: string;
  chunkX: number;
  chunkZ: number;
  segments: number;
  seed: number;
}

self.onmessage = (event: MessageEvent<ChunkRequestMsg>) => {
  const msg = event.data;
  if (msg.type !== 'generate') return;

  const payload = buildChunkGeometryData(msg.chunkX, msg.chunkZ, msg.segments, msg.seed);

  // Zero-copy transfer of geometry typed array buffers back to main thread
  self.postMessage(
    payload,
    {
      transfer: [payload.positions.buffer, payload.normals.buffer, payload.indices.buffer],
    },
  );
};
