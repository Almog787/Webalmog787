import * as THREE from 'three';
import { createNoise2D } from 'simplex-noise';

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function fbm2D(
  noise: (x: number, y: number) => number,
  x: number,
  y: number,
  octaves = 4,
): number {
  let amp = 0.5;
  let freq = 1;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += noise(x * freq, y * freq) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.02;
  }
  return sum / norm;
}

export interface ProceduralTextureBundle {
  concreteMap: THREE.CanvasTexture;
  concreteBump: THREE.CanvasTexture;
  pillarMap: THREE.CanvasTexture;
  glassMap: THREE.CanvasTexture;
  steelMap: THREE.CanvasTexture;
  explosiveMap: THREE.CanvasTexture;
  asphaltMap: THREE.CanvasTexture;
  asphaltBump: THREE.CanvasTexture;
  craterDecalMap: THREE.CanvasTexture;
  smokePuffMap: THREE.CanvasTexture;
  dispose: () => void;
}

function configureTexture(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  anisotropy: number,
  repeatX = 1,
  repeatY = 1,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

export function createProceduralTextureBundle(maxAnisotropy: number): ProceduralTextureBundle {
  const anisotropy = Math.max(1, Math.min(maxAnisotropy, 8));
  const noiseA = createNoise2D(createSeededRng(104729));
  const noiseB = createNoise2D(createSeededRng(224737));
  const noiseC = createNoise2D(createSeededRng(350377));

  // 1. Poured Concrete Color + Bump (256x256)
  const concreteCanvas = document.createElement('canvas');
  concreteCanvas.width = 256;
  concreteCanvas.height = 256;
  const cCtx = concreteCanvas.getContext('2d')!;
  const concreteBumpCanvas = document.createElement('canvas');
  concreteBumpCanvas.width = 256;
  concreteBumpCanvas.height = 256;
  const cbCtx = concreteBumpCanvas.getContext('2d')!;

  const cImg = cCtx.createImageData(256, 256);
  const cbImg = cbCtx.createImageData(256, 256);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const idx = (y * 256 + x) * 4;
      const nx = x / 48;
      const ny = y / 48;
      const n = fbm2D(noiseA, nx, ny, 4);
      const grit = noiseB(x / 8, y / 8) * 0.25;
      const seamX = x % 64 < 2 ? -24 : 0;
      const seamY = y % 64 < 2 ? -24 : 0;
      const bolt = (x % 64 === 8 || x % 64 === 56) && (y % 64 === 8 || y % 64 === 56) ? -28 : 0;
      const base = Math.max(95, Math.min(242, Math.round(186 + n * 28 + grit * 20 + seamX + seamY + bolt)));
      cImg.data[idx] = base;
      cImg.data[idx + 1] = Math.min(245, base + 2);
      cImg.data[idx + 2] = Math.min(248, base + 5);
      cImg.data[idx + 3] = 255;

      const bump = Math.max(20, Math.min(240, Math.round(138 + n * 55 + grit * 45 + seamX * 2 + seamY * 2)));
      cbImg.data[idx] = bump;
      cbImg.data[idx + 1] = bump;
      cbImg.data[idx + 2] = bump;
      cbImg.data[idx + 3] = 255;
    }
  }
  cCtx.putImageData(cImg, 0, 0);
  cbCtx.putImageData(cbImg, 0, 0);

  // 2. Load-bearing Ribbed Pillar Texture (128x128)
  const pillarCanvas = document.createElement('canvas');
  pillarCanvas.width = 128;
  pillarCanvas.height = 128;
  const pCtx = pillarCanvas.getContext('2d')!;
  const pImg = pCtx.createImageData(128, 128);
  for (let y = 0; y < 128; y++) {
    for (let x = 0; x < 128; x++) {
      const idx = (y * 128 + x) * 4;
      const n = fbm2D(noiseB, x / 24, y / 24, 3);
      const rib = Math.sin((x / 128) * Math.PI * 8) * 10;
      const band = y % 32 < 3 ? -26 : 0;
      const v = Math.max(70, Math.min(215, Math.round(145 + n * 24 + rib + band)));
      pImg.data[idx] = v;
      pImg.data[idx + 1] = Math.round(v * 0.98);
      pImg.data[idx + 2] = Math.round(v * 0.95);
      pImg.data[idx + 3] = 255;
    }
  }
  pCtx.putImageData(pImg, 0, 0);

  // 3. Architectural Curtain-Wall Glass Texture (128x128)
  const glassCanvas = document.createElement('canvas');
  glassCanvas.width = 128;
  glassCanvas.height = 128;
  const gCtx = glassCanvas.getContext('2d')!;
  const gGrad = gCtx.createLinearGradient(0, 0, 128, 128);
  gGrad.addColorStop(0, '#a8d5f7');
  gGrad.addColorStop(0.55, '#64a5dc');
  gGrad.addColorStop(1, '#3b73a8');
  gCtx.fillStyle = gGrad;
  gCtx.fillRect(0, 0, 128, 128);
  // Crisp aluminum mullions
  gCtx.strokeStyle = '#1f2d3d';
  gCtx.lineWidth = 4;
  gCtx.strokeRect(2, 2, 124, 124);
  gCtx.lineWidth = 2;
  gCtx.beginPath();
  gCtx.moveTo(64, 0);
  gCtx.lineTo(64, 128);
  gCtx.moveTo(0, 64);
  gCtx.lineTo(128, 64);
  gCtx.stroke();
  // Specular sky reflection streak
  gCtx.fillStyle = 'rgba(255, 255, 255, 0.24)';
  gCtx.beginPath();
  gCtx.moveTo(10, 10);
  gCtx.lineTo(48, 10);
  gCtx.lineTo(24, 118);
  gCtx.lineTo(10, 118);
  gCtx.closePath();
  gCtx.fill();

  // 4. Structural Steel Beam / Truss Texture (128x128)
  const steelCanvas = document.createElement('canvas');
  steelCanvas.width = 128;
  steelCanvas.height = 128;
  const sCtx = steelCanvas.getContext('2d')!;
  sCtx.fillStyle = '#526070';
  sCtx.fillRect(0, 0, 128, 128);
  sCtx.strokeStyle = '#334155';
  sCtx.lineWidth = 6;
  sCtx.strokeRect(3, 3, 122, 122);
  sCtx.strokeStyle = '#7b8a9b';
  sCtx.lineWidth = 2;
  sCtx.beginPath();
  sCtx.moveTo(8, 8);
  sCtx.lineTo(120, 120);
  sCtx.moveTo(120, 8);
  sCtx.lineTo(8, 120);
  sCtx.stroke();

  // 5. Industrial Fuel Silo / Explosive Barrel Hazard Texture (128x128)
  const expCanvas = document.createElement('canvas');
  expCanvas.width = 128;
  expCanvas.height = 128;
  const eCtx = expCanvas.getContext('2d')!;
  eCtx.fillStyle = '#c84b28';
  eCtx.fillRect(0, 0, 128, 128);
  eCtx.fillStyle = '#eab308';
  eCtx.fillRect(0, 44, 128, 22);
  eCtx.fillStyle = '#1e293b';
  for (let i = -32; i < 160; i += 24) {
    eCtx.beginPath();
    eCtx.moveTo(i, 44);
    eCtx.lineTo(i + 12, 44);
    eCtx.lineTo(i + 2, 66);
    eCtx.lineTo(i - 10, 66);
    eCtx.closePath();
    eCtx.fill();
  }
  eCtx.strokeStyle = '#7c2d12';
  eCtx.lineWidth = 4;
  eCtx.strokeRect(2, 2, 124, 124);

  // 6. City Plaza Asphalt + Crosswalk / Road Grid Texture (512x512)
  const asphaltCanvas = document.createElement('canvas');
  asphaltCanvas.width = 512;
  asphaltCanvas.height = 512;
  const aCtx = asphaltCanvas.getContext('2d')!;
  const asphaltBumpCanvas = document.createElement('canvas');
  asphaltBumpCanvas.width = 512;
  asphaltBumpCanvas.height = 512;
  const abCtx = asphaltBumpCanvas.getContext('2d')!;

  const aImg = aCtx.createImageData(512, 512);
  const abImg = abCtx.createImageData(512, 512);
  for (let y = 0; y < 512; y++) {
    for (let x = 0; x < 512; x++) {
      const idx = (y * 512 + x) * 4;
      const n = fbm2D(noiseC, x / 60, y / 60, 4);
      const speckle = noiseA(x / 4, y / 4) * 16;
      const gridLine = x % 128 < 2 || y % 128 < 2 ? 12 : 0;
      const lum = Math.max(40, Math.min(115, Math.round(62 + n * 16 + speckle + gridLine)));
      aImg.data[idx] = lum;
      aImg.data[idx + 1] = lum + 2;
      aImg.data[idx + 2] = lum + 6;
      aImg.data[idx + 3] = 255;

      const b = Math.max(40, Math.min(220, Math.round(128 + speckle * 2.5 + n * 35)));
      abImg.data[idx] = b;
      abImg.data[idx + 1] = b;
      abImg.data[idx + 2] = b;
      abImg.data[idx + 3] = 255;
    }
  }
  aCtx.putImageData(aImg, 0, 0);
  abCtx.putImageData(abImg, 0, 0);

  // Subtle dashed lane divider across plaza tile
  aCtx.fillStyle = 'rgba(226, 200, 120, 0.55)';
  for (let x = 16; x < 512; x += 64) {
    aCtx.fillRect(x, 253, 28, 6);
  }

  // 7. Scorched Blast Crater Decal Texture (256x256 with alpha)
  const craterCanvas = document.createElement('canvas');
  craterCanvas.width = 256;
  craterCanvas.height = 256;
  const crCtx = craterCanvas.getContext('2d')!;
  const crImg = crCtx.createImageData(256, 256);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const idx = (y * 256 + x) * 4;
      const dx = (x - 128) / 128;
      const dy = (y - 128) / 128;
      const r = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx);
      const rays = noiseA(Math.cos(angle) * 4.5, Math.sin(angle) * 4.5) * 0.25;
      const falloff = Math.max(0, 1 - (r + rays * 0.45));
      const soot = Math.pow(falloff, 1.35);
      const ember = Math.max(0, 1 - r * 3.1);
      crImg.data[idx] = Math.min(255, Math.round(18 + ember * 165));
      crImg.data[idx + 1] = Math.min(255, Math.round(14 + ember * 52));
      crImg.data[idx + 2] = Math.min(255, Math.round(14 + ember * 14));
      crImg.data[idx + 3] = Math.max(0, Math.min(255, Math.round(soot * 228)));
    }
  }
  crCtx.putImageData(crImg, 0, 0);

  const concreteMap = configureTexture(concreteCanvas, true, anisotropy);
  const concreteBump = configureTexture(concreteBumpCanvas, false, anisotropy);
  const pillarMap = configureTexture(pillarCanvas, true, anisotropy);
  const glassMap = configureTexture(glassCanvas, true, anisotropy);
  const steelMap = configureTexture(steelCanvas, true, anisotropy);
  const explosiveMap = configureTexture(expCanvas, true, anisotropy);
  const asphaltMap = configureTexture(asphaltCanvas, true, anisotropy, 24, 24);
  const asphaltBump = configureTexture(asphaltBumpCanvas, false, anisotropy, 24, 24);
  const craterDecalMap = configureTexture(craterCanvas, true, anisotropy);
  craterDecalMap.wrapS = THREE.ClampToEdgeWrapping;
  craterDecalMap.wrapT = THREE.ClampToEdgeWrapping;

  // 8. Soft Radial Smoke / Fireball Puff Texture (128x128)
  const smokeCanvas = document.createElement('canvas');
  smokeCanvas.width = 128;
  smokeCanvas.height = 128;
  const smCtx = smokeCanvas.getContext('2d')!;
  const smImg = smCtx.createImageData(128, 128);
  for (let y = 0; y < 128; y++) {
    for (let x = 0; x < 128; x++) {
      const idx = (y * 128 + x) * 4;
      const dx = (x - 64) / 64;
      const dy = (y - 64) / 64;
      const r = Math.hypot(dx, dy);
      const n = fbm2D(noiseB, x / 28, y / 28, 3);
      const edge = Math.max(0, 1 - (r + n * 0.22));
      const alpha = Math.pow(edge, 1.55);
      const shade = Math.round(215 + n * 35);
      smImg.data[idx] = Math.min(255, shade);
      smImg.data[idx + 1] = Math.min(255, shade);
      smImg.data[idx + 2] = Math.min(255, shade);
      smImg.data[idx + 3] = Math.max(0, Math.min(255, Math.round(alpha * 235)));
    }
  }
  smCtx.putImageData(smImg, 0, 0);
  const smokePuffMap = configureTexture(smokeCanvas, true, 1);
  smokePuffMap.wrapS = THREE.ClampToEdgeWrapping;
  smokePuffMap.wrapT = THREE.ClampToEdgeWrapping;

  return {
    concreteMap,
    concreteBump,
    pillarMap,
    glassMap,
    steelMap,
    explosiveMap,
    asphaltMap,
    asphaltBump,
    craterDecalMap,
    smokePuffMap,
    dispose() {
      concreteMap.dispose();
      concreteBump.dispose();
      pillarMap.dispose();
      glassMap.dispose();
      steelMap.dispose();
      explosiveMap.dispose();
      asphaltMap.dispose();
      asphaltBump.dispose();
      craterDecalMap.dispose();
      smokePuffMap.dispose();
    },
  };
}
