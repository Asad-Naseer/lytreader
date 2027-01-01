import { useEffect, useRef } from "react";
import {
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderer,
} from "three";

interface LobeSpec {
  dir: Vector3;
  rate: number;
  phase: number;
  spawnOffset: number;
}

type DropletPhase = "grow" | "stretch" | "free" | "merge" | "absorb";

interface DropletSlot {
  active: boolean;
  lobeIndex: number;
  phase: DropletPhase;
  phaseAge: number;
  radius: number;
  seed: Vector3;
  freeAngle: number;
  tangentialSpeed: number;
  pinchAngle: number;
  contactAngle: number;
  contactRadius: number;
  contactInwardSpeed: number;
  absorbStartRadius: number;
}

const MAX_DROPLETS = 2;
const CORE_RADIUS = 0.985;
const ANCHOR_RADIUS = 0.95;
const NECK_RADIUS = 0.2;
const NECK_MIN = 0.0006;
const BASE_MIN = 0.0035;
const ATTACH_MIN = 0.0006;
const STATIC_TIME = 2.65;
const START_TIME = 4.4;
const SPAWN_THRESHOLD = 0.86;
const SPAWN_SPACING = 2.2;
const ROTATION_SPEED = 0.14;

const GROW_DURATION = 0.9;
const STRETCH_DURATION = 0.55;
const FREE_OUT = 1.1;
const FREE_HANG = 0.18;
const FREE_BACK = 0.72;
const FREE_TOTAL = FREE_OUT + FREE_HANG + FREE_BACK;
const FREE_LINK = 0.08;
const APEX_DISTANCE = 1.84;
const HANG_DRIFT = 0.015;
const MERGE_DURATION = 0.38;
const ABSORB_DURATION = 0.92;

const V_GROW_END = 0.2;
const V_PINCH = 0.56;
const CONTACT_SPEED = 1.02;
const MERGE_ACCEL = 0.5;

const CONTACT_BASE = 0.09;
const CONTACT_NECK = 0.065;
const CONTACT_ATTACH = 0.06;

const BULGE_GROW = 0.095;
const BULGE_DIMPLE = -0.022;
const BULGE_SUCTION = 0.085;
const BULGE_PULL = 0.115;

const DROP_START_DISTANCE = 0.9;
const DROP_BULGE_DISTANCE = 1.13;
const DROP_PINCH_DISTANCE = 1.34;

const LOBE_SPECS: readonly LobeSpec[] = [
  {
    dir: new Vector3(0.8, 0.56, 0.2).normalize(),
    rate: 0.68,
    phase: Math.PI / 2 - 1.15 * 0.68,
    spawnOffset: 0.04,
  },
  {
    dir: new Vector3(-0.85, 0.46, -0.16).normalize(),
    rate: 0.61,
    phase: Math.PI / 2 - 3.55 * 0.61,
    spawnOffset: -0.05,
  },
  {
    dir: new Vector3(-0.55, -0.79, 0.12).normalize(),
    rate: 0.76,
    phase: Math.PI / 2 - 6.15 * 0.76,
    spawnOffset: 0.03,
  },
];

const clamp01 = (value: number): number =>
  Math.min(1, Math.max(0, value));

const smoothstep = (min: number, max: number, value: number): number => {
  const t = clamp01((value - min) / (max - min));
  return t * t * (3 - 2 * t);
};

const mixNumber = (a: number, b: number, t: number): number =>
  a + (b - a) * t;

const cubicHermite = (
  from: number,
  to: number,
  startVelocity: number,
  endVelocity: number,
  duration: number,
  time: number,
): number => {
  const u = clamp01(time / Math.max(duration, 1e-4));
  const u2 = u * u;
  const u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;
  return (
    h00 * from +
    h10 * duration * startVelocity +
    h01 * to +
    h11 * duration * endVelocity
  );
};

const massSpin = (time: number): number =>
  time * ROTATION_SPEED + 0.05 * Math.sin(time * 0.33);

const massSpinRate = (time: number): number =>
  ROTATION_SPEED + 0.05 * 0.33 * Math.cos(time * 0.33);

const freeFlightRadius = (time: number): number => {
  const t = Math.min(FREE_TOTAL, Math.max(0, time));
  if (t <= FREE_OUT) {
    return cubicHermite(
      DROP_PINCH_DISTANCE,
      APEX_DISTANCE,
      V_PINCH,
      0.05,
      FREE_OUT,
      t,
    );
  }
  if (t <= FREE_OUT + FREE_HANG) {
    return cubicHermite(
      APEX_DISTANCE,
      APEX_DISTANCE + HANG_DRIFT,
      0.05,
      -0.08,
      FREE_HANG,
      t - FREE_OUT,
    );
  }
  return cubicHermite(
    APEX_DISTANCE + HANG_DRIFT,
    DROP_PINCH_DISTANCE,
    -0.08,
    -CONTACT_SPEED,
    FREE_BACK,
    t - FREE_OUT - FREE_HANG,
  );
};

const NOISE_GLSL = /* glsl */ `
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(
            i.z + vec4(0.0, i1.z, i2.z, 1.0))
          + i.y + vec4(0.0, i1.y, i2.y, 1.0))
          + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(
    dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)
  ));
  p0 *= norm.x;
  p1 *= norm.y;
  p2 *= norm.z;
  p3 *= norm.w;
  vec4 m = max(0.6 - vec4(
    dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)
  ), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(
    dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)
  ));
}
`;

const FULLSCREEN_VERTEX_SHADER = /* glsl */ `
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const BLOOD_FRAGMENT_SHADER = /* glsl */ `
uniform vec2 uResolution;
uniform float uRadiusPx;
uniform float uTime;
uniform float uCoreRadius;
uniform float uSpin;
uniform vec3 uLobeAngles;
uniform vec3 uLobePulses;
uniform vec3 uImpact;

uniform float uDropMode0;
uniform vec3 uDropPos0;
uniform vec4 uDropTail0;
uniform float uDropNeck0;
uniform float uDropRadius0;
uniform float uDropStretch0;
uniform vec3 uDropBulge0;
uniform vec3 uDropWave0;
uniform vec3 uDropSeed0;

