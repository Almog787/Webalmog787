import { Filter, GlProgram } from 'pixi.js';

const GRADE_VERT = `
in vec2 aPosition;
out vec2 vTextureCoord;

uniform vec4 uInputSize;
uniform vec4 uOutputFrame;
uniform vec4 uOutputTexture;

vec4 filterVertexPosition( void )
{
    vec2 position = aPosition * uOutputFrame.zw + uOutputFrame.xy;
    position.x = position.x * (2.0 / uOutputTexture.x) - 1.0;
    position.y = position.y * (2.0 * uOutputTexture.z / uOutputTexture.y) - uOutputTexture.z;
    return vec4(position, 0.0, 1.0);
}

vec2 filterTextureCoord( void )
{
    return aPosition * (uOutputFrame.zw * uInputSize.zw);
}

void main(void)
{
    gl_Position = filterVertexPosition();
    vTextureCoord = filterTextureCoord();
}
`;

const GRADE_FRAG = `
precision highp float;
in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform vec4 uInputSize;
uniform vec4 uOutputFrame;
uniform float uExposure;
uniform float uTime;

vec3 acesToneMap(vec3 x) {
    const float a = 2.51;
    const float b = 0.03;
    const float c = 2.43;
    const float d = 0.59;
    const float e = 0.14;
    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main(void) {
    vec4 tex = texture(uTexture, vTextureCoord);
    vec2 uv = (vTextureCoord * uInputSize.xy) / max(uOutputFrame.zw, vec2(1.0));

    // Dynamic exposure punch on heavy blasts
    vec3 col = tex.rgb * (1.08 + uExposure * 0.42);

    // ACES filmic tone mapping for smooth cinema highlight roll-off
    col = acesToneMap(col);

    // Warm sunset highlight / cool slate shadow split toning
    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    vec3 shadowTint = vec3(0.92, 0.96, 1.05);
    vec3 highlightTint = vec3(1.06, 1.01, 0.93);
    col *= mix(shadowTint, highlightTint, smoothstep(0.18, 0.85, luma));

    // Gentle S-curve contrast + subtle saturation lift
    col = mix(col, col * col * (3.0 - 2.0 * col), 0.14);
    float gray = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(vec3(gray), col, 1.08);

    // Optical cinematic vignette
    vec2 center = uv - 0.5;
    float distSq = dot(center * vec2(1.05, 0.95), center * vec2(1.05, 0.95));
    float vig = 1.0 - smoothstep(0.32, 0.92, distSq) * 0.34;
    col *= vig;

    // Micro film grain to eliminate gradient banding in sky/haze
    float grain = (fract(sin(dot(uv * 512.0 + uTime * 19.0, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.014;
    col = clamp(col + grain, 0.0, 1.0);

    finalColor = vec4(col, tex.a);
}
`;

export class CinematicPostProcess {
  public readonly filter: Filter;
  private exposurePunch = 0;
  private timeAccum = 0;

  constructor() {
    this.filter = new Filter({
      glProgram: GlProgram.from({
        vertex: GRADE_VERT,
        fragment: GRADE_FRAG,
        name: 'breachline-cinematic-grade',
      }),
      resolution: 1,
      resources: {
        gradeUniforms: {
          uExposure: { value: 0, type: 'f32' },
          uTime: { value: 0, type: 'f32' },
        },
      },
    });
  }

  public addExposurePunch(amount: number): void {
    this.exposurePunch = Math.min(0.65, Math.max(this.exposurePunch, amount));
  }

  public update(dt: number): void {
    this.timeAccum += dt;
    if (this.exposurePunch > 0) {
      this.exposurePunch = Math.max(0, this.exposurePunch - dt * 2.8);
    }
    const u = this.filter.resources.gradeUniforms.uniforms as {
      uExposure: number;
      uTime: number;
    };
    u.uExposure = this.exposurePunch;
    u.uTime = this.timeAccum % 100;
  }
}
