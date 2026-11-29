import {
  buildVoronoiTemplateKey,
  generateVoronoiTemplate,
  type VoronoiTemplate,
} from '../physics/VoronoiFracture';
import type { BlockDef, MaterialType } from '../types/game';
import type { FragmentWorkerRequest, FragmentWorkerResponse } from './fragmentWorker';

export class FragmentWorkerClient {
  private worker: Worker | null = null;
  private workerAvailable = false;
  private readonly cache = new Map<string, VoronoiTemplate>();
  private readonly pendingKeys = new Set<string>();
  private readonly pendingCallbacks = new Map<number, () => void>();
  private nextRequestId = 1;

  constructor() {
    this.initWorker();
  }

  private initWorker(): void {
    if (typeof Worker === 'undefined') return;
    try {
      this.worker = new Worker(new URL('./fragmentWorker.ts', import.meta.url), {
        type: 'module',
      });
      this.worker.addEventListener('message', (event: MessageEvent<FragmentWorkerResponse>) => {
        const { id, template } = event.data;
        this.cache.set(template.key, template);
        this.pendingKeys.delete(template.key);
        const cb = this.pendingCallbacks.get(id);
        if (cb) {
          this.pendingCallbacks.delete(id);
          cb();
        }
      });
      this.worker.addEventListener('error', () => {
        this.workerAvailable = false;
        this.pendingKeys.clear();
        this.pendingCallbacks.clear();
      });
      this.workerAvailable = true;
    } catch {
      this.worker = null;
      this.workerAvailable = false;
    }
  }

  public isWorkerActive(): boolean {
    return this.workerAvailable;
  }

  public getTemplateCount(): number {
    return this.cache.size;
  }

  public static getShardCountForBlock(material: MaterialType, w: number, h: number): number {
    const area = w * h;
    if (material === 'glass') {
      return area >= 1800 ? 6 : 4;
    }
    if (material === 'metal') {
      return area >= 3600 ? 4 : 3;
    }
    if (area >= 4800) return 6;
    if (area >= 2200) return 5;
    return 4;
  }

  public prewarmLevel(blocks: BlockDef[]): void {
    const seen = new Set<string>();
    for (const b of blocks) {
      if (b.material === 'barrel') continue;
      if (b.w * b.h < 420) continue;

      const count = FragmentWorkerClient.getShardCountForBlock(b.material, b.w, b.h);
      const relaxation = b.material === 'glass' ? 1 : 2;
      for (let variant = 0; variant < 2; variant++) {
        const seed = 101 + variant * 919;
        const key = buildVoronoiTemplateKey(b.w, b.h, count, seed);
        if (seen.has(key) || this.cache.has(key) || this.pendingKeys.has(key)) continue;
        seen.add(key);

        if (this.worker && this.workerAvailable) {
          this.pendingKeys.add(key);
          const req: FragmentWorkerRequest = {
            id: this.nextRequestId++,
            width: b.w,
            height: b.h,
            count,
            relaxation,
            seed,
          };
          this.worker.postMessage(req);
        } else {
          const tpl = generateVoronoiTemplate({
            width: b.w,
            height: b.h,
            count,
            relaxation,
            seed,
          });
          this.cache.set(tpl.key, tpl);
        }
      }
    }
  }

  /**
   * Synchronously returns a pre-warmed Voronoi template or computes a fallback immediately
   * so Rapier2D destruction never stalls waiting on async messaging.
   */
  public getOrGenerateTemplate(
    material: MaterialType,
    w: number,
    h: number,
    variantSeed = 0,
  ): VoronoiTemplate {
    const count = FragmentWorkerClient.getShardCountForBlock(material, w, h);
    const seed = 101 + (Math.abs(variantSeed) % 2) * 919;
    const key = buildVoronoiTemplateKey(w, h, count, seed);

    const existing = this.cache.get(key);
    if (existing) return existing;

    const generated = generateVoronoiTemplate({
      width: w,
      height: h,
      count,
      relaxation: material === 'glass' ? 1 : 2,
      seed,
    });
    this.cache.set(key, generated);
    return generated;
  }

  public dispose(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
      this.workerAvailable = false;
    }
    this.cache.clear();
    this.pendingKeys.clear();
    this.pendingCallbacks.clear();
  }
}