uniform float uDropMode1;
uniform vec3 uDropPos1;
uniform vec4 uDropTail1;
uniform float uDropNeck1;
uniform float uDropRadius1;
uniform float uDropStretch1;
uniform vec3 uDropBulge1;
uniform vec3 uDropWave1;
uniform vec3 uDropSeed1;

${NOISE_GLSL}

const float SDF_INF = 10.0;
const float PI = 3.14159265359;

float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

float sminWeight(float a, float b, float k) {
  return clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
}

float angularDelta(float a, float b) {
  return mod(a - b + PI, PI * 2.0) - PI;
}

float lobeBump(float localAngle, float angle, float pulse) {
  float da = angularDelta(localAngle, angle);
  float width = 0.58 - 0.13 * pulse;
  return (0.012 + 0.06 * pulse * pulse) *
    exp(-0.5 * da * da / (width * width));
}

float blobRadius(float angle) {
  float local = angle - uSpin;
  float r = uCoreRadius;
  r += 0.013 * sin(2.0 * local + 0.55 + uTime * 0.19);
  r += 0.01 * cos(3.0 * local - 1.15 + uTime * 0.15);
  r += 0.005 * sin(5.0 * local + 2.1 - uTime * 0.24);
  r += lobeBump(local, uLobeAngles.x, uLobePulses.x);
  r += lobeBump(local, uLobeAngles.y, uLobePulses.y);
  r += lobeBump(local, uLobeAngles.z, uLobePulses.z);
  r *= 1.0 + uImpact.y * cos(2.0 * angularDelta(angle, uImpact.x));

  float width0 = max(uDropBulge0.z, 0.05);
  float da0 = angularDelta(angle, uDropBulge0.x);
  r += uDropBulge0.y * exp(-0.5 * da0 * da0 / (width0 * width0));
  float width1 = max(uDropBulge1.z, 0.05);
  float da1 = angularDelta(angle, uDropBulge1.x);
  r += uDropBulge1.y * exp(-0.5 * da1 * da1 / (width1 * width1));

  float waveDa0 = angularDelta(angle, uDropWave0.x);
  r += uDropWave0.y * exp(-0.5 * waveDa0 * waveDa0 / 0.64) *
    cos(5.0 * waveDa0 - uDropWave0.z);
  float waveDa1 = angularDelta(angle, uDropWave1.x);
  r += uDropWave1.y * exp(-0.5 * waveDa1 * waveDa1 / 0.64) *
    cos(5.0 * waveDa1 - uDropWave1.z);
  return max(r, 0.55);
}

float bodySdf(vec2 p) {
  return length(p) - blobRadius(atan(p.y, p.x));
}

float taperedCapsule(
  vec2 p,
  vec2 a,
  vec2 b,
  float radiusA,
  float radiusB
) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float len = max(length(ba), 1e-5);
  float proj = dot(pa, ba) / len;
  if (proj <= 0.0) return length(pa) - radiusA;
  if (proj >= len) return length(p - b) - radiusB;
  float t = proj / len;
  vec2 axis = ba / len;
  vec2 across = pa - axis * proj;
  return length(across) - mix(radiusA, radiusB, t);
}

float taperedCapsuleScale(
  vec2 p,
  vec2 a,
  vec2 b,
  float radiusA,
  float radiusB
) {
  vec2 ba = b - a;
  float len2 = max(dot(ba, ba), 1e-10);
  float t = clamp(dot(p - a, ba) / len2, 0.0, 1.0);
  return mix(radiusA, radiusB, t);
}

float headSdf(
  vec2 p,
  vec2 pos,
  vec2 dir,
  float radius,
  float stretch
) {
  vec2 rel = p - pos;
  float along = dot(rel, dir);
  float across = dot(rel, vec2(-dir.y, dir.x));
  float sx = 1.0 + stretch;
  float sy = 1.0 / sqrt(max(sx, 0.3));
  vec2 scaled = vec2(
    along / (radius * sx),
    across / (radius * sy)
  );
  return (length(scaled) - 1.0) * radius * min(sx, sy);
}

float dropSdf(
  vec2 p,
  float mode,
  vec2 pos,
  vec4 tail,
  float neckRadius,
  float headRadius,
  float stretch,
  out float localScale
) {
  if (mode < 0.5) {
    localScale = 1.0;
    return SDF_INF;
  }
  vec2 dir = normalize(tail.xy + vec2(1e-5, 0.0));
  float head = headSdf(p, pos, dir, headRadius, stretch);
  float headScale = headRadius * 0.92;
  if (mode < 1.5) {
    float maxRadius = max(tail.z, max(neckRadius, tail.w));
    if (maxRadius > 2e-5) {
      vec2 mid = mix(tail.xy, pos, 0.56);
      float dA = taperedCapsule(p, tail.xy, mid, tail.z, neckRadius);
      float dB = taperedCapsule(p, mid, pos, neckRadius, tail.w);
      float bridgeK = clamp(neckRadius * 0.9, 0.002, 0.016);
      float bridge = smin(dA, dB, bridgeK);
      float wA = sminWeight(dA, dB, bridgeK);
      float scaleA = taperedCapsuleScale(
        p, tail.xy, mid, tail.z, neckRadius
      );
      float scaleB = taperedCapsuleScale(
        p, mid, pos, neckRadius, tail.w
      );
      float bridgeScale = mix(scaleB, scaleA, wA);
      float joinK = clamp(neckRadius * 1.5, 0.003, 0.055);
      float wBridge = sminWeight(bridge, head, joinK);
      localScale = mix(headScale, bridgeScale, wBridge);
      return smin(bridge, head, joinK);
    }
  }
  localScale = headScale;
  return head;
}

