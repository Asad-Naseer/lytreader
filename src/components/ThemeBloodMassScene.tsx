import { useEffect, useRef } from "react";
import {
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";

interface LobeSpec {
  dir: Vector3;
  rate: number;
  phase: number;
}

const CORE_RADIUS = 0.985;
const STATIC_TIME = 2.65;
const START_TIME = 4.4;
const ROTATION_SPEED = 0.14;

const LOBE_SPECS: readonly LobeSpec[] = [
  {
    dir: new Vector3(0.8, 0.56, 0.2).normalize(),
    rate: 0.68,
    phase: Math.PI / 2 - 1.15 * 0.68,
  },
  {
    dir: new Vector3(-0.85, 0.46, -0.16).normalize(),
    rate: 0.61,
    phase: Math.PI / 2 - 3.55 * 0.61,
  },
  {
    dir: new Vector3(-0.55, -0.79, 0.12).normalize(),
    rate: 0.76,
    phase: Math.PI / 2 - 6.15 * 0.76,
  },
];

const massSpin = (time: number): number =>
  time * ROTATION_SPEED + 0.05 * Math.sin(time * 0.33);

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

${NOISE_GLSL}

const float PI = 3.14159265359;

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
  return max(r, 0.55);
}

float sceneShape(vec2 p) {
  return length(p) - blobRadius(atan(p.y, p.x));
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
  if (dot(p2, p2) > 1.3225) discard;

  float localScale = max(blobRadius(atan(p2.y, p2.x)), 0.004);
  float dScene = sceneShape(p2);
  float fw = max(fwidth(dScene), 1e-4);
  float coverage = 1.0 - smoothstep(-fw * 0.65, fw * 0.65, dScene);
  if (coverage <= 0.002) discard;

  const float ge = 0.0035;
  float gx = sceneShape(p2 + vec2(ge, 0.0)) - dScene;
  float gy = sceneShape(p2 + vec2(0.0, ge)) - dScene;
  vec2 g2 = vec2(gx, gy);
  float gl = length(g2);
  if (gl < 1e-5) g2 = normalize(p2 + vec2(1e-4, 0.0));
  else g2 /= gl;

  float inside = max(-dScene, 0.0);
  float rho = clamp(inside / localScale, 0.0, 1.0);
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

  float spinC = cos(uSpin);
  float spinS = sin(uSpin);
  vec2 invP = vec2(
    spinC * p2.x + spinS * p2.y,
    -spinS * p2.x + spinC * p2.y
  );
  vec3 qCoord = vec3(invP, depth);

  vec3 rdIn = refract(vec3(0.0, 0.0, -1.0), N, 1.0 / 1.35);
  if (dot(rdIn, rdIn) < 0.0001) rdIn = vec3(0.0, 0.0, -1.0);
  vec2 invRd = vec2(
    spinC * rdIn.x + spinS * rdIn.y,
    -spinS * rdIn.x + spinC * rdIn.y
  );
  vec3 rdCoord = normalize(vec3(invRd, rdIn.z));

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
    tight * 1.35 + broad * 0.065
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

// Blob radius peaks at ~1.08; 1.15 leaves margin for antialiased edges while
// cutting rasterized fragments by ~3.6x versus the old 2.2 extent.
const MASS_EXTENT = 1.15;
const COARSE_FRAME_INTERVAL_MS = 1000 / 30;

const effectivePixelRatio = (coarsePointer: boolean): number => {
  const dpr = window.devicePixelRatio || 1;
  const cap = coarsePointer ? 1.2 : 1.35;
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

    let width = Math.max(1, window.innerWidth);
    let height = Math.max(1, window.innerHeight);
    const coarsePointerQuery = window.matchMedia("(pointer: coarse)");
    let pixelRatio = effectivePixelRatio(coarsePointerQuery.matches);
    let canvasCssSize = 1;
    let baseRadiusCss = 1;
    let elapsed = 0;
    let lastTime = 0;
    let lastDrawTime = 0;
    let rafId = 0;
    let running = false;
    let contextLost = false;

    const motionQuery = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    );

    const updateLobes = (time: number) => {
      for (let i = 0; i < LOBE_SPECS.length; i++) {
        const spec = LOBE_SPECS[i];
        const pulse =
          0.5 + 0.5 * Math.sin(time * spec.rate + spec.phase);
        uniforms.uLobePulses.value.setComponent(i, pulse);
      }
    };

    const syncLayout = () => {
      width = Math.max(1, window.innerWidth);
      height = Math.max(1, window.innerHeight);
      pixelRatio = effectivePixelRatio(coarsePointerQuery.matches);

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

    const updateScene = (time: number) => {
      const spin = massSpin(time);
      updateLobes(time);
      uniforms.uSpin.value = spin;
      uniforms.uTime.value = time;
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
      if (
        !coarsePointerQuery.matches ||
        now - lastDrawTime >= COARSE_FRAME_INTERVAL_MS - 1
      ) {
        lastDrawTime = now;
        updateScene(elapsed);
      }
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
      lastDrawTime = 0;
      updateScene(elapsed);
      rafId = requestAnimationFrame(frame);
    };

    const syncMotionPreference = () => {
      if (motionQuery.matches) {
        stop();
        updateScene(elapsed);
      } else {
        start();
      }
    };

    const handleResize = () => {
      const nextWidth = Math.max(1, window.innerWidth);
      const nextHeight = Math.max(1, window.innerHeight);
      const nextPixelRatio = effectivePixelRatio(
        coarsePointerQuery.matches,
      );
      if (
        nextWidth === width &&
        nextHeight === height &&
        nextPixelRatio === pixelRatio
      ) {
        return;
      }
      syncLayout();
      updateScene(elapsed);
    };

    const handleVisibility = () => {
      if (document.hidden) stop();
      else if (!motionQuery.matches) start();
      else updateScene(elapsed);
    };

    const handleContextLost = (event: Event) => {
      event.preventDefault();
      contextLost = true;
      stop();
    };

    const handleContextRestored = () => {
      contextLost = false;
      updateScene(elapsed);
      if (!motionQuery.matches) start();
    };

    syncLayout();
    if (motionQuery.matches) {
      elapsed = STATIC_TIME;
      updateScene(elapsed);
    } else {
      elapsed = START_TIME;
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
