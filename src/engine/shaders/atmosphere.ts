import * as THREE from 'three';

export const SUN_DIRECTION = new THREE.Vector3(0.56, 0.32, -0.76).normalize();

export const ATMOSPHERE_GLSL = /* glsl */ `
uniform vec3 uSunDir;
uniform float uSunIntensity;

float rayleighPhase(float cosTheta) {
  return 0.059683 * (1.0 + cosTheta * cosTheta);
}

float miePhaseHG(float cosTheta, float g) {
  float g2 = g * g;
  return 0.079577 * ((1.0 - g2) / pow(max(1.0 + g2 - 2.0 * g * cosTheta, 0.001), 1.5));
}

vec3 computeSkyRadiance(vec3 viewDir, vec3 sunDir) {
  vec3 dir = normalize(viewDir);
  float elev = clamp(dir.y, -0.15, 1.0);
  float horizonFactor = pow(1.0 - clamp(abs(dir.y), 0.0, 1.0), 3.6);
  float upFactor = clamp(dir.y, 0.0, 1.0);

  vec3 zenithColor = vec3(0.11, 0.29, 0.62);
  vec3 midSkyColor = vec3(0.32, 0.56, 0.84);
  vec3 horizonCool = vec3(0.68, 0.78, 0.90);
  vec3 horizonWarm = vec3(0.98, 0.64, 0.34);

  float cosTheta = dot(dir, normalize(sunDir));
  float sunAlign = clamp(cosTheta * 0.5 + 0.5, 0.0, 1.0);

  vec3 sky = mix(midSkyColor, zenithColor, smoothstep(0.02, 0.68, upFactor));
  vec3 horizonCol = mix(horizonCool, horizonWarm, pow(sunAlign, 2.2) * 0.88);
  sky = mix(sky, horizonCol, horizonFactor);

  // Subtle Rayleigh + warm Mie forward scattering halo around low golden sun
  float mie = miePhaseHG(cosTheta, 0.76);
  float wideMie = miePhaseHG(cosTheta, 0.32);
  vec3 sunWarm = vec3(1.0, 0.68, 0.36);
  sky += sunWarm * (mie * 0.42 + wideMie * 0.16) * smoothstep(-0.12, 0.45, elev + 0.18);

  // Crisp solar disk above horizon
  float sunDisk = smoothstep(0.99935, 0.99985, cosTheta) * smoothstep(-0.02, 0.04, dir.y);
  sky += vec3(3.8, 2.6, 1.55) * sunDisk;

  // Lightweight high-altitude golden-hour wisps so sky dome never looks flat on any preset
  if (dir.y > 0.02) {
    vec2 cloudUv = dir.xz / (dir.y + 0.14);
    float w1 = sin(cloudUv.x * 1.4 + sin(cloudUv.y * 1.1)) * cos(cloudUv.y * 1.6 - cos(cloudUv.x * 0.9));
    float w2 = sin(cloudUv.x * 3.1 - cloudUv.y * 2.4) * 0.5 + 0.5;
    float wisp = smoothstep(0.28, 0.88, (w1 * 0.5 + 0.5) * 0.65 + w2 * 0.35);
    float altFade = smoothstep(0.02, 0.22, dir.y) * (1.0 - smoothstep(0.45, 0.88, dir.y));
    vec3 cloudTint = mix(vec3(0.76, 0.80, 0.88), vec3(1.04, 0.78, 0.54), pow(sunAlign, 1.8));
    sky = mix(sky, cloudTint, wisp * altFade * 0.42);
  }

  // Below horizon subtle sea-haze darkening
  if (dir.y < 0.0) {
    sky = mix(sky, vec3(0.16, 0.26, 0.38), smoothstep(0.0, -0.28, dir.y));
  }

  return sky * max(uSunIntensity, 0.1);
}

vec3 applyAerialPerspective(vec3 color, float dist, float worldY, vec3 viewDir, vec3 sunDir) {
  float altAtten = exp(-max(worldY, 0.0) * 0.0021);
  float density = 0.00017 * (0.45 + 0.55 * altAtten);
  float fogFactor = 1.0 - exp(-dist * density);
  fogFactor = clamp(fogFactor * 0.95, 0.0, 0.95);

  vec3 fogColor = computeSkyRadiance(viewDir, sunDir);
  return mix(color, fogColor, fogFactor);
}
`;

export interface SkyDomeHandle {
  mesh: THREE.Mesh;
  uniforms: {
    uSunDir: { value: THREE.Vector3 };
    uSunIntensity: { value: number };
  };
  update: (cameraPos: THREE.Vector3) => void;
  dispose: () => void;
}

export function createSkyDome(sunDir: THREE.Vector3 = SUN_DIRECTION): SkyDomeHandle {
  const uniforms = {
    uSunDir: { value: sunDir.clone().normalize() },
    uSunIntensity: { value: 1.0 },
  };

  const geometry = new THREE.SphereGeometry(9000, 32, 20);
  const material = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
    fog: false,
    vertexShader: /* glsl */ `
      varying vec3 vRayDir;
      void main() {
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vRayDir = normalize(worldPosition.xyz - cameraPosition);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
        gl_Position.z = gl_Position.w * 0.99999;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vRayDir;
      ${ATMOSPHERE_GLSL}
      void main() {
        vec3 col = computeSkyRadiance(vRayDir, uSunDir);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'SkyDome';
  mesh.frustumCulled = false;
  mesh.renderOrder = -100;

  return {
    mesh,
    uniforms,
    update(cameraPos: THREE.Vector3) {
      mesh.position.copy(cameraPos);
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