float sceneShape(
  vec2 p,
  out float localScale,
  out vec2 dropWeights
) {
  float baseRadius = blobRadius(atan(p.y, p.x));
  float d = length(p) - baseRadius;
  float scale = baseRadius;
  dropWeights = vec2(0.0);

  if (uDropMode0 > 0.5) {
    float dropScale;
    float dd = dropSdf(
      p, uDropMode0, uDropPos0.xy, uDropTail0,
      uDropNeck0, uDropRadius0, uDropStretch0, dropScale
    );
    float bodyK = clamp(uDropTail0.z * 0.75, 0.004, 0.14);
    float w = sminWeight(d, dd, bodyK);
    scale = mix(dropScale, scale, w);
    dropWeights.x = 1.0 - w;
    d = smin(d, dd, bodyK);
  }
  if (uDropMode1 > 0.5) {
    float dropScale;
    float dd = dropSdf(
      p, uDropMode1, uDropPos1.xy, uDropTail1,
      uDropNeck1, uDropRadius1, uDropStretch1, dropScale
    );
    float bodyK = clamp(uDropTail1.z * 0.75, 0.004, 0.14);
    float w = sminWeight(d, dd, bodyK);
    scale = mix(dropScale, scale, w);
    dropWeights.y = 1.0 - w;
    d = smin(d, dd, bodyK);
  }

  localScale = max(scale, 0.004);
  return d;
}

vec3 dropTextureCoord(
  vec2 p,
  vec2 pos,
  vec4 tail,
  float radius,
  float stretch,
  float depth,
  vec3 seed
) {
  vec2 dir = normalize(tail.xy + vec2(1e-5, 0.0));
  vec2 rel = p - pos;
  float along = dot(rel, dir);
  float across = dot(rel, vec2(-dir.y, dir.x));
  float sx = 1.0 + stretch;
  float sy = 1.0 / sqrt(max(sx, 0.3));
  float rr = max(radius, 0.02);
  vec3 local = vec3(
    along / (rr * sx),
    across / (rr * sy),
    depth
  );
  return local * 0.34 + seed;
}

float softLobe(
  vec3 d,
  vec3 dir,
  vec3 upHint,
  vec2 size,
  float soft,
  float bend
) {
  dir = normalize(dir);
  vec3 right = normalize(cross(upHint, dir));
  vec3 up = cross(dir, right);
  float front = dot(d, dir);
  if (front <= 0.001) return 0.0;
  vec2 uv = vec2(dot(d, right), dot(d, up)) / front;
  uv.x += bend * uv.y * uv.y;
  float f = length(uv / size);
  return 1.0 - smoothstep(1.0 - soft, 1.0 + soft, f);
}

vec3 environmentColor(vec3 d) {
  vec3 base = mix(
    vec3(0.004, 0.002, 0.003),
    vec3(0.034, 0.035, 0.044),
    smoothstep(-0.5, 0.8, d.y)
  );

  float keyHalo = softLobe(
    d, vec3(-0.50, 0.66, 0.56), vec3(0.0, 1.0, 0.0),
    vec2(0.32, 0.19), 0.9, 0.0
  );
  base += vec3(1.0, 0.92, 0.90) * keyHalo * 2.6;

  float keyCore = softLobe(
    d, vec3(-0.50, 0.66, 0.56), vec3(0.0, 1.0, 0.0),
    vec2(0.13, 0.065), 0.7, 0.0
  );
  base += vec3(1.0, 0.96, 0.94) * keyCore * 13.0;

  float leftStrip = softLobe(
    d, vec3(-0.77, 0.02, -0.64), vec3(0.0, 1.0, 0.0),
    vec2(0.036, 0.18), 0.75, 1.15
  );
  base += vec3(1.0, 0.9, 0.88) * leftStrip * 6.5;

  float lowerGlint = softLobe(
    d, vec3(0.72, -0.32, -0.62), vec3(0.0, 1.0, 0.0),
    vec2(0.085, 0.055), 0.75, 0.0
  );
  base += vec3(0.95, 0.83, 0.80) * lowerGlint * 5.5;

  return base;
}

vec3 plasmaInterior(
  vec3 p,
  vec3 rd,
  float t,
  out vec3 speckles
) {
  vec3 baseAcc = vec3(0.0);
  vec3 sparkAcc = vec3(0.0);
  float trans = 1.0;
  vec3 rp = p;

  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    rp += rd * (0.11 + 0.055 * fi);

    float flow = snoise(rp * 2.25 + vec3(0.0, t * 0.11, 0.0));
    float detail = snoise(
      rp * 5.2 + vec3(flow * 1.4, -t * 0.08, t * 0.05) + 2.7
    );
    float cloud = smoothstep(-0.25, 0.65, flow * 0.72 + detail * 0.38);
    float clot = smoothstep(
      0.05, 0.72, -flow * 0.72 + detail * 0.55 + 0.12
    );
    float density = mix(0.15, 0.42, cloud);

    vec3 cellBase = mix(
      vec3(0.078, 0.0008, 0.0028),
      vec3(0.006, 0.00005, 0.0003),
      clot
    );
    cellBase *= 0.38 + 0.55 * cloud;
    baseAcc += trans * cellBase * density;
    trans *= 1.0 - density * 0.4;

    float gFine = snoise(
      rp * 48.0 + vec3(11.0, 3.0 + t * 0.12, 7.0)
    );
    float gCoarse = snoise(
      rp * 27.0 + vec3(3.0, 9.0, 1.0 - t * 0.1)
    );
    float dotFine = smoothstep(0.40, 0.54, gFine);
    float dotCoarse = smoothstep(0.48, 0.62, gCoarse);
    float densityMask = (1.0 - clot * 0.78) * (0.32 + 0.88 * cloud);
    float dots = (dotFine * 1.3 + dotCoarse * 0.95) * densityMask;
    float warm = smoothstep(0.1, 0.75, detail * 0.55 + gCoarse * 0.55);
    vec3 dotCol = mix(
      vec3(1.85, 0.008, 0.018),
      vec3(1.7, 0.052, 0.038),
      warm
    );
    sparkAcc += trans * dotCol * dots * (1.0 - 0.08 * fi);
  }

  baseAcc += trans * vec3(0.006, 0.00008, 0.0004);
  speckles = sparkAcc;
  return baseAcc;
}

