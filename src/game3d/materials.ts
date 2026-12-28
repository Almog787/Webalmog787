import * as THREE from 'three';
import type { WorldMood } from './terrainMath';

function makeCanvasTexture(
  size: number,
  draw: (ctx: CanvasRenderingContext2D, size: number) => void,
  maxAniso: number,
  repeat = 1,
  isColor = true,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  draw(ctx, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.anisotropy = maxAniso;
  return tex;
}

/**
 * Computes a tangent-space normal map DataTexture directly from a 2D heightfield generator function.
 */
function makeNormalMapFromHeight(
  size: number,
  heightAt: (x: number, y: number) => number,
  strength: number,
  repeat = 1,
): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      heights[y * size + x] = heightAt(x, y);
    }
  }
  const h = (x: number, y: number) => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return heights[wy * size + wx]!;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (h(x - 1, y) - h(x + 1, y)) * strength;
      const dy = (h(x, y - 1) - h(x, y + 1)) * strength;
      const dz = 1.0;
      const len = Math.hypot(dx, dy, dz) || 1;
      const idx = (y * size + x) * 4;
      data[idx] = Math.round(((dx / len) * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round(((dy / len) * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round(((dz / len) * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.needsUpdate = true;
  return tex;
}

export interface ProceduralMaterialLibrary {
  concrete: THREE.MeshStandardMaterial;
  brick: THREE.MeshStandardMaterial;
  wood: THREE.MeshStandardMaterial;
  steel: THREE.MeshStandardMaterial;
  glass: THREE.MeshPhysicalMaterial;
  skyscraperGlass: THREE.MeshPhysicalMaterial;
  apartment: THREE.MeshStandardMaterial;
  fuelBarrel: THREE.MeshStandardMaterial;
  fuelTank: THREE.MeshStandardMaterial;
  core: THREE.MeshStandardMaterial;
  asphalt: THREE.MeshStandardMaterial;
  vehicle: THREE.MeshStandardMaterial;
  terrainNormalMap: THREE.DataTexture;
  terrainRoughnessMap: THREE.CanvasTexture;
  skyMaterial: THREE.ShaderMaterial;
  oceanMaterial: THREE.ShaderMaterial;
  cloudPuffTexture: THREE.CanvasTexture;
  godRayTexture: THREE.CanvasTexture;
  smokePuffTexture: THREE.CanvasTexture;
  contactShadowTexture: THREE.CanvasTexture;
  applyMood: (mood: WorldMood) => void;
  dispose: () => void;
}

export const SUN_DIRECTION = new THREE.Vector3(-0.45, 0.24, -0.86).normalize();
export const HORIZON_FOG_COLOR = 0x8d8fa8;

export function createProceduralMaterials(
  renderer: THREE.WebGLRenderer,
  isSoftwareGl: boolean,
): ProceduralMaterialLibrary {
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const textures: THREE.Texture[] = [];

  // 1. Weathered architectural concrete (Albedo + Normal + Roughness)
  const concreteTex = makeCanvasTexture(
    256,
    (ctx, s) => {
      ctx.fillStyle = '#9aa1a8';
      ctx.fillRect(0, 0, s, s);
      for (let i = 0; i < 4800; i++) {
        const px = Math.abs((Math.sin(i * 12.9898) * 43758.5453) % 1) * s;
        const py = Math.abs((Math.sin(i * 78.233) * 43758.5453) % 1) * s;
        ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.08)' : 'rgba(18,22,28,0.11)';
        ctx.fillRect(px, py, 2, 2);
      }
      ctx.strokeStyle = 'rgba(25,32,40,0.38)';
      ctx.lineWidth = 3;
      ctx.strokeRect(2, 2, s - 4, s - 4);
      ctx.beginPath();
      ctx.moveTo(0, s / 2);
      ctx.lineTo(s, s / 2);
      ctx.stroke();
      ctx.fillStyle = 'rgba(16,20,26,0.45)';
      for (const [cx, cy] of [
        [24, 24],
        [s - 24, 24],
        [24, s - 24],
        [s - 24, s - 24],
      ]) {
        ctx.beginPath();
        ctx.arc(cx, cy, 4, 0, Math.PI * 2);
        ctx.fill();
      }
    },
    maxAniso,
  );
  const concreteNorm = makeNormalMapFromHeight(
    128,
    (x, y) => {
      const seam = x < 2 || x > 125 || y < 2 || y > 125 || Math.abs(y - 64) < 2 ? -0.55 : 0;
      const noise = Math.sin(x * 12.9 + y * 78.2) * 0.14;
      return seam + noise;
    },
    2.2,
  );
  textures.push(concreteTex, concreteNorm);

  // 2. Masonry brick with recessed mortar normal relief
  const brickTex = makeCanvasTexture(
    256,
    (ctx, s) => {
      ctx.fillStyle = '#5f5d59';
      ctx.fillRect(0, 0, s, s);
      const rows = 8;
      const cols = 4;
      const bh = s / rows;
      const bw = s / cols;
      for (let r = 0; r < rows; r++) {
        const offset = (r % 2) * (bw / 2);
        for (let c = -1; c <= cols; c++) {
          const x = c * bw + offset;
          const y = r * bh;
          const v = Math.sin(r * 13.7 + c * 7.1) * 18;
          ctx.fillStyle = `rgb(${156 + v},${82 + v * 0.6},${62 + v * 0.5})`;
          ctx.fillRect(x + 3, y + 3, bw - 6, bh - 6);
          ctx.fillStyle = 'rgba(255,228,198,0.12)';
          ctx.fillRect(x + 3, y + 3, bw - 6, 4);
        }
      }
    },
    maxAniso,
  );
  const brickNorm = makeNormalMapFromHeight(
    128,
    (x, y) => {
      const row = Math.floor(y / 16);
      const ox = (x + (row % 2) * 16) % 32;
      const oy = y % 16;
      return ox < 2 || oy < 2 ? 0.0 : 0.72 + Math.sin(x * 1.4 + y * 2.1) * 0.08;
    },
    2.8,
  );
  textures.push(brickTex, brickNorm);

  // 3. Timber planks
  const woodTex = makeCanvasTexture(
    256,
    (ctx, s) => {
      ctx.fillStyle = '#9a6b3e';
      ctx.fillRect(0, 0, s, s);
      for (let y = 0; y < s; y += 3) {
        const wave = Math.sin(y * 0.14) * 14 + Math.cos(y * 0.05) * 9;
        ctx.fillStyle = wave > 0 ? 'rgba(255,220,175,0.1)' : 'rgba(42,24,10,0.14)';
        ctx.fillRect(0, y, s, 2.5);
      }
      ctx.strokeStyle = 'rgba(38,22,8,0.45)';
      ctx.lineWidth = 3;
      ctx.strokeRect(2, 2, s - 4, s - 4);
    },
    maxAniso,
  );
  textures.push(woodTex);

  // 4. Weathered industrial steel (scratches, rivets, rust streaks, roughness + normal)
  const steelTex = makeCanvasTexture(
    256,
    (ctx, s) => {
      const grad = ctx.createLinearGradient(0, 0, 0, s);
      grad.addColorStop(0, '#788492');
      grad.addColorStop(0.5, '#54606e');
      grad.addColorStop(1, '#3b4450');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, s, s);
      for (let i = 0; i < 180; i++) {
        const rx = Math.abs((Math.sin(i * 41.3) * 18394.2) % 1) * s;
        ctx.fillStyle = i % 3 === 0 ? 'rgba(138,76,44,0.18)' : 'rgba(255,255,255,0.045)';
        ctx.fillRect(rx, 0, 2 + (i % 5), s);
      }
      ctx.strokeStyle = 'rgba(15,23,42,0.62)';
      ctx.lineWidth = 4;
      ctx.strokeRect(2, 2, s - 4, s - 4);
      ctx.fillStyle = 'rgba(226,232,240,0.58)';
      for (let i = 20; i < s; i += 44) {
        ctx.beginPath();
        ctx.arc(i, 16, 3.2, 0, Math.PI * 2);
        ctx.arc(i, s - 16, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    },
    maxAniso,
  );
  const steelRough = makeCanvasTexture(
    128,
    (ctx, s) => {
      ctx.fillStyle = '#5a5a5a';
      ctx.fillRect(0, 0, s, s);
      for (let i = 0; i < 90; i++) {
        const rx = Math.abs((Math.sin(i * 19.7) * 9832.1) % 1) * s;
        ctx.fillStyle = i % 2 === 0 ? '#a8a8a8' : '#333333';
        ctx.fillRect(rx, 0, 2 + (i % 4), s);
      }
    },
    maxAniso,
    1,
    false,
  );
  const steelNorm = makeNormalMapFromHeight(
    128,
    (x, y) => {
      const border = x < 3 || x > 124 || y < 3 || y > 124 ? -0.45 : 0;
      const brushed = Math.sin(y * 18.0) * 0.04;
      return border + brushed;
    },
    2.4,
  );
  textures.push(steelTex, steelRough, steelNorm);

  // 5. Skyscraper reflective glass curtain-wall facade (lit offices + steel mullions)
  const skyTowerTex = makeCanvasTexture(
    256,
    (ctx, s) => {
      ctx.fillStyle = '#1b2b3e';
      ctx.fillRect(0, 0, s, s);
      const cols = 6;
      const rows = 4;
      const cw = s / cols;
      const rh = s / rows;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const rnd = Math.abs(Math.sin((r * 17.3 + c * 9.7) * 3.1));
          if (rnd > 0.72) {
            ctx.fillStyle = rnd > 0.88 ? '#ffe29c' : '#8ed6ff';
          } else {
            ctx.fillStyle = `rgb(${28 + Math.round(rnd * 28)},${54 + Math.round(rnd * 42)},${86 + Math.round(rnd * 52)})`;
          }
          ctx.fillRect(c * cw + 4, r * rh + 5, cw - 8, rh - 10);
          // Subtle diagonal sky specular reflection sheen on glass panes
          ctx.fillStyle = 'rgba(220,240,255,0.12)';
          ctx.fillRect(c * cw + 4, r * rh + 5, cw - 8, (rh - 10) * 0.36);
        }
      }
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 4;
      for (let c = 0; c <= cols; c++) {
        ctx.beginPath();
        ctx.moveTo(c * cw, 0);
        ctx.lineTo(c * cw, s);
        ctx.stroke();
      }
      for (let r = 0; r <= rows; r++) {
        ctx.beginPath();
        ctx.moveTo(0, r * rh);
        ctx.lineTo(s, r * rh);
        ctx.stroke();
      }
    },
    maxAniso,
  );
  const skyTowerNorm = makeNormalMapFromHeight(
    128,
    (x, y) => {
      const gx = x % 21;
      const gy = y % 32;
      return gx < 3 || gy < 4 ? 0.85 : 0.15;
    },
    2.5,
  );
  const skyTowerRough = makeCanvasTexture(
    128,
    (ctx, s) => {
      ctx.fillStyle = '#1d1d1d'; // glossy glass panes
      ctx.fillRect(0, 0, s, s);
      ctx.strokeStyle = '#c8c8c8'; // rougher steel mullions
      ctx.lineWidth = 5;
      for (let c = 0; c <= 6; c++) {
        const px = (c * s) / 6;
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, s);
        ctx.stroke();
      }
      for (let r = 0; r <= 4; r++) {
        const py = (r * s) / 4;
        ctx.beginPath();
        ctx.moveTo(0, py);
        ctx.lineTo(s, py);
        ctx.stroke();
      }
    },
    maxAniso,
    1,
    false,
  );
  textures.push(skyTowerTex, skyTowerNorm, skyTowerRough);

  // 6. Residential apartment concrete facade with warm glowing windows
  const aptTex = makeCanvasTexture(
    256,
    (ctx, s) => {
      ctx.fillStyle = '#c4baa8';
      ctx.fillRect(0, 0, s, s);
      const cols = 4;
      const rows = 3;
      const cw = s / cols;
      const rh = s / rows;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const lit = Math.abs(Math.sin(r * 19.1 + c * 7.3)) > 0.56;
          ctx.fillStyle = lit ? '#ffdd99' : '#2c3948';
          ctx.fillRect(c * cw + 12, r * rh + 16, cw - 24, rh - 32);
          ctx.fillStyle = '#6f675d';
          ctx.fillRect(c * cw + 9, r * rh + rh - 16, cw - 18, 5);
        }
      }
    },
    maxAniso,
  );
  textures.push(aptTex);

  // 7. Fuel barrels & industrial giant storage tanks
  const barrelTex = makeCanvasTexture(
    256,
    (ctx, s) => {
      ctx.fillStyle = '#c82d2d';
      ctx.fillRect(0, 0, s, s);
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(0, s * 0.38, s, s * 0.24);
      ctx.fillStyle = '#18181b';
      for (let x = -s; x < s * 2; x += 48) {
        ctx.beginPath();
        ctx.moveTo(x, s * 0.38);
        ctx.lineTo(x + 22, s * 0.38);
        ctx.lineTo(x + 4, s * 0.62);
        ctx.lineTo(x - 18, s * 0.62);
        ctx.closePath();
        ctx.fill();
      }
      ctx.fillStyle = 'rgba(0,0,0,0.28)';
      ctx.fillRect(0, s * 0.25, s, 7);
      ctx.fillRect(0, s * 0.72, s, 7);
    },
    maxAniso,
  );
  const fuelTankTex = makeCanvasTexture(
    256,
    (ctx, s) => {
      ctx.fillStyle = '#dcd7d0';
      ctx.fillRect(0, 0, s, s);
      ctx.fillStyle = '#dc2626';
      ctx.fillRect(0, s * 0.42, s, s * 0.16);
      ctx.fillStyle = '#fbbf24';
      ctx.fillRect(0, s * 0.58, s, s * 0.05);
      ctx.fillStyle = 'rgba(20,24,28,0.28)';
      for (let y = 0; y < s; y += 64) {
        ctx.fillRect(0, y, s, 3);
      }
    },
    maxAniso,
  );
  textures.push(barrelTex, fuelTankTex);

  // 8. Asphalt road texture with crisp lane stripes
  const asphaltTex = makeCanvasTexture(
    256,
    (ctx, s) => {
      ctx.fillStyle = '#282c34';
      ctx.fillRect(0, 0, s, s);
      for (let i = 0; i < 3600; i++) {
        const px = Math.abs((Math.sin(i * 19.3) * 43758.5) % 1) * s;
        const py = Math.abs((Math.sin(i * 71.9) * 28473.2) % 1) * s;
        ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.1)';
        ctx.fillRect(px, py, 2, 2);
      }
      // Subtle center dashed amber line
      ctx.fillStyle = '#f59e0b';
      for (let y = 12; y < s; y += 48) {
        ctx.fillRect(s / 2 - 3, y, 6, 26);
      }
      // Edge sidewalk curbs
      ctx.fillStyle = 'rgba(226,232,240,0.58)';
      ctx.fillRect(10, 0, 6, s);
      ctx.fillRect(s - 16, 0, 6, s);
    },
    maxAniso,
    1,
  );
  asphaltTex.repeat.set(1, 8);
  textures.push(asphaltTex);

  // 9. Organic hashed terrain PBR micro-normal & roughness maps (zero parallel sine striping!)
  const terrainNoise = (x: number, y: number, freq: number) => {
    const fx = x * freq;
    const fy = y * freq;
    const ix = Math.floor(fx);
    const iy = Math.floor(fy);
    const ux = fx - ix;
    const uy = fy - iy;
    const h = (a: number, b: number) => {
      const n = Math.sin(a * 127.1 + b * 311.7) * 43758.5453123;
      return n - Math.floor(n);
    };
    const sx = ux * ux * (3 - 2 * ux);
    const sy = uy * uy * (3 - 2 * uy);
    const v00 = h(ix, iy);
    const v10 = h(ix + 1, iy);
    const v01 = h(ix, iy + 1);
    const v11 = h(ix + 1, iy + 1);
    return v00 + (v10 - v00) * sx + (v01 - v00) * sy + (v00 - v10 - v01 + v11) * sx * sy;
  };
  const terrainNormalMap = makeNormalMapFromHeight(
    128,
    (x, y) =>
      terrainNoise(x, y, 0.12) * 0.52 +
      terrainNoise(x, y, 0.28) * 0.30 +
      terrainNoise(x, y, 0.65) * 0.18,
    1.1,
    18,
  );
  const terrainRoughnessMap = makeCanvasTexture(
    128,
    (ctx, s) => {
      ctx.fillStyle = '#e0e0e0';
      ctx.fillRect(0, 0, s, s);
      for (let i = 0; i < 1600; i++) {
        const px = Math.abs((Math.sin(i * 15.3) * 19384.2) % 1) * s;
        const py = Math.abs((Math.sin(i * 63.7) * 38472.9) % 1) * s;
        ctx.fillStyle = i % 2 === 0 ? '#f4f4f4' : '#b8b8b8';
        ctx.fillRect(px, py, 3, 3);
      }
    },
    maxAniso,
    24,
    false,
  );
  textures.push(terrainNormalMap, terrainRoughnessMap);

  // 10. Volumetric cloud puff, smoke plume, crepuscular god-ray & contact shadow textures
  const cloudPuffTexture = makeCanvasTexture(
    128,
    (ctx, s) => {
      ctx.clearRect(0, 0, s, s);
      const grad = ctx.createRadialGradient(s * 0.5, s * 0.42, s * 0.06, s * 0.5, s * 0.5, s * 0.49);
      grad.addColorStop(0, 'rgba(255, 250, 244, 0.94)');
      grad.addColorStop(0.52, 'rgba(235, 224, 218, 0.56)');
      grad.addColorStop(1, 'rgba(182, 178, 190, 0.0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, s, s);
    },
    maxAniso,
  );
  const smokePuffTexture = makeCanvasTexture(
    128,
    (ctx, s) => {
      ctx.clearRect(0, 0, s, s);
      const grad = ctx.createRadialGradient(s * 0.5, s * 0.5, s * 0.06, s * 0.5, s * 0.5, s * 0.48);
      grad.addColorStop(0, 'rgba(34, 32, 30, 0.85)');
      grad.addColorStop(0.55, 'rgba(54, 52, 50, 0.46)');
      grad.addColorStop(1, 'rgba(54, 52, 50, 0.0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, s, s);
    },
    maxAniso,
  );
  const godRayTexture = makeCanvasTexture(
    256,
    (ctx, s) => {
      ctx.clearRect(0, 0, s, s);
      const grad = ctx.createRadialGradient(s / 2, s / 2, 4, s / 2, s / 2, s / 2);
      grad.addColorStop(0, 'rgba(255, 214, 158, 0.42)');
      grad.addColorStop(0.35, 'rgba(255, 176, 108, 0.16)');
      grad.addColorStop(1, 'rgba(255, 156, 86, 0.0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, s, s);
    },
    maxAniso,
  );
  const contactShadowTexture = makeCanvasTexture(
    128,
    (ctx, s) => {
      ctx.clearRect(0, 0, s, s);
      const g = ctx.createRadialGradient(s / 2, s / 2, 4, s / 2, s / 2, s / 2);
      g.addColorStop(0, 'rgba(10,14,22,0.54)');
      g.addColorStop(0.6, 'rgba(10,14,22,0.22)');
      g.addColorStop(1, 'rgba(10,14,22,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, s, s);
    },
    maxAniso,
  );
  textures.push(cloudPuffTexture, smokePuffTexture, godRayTexture, contactShadowTexture);

  const concrete = new THREE.MeshStandardMaterial({
    map: concreteTex,
    normalMap: concreteNorm,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughness: 0.88,
    metalness: 0.05,
  });
  const brick = new THREE.MeshStandardMaterial({
    map: brickTex,
    normalMap: brickNorm,
    normalScale: new THREE.Vector2(0.95, 0.95),
    roughness: 0.86,
    metalness: 0.02,
  });
  const wood = new THREE.MeshStandardMaterial({
    map: woodTex,
    roughness: 0.78,
    metalness: 0.02,
  });
  const steel = new THREE.MeshStandardMaterial({
    map: steelTex,
    normalMap: steelNorm,
    normalScale: new THREE.Vector2(0.8, 0.8),
    roughnessMap: steelRough,
    roughness: 0.42,
    metalness: 0.88,
  });
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0xbae6fd,
    roughness: 0.06,
    metalness: 0.05,
    clearcoat: 1.0,
    clearcoatRoughness: 0.06,
    ior: 1.5,
    transmission: isSoftwareGl ? 0 : 0.7,
    thickness: 0.8,
    transparent: true,
    opacity: isSoftwareGl ? 0.56 : 0.9,
    depthWrite: false,
  });
  const skyscraperGlass = new THREE.MeshPhysicalMaterial({
    map: skyTowerTex,
    normalMap: skyTowerNorm,
    normalScale: new THREE.Vector2(0.7, 0.7),
    roughnessMap: skyTowerRough,
    roughness: 0.25,
    metalness: 0.65,
    clearcoat: 0.9,
    clearcoatRoughness: 0.08,
  });
  const apartment = new THREE.MeshStandardMaterial({
    map: aptTex,
    roughness: 0.82,
    metalness: 0.04,
  });
  const fuelBarrel = new THREE.MeshStandardMaterial({
    map: barrelTex,
    roughness: 0.36,
    metalness: 0.62,
  });
  const fuelTank = new THREE.MeshStandardMaterial({
    map: fuelTankTex,
    normalMap: steelNorm,
    normalScale: new THREE.Vector2(0.35, 0.35),
    roughness: 0.38,
    metalness: 0.55,
  });
  const core = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x0ea5e9,
    emissiveIntensity: 1.7,
    roughness: 0.18,
    metalness: 0.35,
  });
  const asphalt = new THREE.MeshStandardMaterial({
    map: asphaltTex,
    roughness: 0.92,
    metalness: 0.02,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const vehicle = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    roughness: 0.28,
    metalness: 0.65,
  });

  // Rayleigh + Mie Atmospheric Scattering Sky Dome (dynamic per WorldMood!)
  const skyMaterial = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSunDir: { value: SUN_DIRECTION.clone() },
      uTime: { value: 0 },
      uZenith: { value: new THREE.Color(0.04, 0.09, 0.27) },
      uMidSky: { value: new THREE.Color(0.22, 0.34, 0.56) },
      uHorizon: { value: new THREE.Color(0.88, 0.54, 0.36) },
      uBelow: { value: new THREE.Color(0.54, 0.55, 0.65) },
    },
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      uniform float uTime;
      uniform vec3 uZenith;
      uniform vec3 uMidSky;
      uniform vec3 uHorizon;
      uniform vec3 uBelow;
      varying vec3 vWorldDir;

      void main() {
        vec3 d = normalize(vWorldDir);
        float h = clamp(d.y, 0.0, 1.0);

        vec3 sky = mix(uHorizon, uMidSky, smoothstep(0.0, 0.28, h));
        sky = mix(sky, uZenith, smoothstep(0.20, 0.85, h));

        // Henyey-Greenstein-inspired Mie forward scattering halo & bright sun disk
        float sunDot = max(dot(d, normalize(uSunDir)), 0.0);
        float mie = pow(sunDot, 6.0) * 0.42 + pow(sunDot, 42.0) * 0.62;
        float sunDisk = smoothstep(0.9985, 0.9994, sunDot);
        sky += vec3(1.0, 0.72, 0.42) * mie;
        sky += vec3(1.9, 1.48, 1.08) * sunDisk;

        // Animated high-altitude cirrus cloud strata lit warmly by sun angle
        if (d.y > 0.03) {
          vec2 uv = d.xz / (d.y + 0.16) * 1.55 + vec2(uTime * 0.008, uTime * 0.003);
          float w1 = sin(uv.x * 2.1 + sin(uv.y * 1.7)) * 0.5 + 0.5;
          float w2 = sin(uv.x * 4.9 - uv.y * 3.4 + 1.4) * 0.5 + 0.5;
          float w3 = sin(uv.x * 9.2 + uv.y * 7.1) * 0.5 + 0.5;
          float c = smoothstep(0.54, 0.92, w1 * 0.52 + w2 * 0.34 + w3 * 0.14) * smoothstep(0.03, 0.26, d.y) * 0.26;
          vec3 cloudCol = mix(vec3(0.96, 0.93, 0.91), vec3(1.0, 0.78, 0.58), pow(sunDot, 3.0));
          sky = mix(sky, cloudCol, c);
        }

        // Seamless horizon aerial perspective transition
        float below = smoothstep(-0.08, 0.02, d.y);
        sky = mix(uBelow, sky, below);

        gl_FragColor = vec4(sky, 1.0);
      }
    `,
  });

  // 4-Wave Gerstner Trochoidal Ocean Shader (inspired by madblade/waves-gerstner)
  const oceanMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: SUN_DIRECTION.clone() },
      uFogColor: { value: new THREE.Color(HORIZON_FOG_COLOR) },
      uFogDensity: { value: 0.00038 },
      uSkyReflect: { value: new THREE.Color(0.45, 0.55, 0.72) },
    },
    vertexShader: `
      uniform float uTime;
      varying vec3 vWorldPos;
      varying vec3 vNormal;
      varying float vFogDepth;
      varying float vCrest;

      void gerstnerWave(vec2 dir, float steep, float len, vec2 xz, inout vec3 p, inout vec3 T, inout vec3 B) {
        float k = 6.2831853 / len;
        float c = sqrt(9.81 / k);
        vec2 d = normalize(dir);
        float f = k * (dot(d, xz) - c * uTime * 1.45);
        float a = steep / k;
        float sf = sin(f);
        float cf = cos(f);

        p.x += d.x * (a * cf);
        p.y += a * sf;
        p.z += d.y * (a * cf);

        T += vec3(-d.x * d.x * steep * sf, d.x * steep * cf, -d.x * d.y * steep * sf);
        B += vec3(-d.x * d.y * steep * sf, d.y * steep * cf, -d.y * d.y * steep * sf);
      }

      void main() {
        vec3 p = position;
        vec2 xz = p.xz;
        vec3 T = vec3(1.0, 0.0, 0.0);
        vec3 B = vec3(0.0, 0.0, 1.0);

        gerstnerWave(vec2(0.88, 0.45), 0.16, 130.0, xz, p, T, B);
        gerstnerWave(vec2(-0.34, 0.94), 0.13, 86.0, xz, p, T, B);
        gerstnerWave(vec2(0.55, -0.83), 0.09, 52.0, xz, p, T, B);
        gerstnerWave(vec2(-0.92, -0.38), 0.06, 28.0, xz, p, T, B);

        vNormal = normalize(cross(B, T));
        vCrest = smoothstep(0.6, 2.5, p.y);
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorldPos = wp.xyz;
        vec4 mv = viewMatrix * wp;
        vFogDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform vec3 uSkyReflect;
      varying vec3 vWorldPos;
      varying vec3 vNormal;
      varying float vFogDepth;
      varying float vCrest;

      void main() {
        vec2 p = vWorldPos.xz;
        // High-frequency capillary ripple perturbation atop Gerstner analytical normal
        float r1 = sin(p.x * 0.14 + uTime * 1.9 + sin(p.y * 0.08) * 1.4);
        float r2 = cos(p.y * 0.18 - uTime * 2.2 + sin(p.x * 0.11) * 1.1);
        vec3 N = normalize(vNormal + vec3(r1 * 0.055, 0.0, r2 * 0.055));

        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunDir);
        vec3 H = normalize(L + V);

        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 4.0);
        vec3 abyss = vec3(0.015, 0.075, 0.18);
        vec3 sssTeal = vec3(0.04, 0.28, 0.34);
        vec3 waterBase = mix(abyss, sssTeal, vCrest * 0.58 * max(0.0, dot(V, -L) * 0.6 + 0.4));
        vec3 col = mix(waterBase, uSkyReflect, clamp(0.14 + fresnel * 0.80, 0.0, 1.0));

        // Crisp golden solar glint specular path across wave crests
        float specSharp = pow(max(dot(N, H), 0.0), 140.0) * 2.2;
        float specBroad = pow(max(dot(N, H), 0.0), 22.0) * 0.38;
        col += vec3(1.0, 0.78, 0.52) * (specSharp + specBroad);

        // Dynamic wave whitecaps & coastal island shoreline foam
        float dist = length(p);
        float shoreFoam = smoothstep(245.0, 192.0, dist) * smoothstep(140.0, 178.0, dist) * (0.36 + 0.22 * sin(dist * 0.26 - uTime * 2.4));
        float crestFoam = smoothstep(0.62, 0.96, vCrest) * 0.35;
        col = mix(col, vec3(0.86, 0.91, 0.96), clamp(shoreFoam + crestFoam, 0.0, 0.65));

        // Seamless distance aerial perspective haze matching sky dome & fog
        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
        col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const applyMood = (mood: WorldMood) => {
    const sunVec = new THREE.Vector3(mood.sunDir.x, mood.sunDir.y, mood.sunDir.z).normalize();
    skyMaterial.uniforms.uSunDir!.value.copy(sunVec);
    skyMaterial.uniforms.uZenith!.value.setRGB(...mood.skyZenith);
    skyMaterial.uniforms.uMidSky!.value.setRGB(...mood.skyMid);
    skyMaterial.uniforms.uHorizon!.value.setRGB(...mood.skyHorizon);
    skyMaterial.uniforms.uBelow!.value.setRGB(...mood.skyBelow);

    oceanMaterial.uniforms.uSunDir!.value.copy(sunVec);
    oceanMaterial.uniforms.uFogColor!.value.setHex(mood.fogColor);
    oceanMaterial.uniforms.uFogDensity!.value = mood.fogDensity;
    oceanMaterial.uniforms.uSkyReflect!.value.setRGB(
      mood.skyMid[0] * 0.9 + 0.2,
      mood.skyMid[1] * 0.9 + 0.16,
      mood.skyMid[2] * 0.95 + 0.14,
    );
  };

  return {
    concrete,
    brick,
    wood,
    steel,
    glass,
    skyscraperGlass,
    apartment,
    fuelBarrel,
    fuelTank,
    core,
    asphalt,
    vehicle,
    terrainNormalMap,
    terrainRoughnessMap,
    skyMaterial,
    oceanMaterial,
    cloudPuffTexture,
    godRayTexture,
    smokePuffTexture,
    contactShadowTexture,
    applyMood,
    dispose: () => {
      textures.forEach((t) => t.dispose());
      concrete.dispose();
      brick.dispose();
      wood.dispose();
      steel.dispose();
      glass.dispose();
      skyscraperGlass.dispose();
      apartment.dispose();
      fuelBarrel.dispose();
      fuelTank.dispose();
      core.dispose();
      asphalt.dispose();
      vehicle.dispose();
      skyMaterial.dispose();
      oceanMaterial.dispose();
    },
  };
}