void main() {
  vec2 p2 = (gl_FragCoord.xy - 0.5 * uResolution) / uRadiusPx;
  if (dot(p2, p2) > 4.75) discard;

  float localScale;
  vec2 dropWeights;
  float dScene = sceneShape(p2, localScale, dropWeights);
  float fw = max(fwidth(dScene), 1e-4);
  float coverage = 1.0 - smoothstep(-fw * 0.65, fw * 0.65, dScene);
  if (coverage <= 0.002) discard;

  const float ge = 0.0035;
  float gradScale;
  vec2 gradWeights;
  float gx = sceneShape(
    p2 + vec2(ge, 0.0), gradScale, gradWeights
  ) - dScene;
  float gy = sceneShape(
    p2 + vec2(0.0, ge), gradScale, gradWeights
  ) - dScene;
  vec2 g2 = vec2(gx, gy);
  float gl = length(g2);
  if (gl < 1e-5) g2 = normalize(p2 + vec2(1e-4, 0.0));
  else g2 /= gl;

  float inside = max(-dScene, 0.0);
  float rho = clamp(inside / max(localScale, 0.004), 0.0, 1.0);
  float depth = sqrt(max(0.0, 2.0 * rho - rho * rho));
  float cosN = 1.0 - rho;
  vec3 N = normalize(vec3(
    g2 * max(cosN, 0.0),
    max(depth, 1e-4)
  ));
  vec3 V = vec3(0.0, 0.0, 1.0);
  float NoV = clamp(N.z, 0.0, 1.0);
  float edgeWide = pow(1.0 - NoV, 2.2);
  float edgeTight = pow(1.0 - NoV, 4.6);

  float dropW = clamp(dropWeights.x + dropWeights.y, 0.0, 1.0);
  float texW = smoothstep(0.12, 0.88, dropW);

  float spinC = cos(uSpin);
  float spinS = sin(uSpin);
  vec2 invP = vec2(
    spinC * p2.x + spinS * p2.y,
    -spinS * p2.x + spinC * p2.y
  );
  vec3 qCoord = vec3(invP, depth);
  if (texW > 0.001) {
    vec3 qTop = vec3(0.0);
    if (uDropMode0 > 0.5 && dropWeights.x > 0.0005) {
      qTop += dropTextureCoord(
        p2, uDropPos0.xy, uDropTail0, uDropRadius0,
        uDropStretch0, depth, uDropSeed0
      ) * dropWeights.x;
    }
    if (uDropMode1 > 0.5 && dropWeights.y > 0.0005) {
      qTop += dropTextureCoord(
        p2, uDropPos1.xy, uDropTail1, uDropRadius1,
        uDropStretch1, depth, uDropSeed1
      ) * dropWeights.y;
    }
    qTop /= max(dropWeights.x + dropWeights.y, 1e-4);
    qCoord = mix(qCoord, qTop, texW);
  }

  vec3 rdIn = refract(vec3(0.0, 0.0, -1.0), N, 1.0 / 1.35);
  if (dot(rdIn, rdIn) < 0.0001) rdIn = vec3(0.0, 0.0, -1.0);
  vec2 invRd = vec2(
    spinC * rdIn.x + spinS * rdIn.y,
    -spinS * rdIn.x + spinC * rdIn.y
  );
  vec3 rdCoord = normalize(
    mix(vec3(invRd, rdIn.z), rdIn, texW)
  );

  vec3 speckles;
  vec3 interior = plasmaInterior(qCoord, rdCoord, uTime, speckles);

  vec3 Lkey = normalize(vec3(-0.50, 0.65, 0.57));
  float keyDot = dot(N, Lkey);
  float wrap = clamp((keyDot + 0.55) / 1.55, 0.0, 1.0);
  float litSide = smoothstep(-0.35, 0.65, keyDot);
  float coreShade = mix(0.24, 1.0, smoothstep(0.0, 0.9, 1.0 - NoV));
  float brightLit = smoothstep(0.58, 0.95, litSide);

  vec3 color = interior * (0.42 + 0.74 * wrap) * coreShade;
  vec3 speckLight = mix(
    vec3(1.0),
    vec3(1.18, 1.34, 1.3),
    brightLit
  );
  color += speckles * (0.46 + 0.96 * wrap) *
    mix(0.55, 1.12, edgeWide) * speckLight;
  color += vec3(0.012, 0.0002, 0.0008) * (0.35 + 0.45 * wrap);
  color += speckles * 0.12 * dropW;

  vec3 hotRim = vec3(1.18, 0.012, 0.03);
  vec3 paleRim = vec3(1.06, 0.56, 0.58);
  vec3 rimColor = mix(
    hotRim,
    paleRim,
    smoothstep(0.22, 0.92, litSide)
  );
  float rimVar = 0.76 + 0.24 * snoise(
    qCoord * 3.4 + vec3(uTime * 0.07, 0.0, 0.0)
  );
  float rimIntensity = (edgeWide * 0.1 + edgeTight * 0.82) * rimVar;
  rimIntensity *= 1.04;
  color += rimColor * rimIntensity;

  vec3 R = reflect(-V, N);
  vec3 env = environmentColor(R);
  float F = 0.03 + 0.97 * pow(1.0 - NoV, 5.0);
  vec3 refl = env * F;

  vec3 Hkey = normalize(Lkey + V);
  float ndh = clamp(dot(N, Hkey), 0.0, 1.0);
  float tight = pow(ndh, 180.0);
  float broad = pow(ndh, 26.0);
  refl += vec3(1.0, 0.95, 0.92) * (
    tight * mix(1.35, 0.95, dropW) + broad * 0.065
  );
  color += refl;

  color *= 1.05;

  color = max(color, vec3(0.0));
  vec3 mapped = (color * (2.51 * color + 0.03)) / (
    color * (2.43 * color + 0.59) + 0.14
  );
  mapped = pow(clamp(mapped, 0.0, 1.0), vec3(1.0 / 2.2));
  float dither = fract(
    sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453
  ) - 0.5;
  mapped += dither / 255.0;
  gl_FragColor = vec4(mapped * coverage, coverage);
}
`;

const MASS_EXTENT = 2.2;

const effectivePixelRatio = (): number => {
  const dpr = window.devicePixelRatio || 1;
  const cap = window.matchMedia("(pointer: coarse)").matches ? 1.2 : 1.35;
  return Math.min(cap, Math.max(1, dpr));
};

export default function ThemeBloodMassScene() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({
        canvas,
        alpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        premultipliedAlpha: true,
      });
    } catch {
      return;
    }
    renderer.setClearColor(0x000000, 0);

    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const geometry = new PlaneGeometry(2, 2);
    const uniforms = {
      uResolution: { value: new Vector2(1, 1) },
      uRadiusPx: { value: 1 },
      uTime: { value: 0 },
      uCoreRadius: { value: CORE_RADIUS },
      uSpin: { value: 0 },
      uLobeAngles: {
        value: new Vector3(
          ...LOBE_SPECS.map((spec) =>
            Math.atan2(spec.dir.y, spec.dir.x),
          ),
        ),
      },
      uLobePulses: { value: new Vector3() },
      uImpact: { value: new Vector3(0, 0, 0) },
      uDropMode0: { value: 0 },
      uDropPos0: { value: new Vector3() },
      uDropTail0: { value: new Vector4() },
      uDropNeck0: { value: 0 },
      uDropRadius0: { value: 0.1 },
      uDropStretch0: { value: 0 },
      uDropBulge0: { value: new Vector3(0, 0, 0.3) },
      uDropWave0: { value: new Vector3(0, 0, 0) },
      uDropSeed0: { value: new Vector3() },
      uDropMode1: { value: 0 },
      uDropPos1: { value: new Vector3() },
      uDropTail1: { value: new Vector4() },
      uDropNeck1: { value: 0 },
      uDropRadius1: { value: 0.1 },
      uDropStretch1: { value: 0 },
      uDropBulge1: { value: new Vector3(0, 0, 0.3) },
      uDropWave1: { value: new Vector3(0, 0, 0) },
      uDropSeed1: { value: new Vector3() },
    };
    const material = new ShaderMaterial({
      uniforms,
      vertexShader: FULLSCREEN_VERTEX_SHADER,
      fragmentShader: BLOOD_FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      premultipliedAlpha: true,
    });
    const quad = new Mesh(geometry, material);
    quad.frustumCulled = false;
    scene.add(quad);

    const dropModeUniforms = [uniforms.uDropMode0, uniforms.uDropMode1];
    const dropPosUniforms = [uniforms.uDropPos0, uniforms.uDropPos1];
    const dropTailUniforms = [uniforms.uDropTail0, uniforms.uDropTail1];
    const dropNeckUniforms = [uniforms.uDropNeck0, uniforms.uDropNeck1];
    const dropRadiusUniforms = [uniforms.uDropRadius0, uniforms.uDropRadius1];
    const dropStretchUniforms = [
      uniforms.uDropStretch0,
      uniforms.uDropStretch1,
    ];
    const dropBulgeUniforms = [uniforms.uDropBulge0, uniforms.uDropBulge1];
    const dropWaveUniforms = [uniforms.uDropWave0, uniforms.uDropWave1];
    const dropSeedUniforms = [uniforms.uDropSeed0, uniforms.uDropSeed1];

    let width = Math.max(1, window.innerWidth);
    let height = Math.max(1, window.innerHeight);
    let pixelRatio = effectivePixelRatio();
    let canvasCssSize = 1;
    let baseRadiusCss = 1;
    let elapsed = 0;
    let lastTime = 0;
    let rafId = 0;
    let running = false;
    let contextLost = false;
    let nextSpawnAllowed = 0;

    const lobePulses: [number, number, number] = [0, 0, 0];
    const previousPulses: [number, number, number] = [-1, -1, -1];
    const droplets: DropletSlot[] = Array.from(
      { length: MAX_DROPLETS },
      () => ({
        active: false,
        lobeIndex: 0,
        phase: "grow",
        phaseAge: 0,
        radius: 0.1,
        seed: new Vector3(),
        freeAngle: 0,
        tangentialSpeed: 0,
        pinchAngle: 0,
        contactAngle: 0,
        contactRadius: DROP_PINCH_DISTANCE,
        contactInwardSpeed: 0,
        absorbStartRadius: DROP_BULGE_DISTANCE,
      }),
    );

    const motionQuery = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    );

    const updateLobes = (time: number) => {
      for (let i = 0; i < LOBE_SPECS.length; i++) {
        const spec = LOBE_SPECS[i];
        const pulse =
          0.5 + 0.5 * Math.sin(time * spec.rate + spec.phase);
        lobePulses[i] = pulse;
        uniforms.uLobePulses.value.setComponent(i, pulse);
      }
    };

    const syncLayout = () => {
      width = Math.max(1, window.innerWidth);
      height = Math.max(1, window.innerHeight);
      pixelRatio = effectivePixelRatio();

      const shortSide = Math.min(width, height);
      const baseDiameterPx = Math.min(510, shortSide * 0.42);
      baseRadiusCss = baseDiameterPx * 0.5;
      canvasCssSize = Math.max(
        2,
        Math.ceil(baseRadiusCss * 2 * MASS_EXTENT),
      );

      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(canvasCssSize, canvasCssSize, false);
      canvas.style.width = `${canvasCssSize}px`;
      canvas.style.height = `${canvasCssSize}px`;

      const scale = canvas.width / canvasCssSize;
      uniforms.uResolution.value.set(canvas.width, canvas.height);
      uniforms.uRadiusPx.value = baseRadiusCss * scale;
    };

    const resetPulseHistory = (time: number) => {
      for (let i = 0; i < LOBE_SPECS.length; i++) {
        const spec = LOBE_SPECS[i];
        previousPulses[i] =
          0.5 + 0.5 * Math.sin(time * spec.rate + spec.phase);
      }
    };

    const deactivateDroplet = (drop: DropletSlot) => {
      drop.active = false;
      drop.phase = "grow";
      drop.phaseAge = 0;
    };

    const deactivateAllDroplets = () => {
      for (const drop of droplets) deactivateDroplet(drop);
    };

    const spawnDroplet = (lobeIndex: number): boolean => {
      let activeCount = 0;
      let busy = false;
      for (const drop of droplets) {
        if (!drop.active) continue;
        activeCount++;
        if (
          drop.phase === "grow" ||
          drop.phase === "stretch" ||
          drop.phase === "merge"
        ) {
          busy = true;
        }
      }
      if (activeCount >= MAX_DROPLETS || busy) return false;

      const drop = droplets.find((candidate) => !candidate.active);
      if (!drop) return false;

      drop.active = true;
      drop.lobeIndex = lobeIndex;
      drop.phase = "grow";
      drop.phaseAge = 0;
      drop.radius = 0.145 + Math.random() * 0.025;
      drop.tangentialSpeed = 0;
      drop.seed.set(
        3.1 + Math.random() * 29,
        5.3 + Math.random() * 19,
        7.7 + Math.random() * 23,
      );
      drop.freeAngle = 0;
      drop.pinchAngle = 0;
      drop.contactAngle = 0;
      drop.contactRadius = DROP_PINCH_DISTANCE;
      drop.contactInwardSpeed = CONTACT_SPEED;
      drop.absorbStartRadius = DROP_BULGE_DISTANCE;
      return true;
    };

    const advanceDroplets = (time: number, dt: number) => {
      if (dt <= 0) return;

      for (const drop of droplets) {
        if (!drop.active) continue;
        drop.phaseAge += dt;

        if (drop.phase === "grow" && drop.phaseAge >= GROW_DURATION) {
          drop.phaseAge -= GROW_DURATION;
          drop.phase = "stretch";
        }

        if (
          drop.phase === "stretch" &&
          drop.phaseAge >= STRETCH_DURATION
        ) {
          const over = drop.phaseAge - STRETCH_DURATION;
          const spin = massSpin(time);
          const spec = LOBE_SPECS[drop.lobeIndex];
          const angle =
            spin +
            Math.atan2(spec.dir.y, spec.dir.x) +
            spec.spawnOffset;
          drop.pinchAngle = angle;
          drop.freeAngle = angle;
          drop.tangentialSpeed =
            massSpinRate(time) * DROP_PINCH_DISTANCE;
          drop.phase = "free";
          drop.phaseAge = over;
        }

        if (drop.phase === "free") {
          const radius = freeFlightRadius(drop.phaseAge);
          drop.freeAngle +=
            drop.tangentialSpeed / Math.max(radius, 0.6) * dt;
          if (drop.phaseAge >= FREE_TOTAL) {
            drop.contactAngle = drop.freeAngle;
            drop.contactRadius = DROP_PINCH_DISTANCE;
            drop.contactInwardSpeed = CONTACT_SPEED;
            drop.phase = "merge";
            drop.phaseAge -= FREE_TOTAL;
          }
        }

        if (
          drop.phase === "merge" &&
          drop.phaseAge >= MERGE_DURATION
        ) {
          const t = MERGE_DURATION;
          const rEnd =
            drop.contactRadius -
            drop.contactInwardSpeed * t -
            0.5 * MERGE_ACCEL * t * t;
          drop.absorbStartRadius = Math.max(
            0.84,
            Math.min(DROP_BULGE_DISTANCE, rEnd),
          );
          drop.phase = "absorb";
          drop.phaseAge -= MERGE_DURATION;
        }

        if (
          drop.phase === "absorb" &&
          drop.phaseAge >= ABSORB_DURATION
        ) {
          deactivateDroplet(drop);
        }
      }

      if (time >= nextSpawnAllowed) {
        for (let i = 0; i < LOBE_SPECS.length; i++) {
          const crossed =
            previousPulses[i] < SPAWN_THRESHOLD &&
            lobePulses[i] >= SPAWN_THRESHOLD;
          if (crossed && spawnDroplet(i)) {
            nextSpawnAllowed = time + SPAWN_SPACING;
            break;
          }
        }
      }
      for (let i = 0; i < LOBE_SPECS.length; i++) {
        previousPulses[i] = lobePulses[i];
      }
    };

    const resetDropletUniforms = (index: number) => {
      dropModeUniforms[index].value = 0;
      dropPosUniforms[index].value.set(0, 0, 0);
      dropTailUniforms[index].value.set(0, 0, 0, 0);
      dropNeckUniforms[index].value = 0;
      dropRadiusUniforms[index].value = 0.1;
      dropStretchUniforms[index].value = 0;
      dropBulgeUniforms[index].value.set(0, 0, 0.3);
      dropWaveUniforms[index].value.set(0, 0, 0);
      dropSeedUniforms[index].value.set(0, 0, 0);
    };

    const updateDropletUniforms = (spin: number) => {
      let impactAngle = 0;
      let impactAmplitude = 0;

      for (let i = 0; i < droplets.length; i++) {
        const drop = droplets[i];
        if (!drop.active) {
          resetDropletUniforms(i);
          continue;
        }

        const spec = LOBE_SPECS[drop.lobeIndex];
        const localAngle =
          Math.atan2(spec.dir.y, spec.dir.x) + spec.spawnOffset;
        const attachMax = drop.radius * 0.62;
        const neckMax = drop.radius * 0.98;

        let x = 0;
        let y = 0;
        let anchorAngle = 0;
        let baseRadius = 0;
        let neckRadius = 0;
        let attachRadius = 0;
        let dropletRadius = drop.radius;
        let stretch = 0;
        let bulgeAngle = 0;
        let bulgeHeight = 0;
        let bulgeWidth = 0.3;
        let waveAngle = 0;
        let waveAmp = 0;
        let wavePhase = 0;
        let connected = false;
        let wobble = 0;

        if (drop.phase === "grow") {
          const u = clamp01(drop.phaseAge / GROW_DURATION);
          const grow = smoothstep(0, 1, u);
          const angle = spin + localAngle;
          const distance = cubicHermite(
            DROP_START_DISTANCE,
            DROP_BULGE_DISTANCE,
            0,
            V_GROW_END,
            GROW_DURATION,
            drop.phaseAge,
          );
          x = Math.cos(angle) * distance;
          y = Math.sin(angle) * distance;
          anchorAngle = angle;
          baseRadius = NECK_RADIUS * grow;
          neckRadius = neckMax * smoothstep(0, 0.92, u);
          attachRadius = attachMax * grow;
          dropletRadius =
            drop.radius *
            mixNumber(0.45, 1, smoothstep(0, 0.9, u));
          bulgeAngle = angle;
          bulgeHeight = BULGE_GROW * smoothstep(0, 1, u);
          bulgeWidth = mixNumber(0.46, 0.32, grow);
          connected = true;
        } else if (drop.phase === "stretch") {
          const u = clamp01(drop.phaseAge / STRETCH_DURATION);
          const remain = Math.sqrt(Math.max(0, 1 - u * u));
          const angle = spin + localAngle;
          const distance = cubicHermite(
            DROP_BULGE_DISTANCE,
            DROP_PINCH_DISTANCE,
            V_GROW_END,
            V_PINCH,
            STRETCH_DURATION,
            drop.phaseAge,
          );
          x = Math.cos(angle) * distance;
          y = Math.sin(angle) * distance;
          anchorAngle = angle;
          baseRadius =
            BASE_MIN + (NECK_RADIUS - BASE_MIN) * remain;
          neckRadius =
            NECK_MIN + (neckMax - NECK_MIN) * remain;
          attachRadius =
            ATTACH_MIN + (attachMax - ATTACH_MIN) * remain;
          bulgeAngle = angle;
          bulgeHeight =
            BULGE_GROW * remain +
            BULGE_DIMPLE * (1 - remain);
          bulgeWidth = mixNumber(0.32, 0.2, smoothstep(0, 1, u));
          stretch = 0.38 * Math.pow(u, 1.8);
          connected = true;
        } else if (drop.phase === "free") {
          const t = Math.min(FREE_TOTAL, drop.phaseAge);
          const radius = freeFlightRadius(t);
          const angle = drop.freeAngle;
          x = Math.cos(angle) * radius;
          y = Math.sin(angle) * radius;
          anchorAngle = angle;

          const approach = 1 - smoothstep(
            DROP_PINCH_DISTANCE,
            1.74,
            radius,
          );
          const recoilWeight = Math.exp(-t * 3.2);
          const recoil =
            BULGE_DIMPLE * recoilWeight * Math.cos(t * 10.5);
          const suckX =
            Math.cos(drop.pinchAngle) * recoilWeight * 0.4 +
            Math.cos(angle) * approach * 4;
          const suckY =
            Math.sin(drop.pinchAngle) * recoilWeight * 0.4 +
            Math.sin(angle) * approach * 4;
          bulgeAngle = Math.atan2(suckY, suckX);
          bulgeHeight = recoil + BULGE_SUCTION * approach;
          const wide = mixNumber(
            0.22,
            0.3,
            1 - Math.exp(-t * 2),
          );
          bulgeWidth = mixNumber(wide, 0.28, approach);

          const returnStart = FREE_OUT + FREE_HANG;
          const returnProgress = smoothstep(
            0,
            FREE_BACK * 0.82,
            t - returnStart,
          );
          const ring =
            0.38 * Math.exp(-t * 4.2) * Math.cos(t * 13.5) +
            0.07 * Math.exp(-t * 1.3) * Math.sin(t * 5);
          stretch = ring - 0.32 * returnProgress;

          waveAngle = drop.pinchAngle;
          waveAmp =
            0.018 *
            (1 - Math.exp(-t * 30)) *
            Math.exp(-t * 3.2);
          wavePhase = t * 14;

          if (t >= FREE_TOTAL - FREE_LINK) {
            const link = smoothstep(
              FREE_TOTAL - FREE_LINK,
              FREE_TOTAL,
              t,
            );
            baseRadius = CONTACT_BASE * link;
            neckRadius = CONTACT_NECK * link;
            attachRadius = CONTACT_ATTACH * link;
            connected = link > 0.002;
          }
        } else if (drop.phase === "merge") {
          const t = drop.phaseAge;
          const u = clamp01(t / MERGE_DURATION);
          const angle = drop.contactAngle;
          const dx = Math.cos(angle);
          const dy = Math.sin(angle);
          const distance = Math.max(
            0.9,
            drop.contactRadius -
              drop.contactInwardSpeed * t -
              0.5 * MERGE_ACCEL * t * t,
          );
          x = dx * distance;
          y = dy * distance;
          anchorAngle = angle;

          const grow = Math.pow(u, 0.8);
          baseRadius =
            CONTACT_BASE + (NECK_RADIUS - CONTACT_BASE) * grow;
          neckRadius =
            CONTACT_NECK + (neckMax - CONTACT_NECK) * grow;
          attachRadius =
            CONTACT_ATTACH + (attachMax - CONTACT_ATTACH) * grow;

          bulgeAngle = angle;
          bulgeHeight = mixNumber(
            BULGE_SUCTION,
            BULGE_PULL,
            smoothstep(0, 1, u),
          );
          bulgeWidth = mixNumber(
            0.28,
            0.24,
            smoothstep(0, 1, u),
          );
          stretch = mixNumber(-0.32, -0.34, smoothstep(0, 1, u));
          connected = true;

          waveAngle = angle;
          waveAmp =
            0.08 *
            (1 - Math.exp(-t * 16)) *
            Math.exp(-t * 1.35);
          wavePhase = t * 14;
          wobble =
            0.04 *
            (1 - Math.exp(-t * 10)) *
            Math.exp(-t * 2.1) *
            Math.cos(t * 11);
        } else {
          const t = drop.phaseAge;
          const u = clamp01(t / ABSORB_DURATION);
          const angle = drop.contactAngle;
          const dx = Math.cos(angle);
          const dy = Math.sin(angle);
          const startRadius = drop.absorbStartRadius;
          const delta = Math.min(
            0.22,
            Math.max(0.1, startRadius - 0.8),
          );
          const distance =
            startRadius - delta * (2 * u - u * u);
          x = dx * distance;
          y = dy * distance;
          anchorAngle = angle;

          const fade = 1 - smoothstep(0, 0.3, u);
          baseRadius = NECK_RADIUS * fade;
          neckRadius = neckMax * fade;
          attachRadius = attachMax * fade;
          dropletRadius =
            drop.radius *
            mixNumber(1, 0.45, smoothstep(0, 0.75, u));

          const tc = MERGE_DURATION + t;
          const fadeWave = 1 - smoothstep(0.72, 1, u);
          waveAngle = angle;
          waveAmp =
            0.08 *
            (1 - Math.exp(-tc * 16)) *
            Math.exp(-tc * 1.35) *
            fadeWave;
          wavePhase = tc * 14;

          bulgeAngle = angle;
          bulgeHeight =
            BULGE_PULL *
            Math.exp(-t * 3) *
            Math.cos(t * 13) *
            (1 - smoothstep(0.72, 1, u));
          bulgeWidth = mixNumber(
            0.24,
            0.46,
            smoothstep(0, 1, u),
          );
          stretch =
            -0.34 * Math.exp(-t * 3.4) * Math.cos(t * 5.5);
          connected = true;

          wobble =
            0.04 *
            (1 - Math.exp(-tc * 10)) *
            Math.exp(-tc * 2.2) *
            Math.cos(tc * 11) *
            fadeWave;
        }

        if (Math.abs(wobble) > Math.abs(impactAmplitude)) {
          impactAmplitude = wobble;
          impactAngle = drop.contactAngle;
        }

        const anchorX = Math.cos(anchorAngle) * ANCHOR_RADIUS;
        const anchorY = Math.sin(anchorAngle) * ANCHOR_RADIUS;

        dropModeUniforms[i].value = connected ? 1 : 2;
        dropPosUniforms[i].value.set(x, y, 0);
        dropTailUniforms[i].value.set(
          anchorX,
          anchorY,
          baseRadius,
          attachRadius,
        );
        dropNeckUniforms[i].value = neckRadius;
        dropRadiusUniforms[i].value = dropletRadius;
        dropStretchUniforms[i].value = stretch;
        dropBulgeUniforms[i].value.set(
          bulgeAngle,
          bulgeHeight,
          bulgeWidth,
        );
        dropWaveUniforms[i].value.set(
          waveAngle,
          waveAmp,
          wavePhase,
        );
        dropSeedUniforms[i].value.copy(drop.seed);
      }

      uniforms.uImpact.value.set(
        impactAngle,
        impactAmplitude,
        0,
      );
    };

    const updateScene = (
      time: number,
      dt: number,
      allowDroplets: boolean,
    ) => {
      const spin = massSpin(time);
      updateLobes(time);

      if (allowDroplets) {
        advanceDroplets(time, dt);
      } else {
        deactivateAllDroplets();
      }

      uniforms.uSpin.value = spin;
      uniforms.uTime.value = time;

      updateDropletUniforms(spin);
      renderer.render(scene, camera);
    };

    const stop = () => {
      running = false;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
    };

    const frame = (now: number) => {
      if (!running) return;
      const dt = Math.min(0.05, Math.max(0, (now - lastTime) / 1000));
      lastTime = now;
      elapsed += dt;
      updateScene(elapsed, dt, true);
      rafId = requestAnimationFrame(frame);
    };

    const start = () => {
      if (
        running ||
        motionQuery.matches ||
        document.hidden ||
        contextLost
      ) {
        return;
      }
      running = true;
      lastTime = performance.now();
      resetPulseHistory(elapsed);
      nextSpawnAllowed = Math.max(
        nextSpawnAllowed,
        elapsed + 0.15,
      );
      updateScene(elapsed, 0, true);
      rafId = requestAnimationFrame(frame);
    };

    const syncMotionPreference = () => {
      if (motionQuery.matches) {
        stop();
        updateScene(elapsed, 0, false);
      } else {
        start();
      }
    };

    const handleResize = () => {
      const nextWidth = Math.max(1, window.innerWidth);
      const nextHeight = Math.max(1, window.innerHeight);
      const nextPixelRatio = effectivePixelRatio();
      if (
        nextWidth === width &&
        nextHeight === height &&
        nextPixelRatio === pixelRatio
      ) {
        return;
      }
      syncLayout();
      updateScene(elapsed, 0, true);
    };

    const handleVisibility = () => {
      if (document.hidden) stop();
      else if (!motionQuery.matches) start();
      else updateScene(elapsed, 0, true);
    };

    const handleContextLost = (event: Event) => {
      event.preventDefault();
      contextLost = true;
      stop();
    };

    const handleContextRestored = () => {
      contextLost = false;
      updateScene(elapsed, 0, true);
      if (!motionQuery.matches) start();
    };

    syncLayout();
    if (motionQuery.matches) {
      elapsed = STATIC_TIME;
      updateScene(elapsed, 0, false);
    } else {
      elapsed = START_TIME;
      nextSpawnAllowed = elapsed + 0.3;
      start();
    }

    window.addEventListener("resize", handleResize);
    motionQuery.addEventListener?.("change", syncMotionPreference);
    document.addEventListener("visibilitychange", handleVisibility);
    canvas.addEventListener("webglcontextlost", handleContextLost);
    canvas.addEventListener("webglcontextrestored", handleContextRestored);

    return () => {
      stop();
      window.removeEventListener("resize", handleResize);
      motionQuery.removeEventListener?.("change", syncMotionPreference);
      document.removeEventListener("visibilitychange", handleVisibility);
      canvas.removeEventListener("webglcontextlost", handleContextLost);
      canvas.removeEventListener(
        "webglcontextrestored",
        handleContextRestored,
      );
      geometry.dispose();
      material.dispose();
      renderer.dispose();
      window.setTimeout(() => {
        if (!canvas.isConnected) renderer.forceContextLoss();
      }, 0);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-blood-mass="blood-dark"
      className="fixed left-1/2 top-1/2 z-0 -translate-x-1/2 -translate-y-1/2 pointer-events-none"
    />
  );
}
