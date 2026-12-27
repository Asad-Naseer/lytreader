const FULL_BUZZ_DURATION_SECONDS = 0.56;

type AudioContextConstructor = typeof AudioContext;

interface ActiveBuzz {
  master: GainNode;
  stop: (fadeSeconds?: number) => void;
}

let audioContext: AudioContext | null = null;
let activeBuzz: ActiveBuzz | null = null;

const getAudioContext = (): AudioContext | null => {
  if (typeof window === "undefined") return null;
  if (audioContext) return audioContext;

  const w = window as Window & { webkitAudioContext?: AudioContextConstructor };
  const Ctor = window.AudioContext ?? w.webkitAudioContext;
  if (!Ctor) return null;

  try {
    audioContext = new Ctor();
  } catch {
    audioContext = null;
  }
  return audioContext;
};

const createDistortionCurve = (amount: number): Float32Array<ArrayBuffer> => {
  const samples = 256;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const deg = Math.PI / 180;
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    curve[i] =
      ((3 + amount) * x * 20 * deg) / (Math.PI + amount * Math.abs(x));
  }
  return curve;
};

export const primeThemeBuzzAudio = (): void => {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === "suspended") {
    void ctx.resume().catch(() => {});
  }
};

export const stopThemeBuzz = (fadeSeconds = 0.03): void => {
  const current = activeBuzz;
  activeBuzz = null;
  current?.stop(fadeSeconds);
};

export const startThemeBuzz = (): void => {
  const ctx = getAudioContext();
  if (!ctx) return;

  if (ctx.state === "suspended") {
    void ctx.resume().catch(() => {});
  }

  stopThemeBuzz(0.015);

  try {
    const start = ctx.currentTime + 0.01;
    const end = start + FULL_BUZZ_DURATION_SECONDS;

    const master = ctx.createGain();
    master.gain.setValueAtTime(0.0001, start);
    master.gain.exponentialRampToValueAtTime(0.085, start + 0.05);
    master.gain.linearRampToValueAtTime(0.115, start + 0.28);
    master.gain.linearRampToValueAtTime(0.13, start + 0.4);
    master.gain.linearRampToValueAtTime(0.11, start + 0.49);
    master.gain.exponentialRampToValueAtTime(0.0001, end);
    master.connect(ctx.destination);

    const shaper = ctx.createWaveShaper();
    shaper.curve = createDistortionCurve(6);
    shaper.oversample = "2x";

    // Warm low-passed buzz that opens into the softer "ZZT" tail.
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.Q.setValueAtTime(2.8, start);
    filter.frequency.setValueAtTime(340, start);
    filter.frequency.linearRampToValueAtTime(540, start + 0.22);
    filter.frequency.exponentialRampToValueAtTime(1120, start + 0.39);
    filter.frequency.exponentialRampToValueAtTime(1750, end - 0.05);
    filter.connect(master);
    shaper.connect(filter);

    const buzzGain = ctx.createGain();
    buzzGain.gain.setValueAtTime(0.84, start);
    const lfo = ctx.createOscillator();
    lfo.type = "sine";
    lfo.frequency.setValueAtTime(15, start);
    lfo.frequency.linearRampToValueAtTime(22, start + 0.34);
    lfo.frequency.linearRampToValueAtTime(28, end - 0.02);
    const lfoDepth = ctx.createGain();
    lfoDepth.gain.setValueAtTime(0.16, start);
    lfo.connect(lfoDepth);
    lfoDepth.connect(buzzGain.gain);
    buzzGain.connect(shaper);

    const osc1 = ctx.createOscillator();
    osc1.type = "triangle";
    osc1.frequency.setValueAtTime(62, start);
    osc1.frequency.linearRampToValueAtTime(70, start + 0.2);
    osc1.frequency.exponentialRampToValueAtTime(155, start + 0.37);
    osc1.frequency.exponentialRampToValueAtTime(205, end - 0.05);
    const osc1Gain = ctx.createGain();
    osc1Gain.gain.setValueAtTime(0.6, start);
    osc1.connect(osc1Gain);
    osc1Gain.connect(buzzGain);

    const osc2 = ctx.createOscillator();
    osc2.type = "sawtooth";
    osc2.frequency.setValueAtTime(93, start);
    osc2.frequency.linearRampToValueAtTime(104, start + 0.2);
    osc2.frequency.exponentialRampToValueAtTime(225, start + 0.37);
    osc2.frequency.exponentialRampToValueAtTime(295, end - 0.05);
    const osc2Gain = ctx.createGain();
    osc2Gain.gain.setValueAtTime(0.26, start);
    osc2.connect(osc2Gain);
    osc2Gain.connect(buzzGain);

    const noiseLength = Math.ceil(ctx.sampleRate * 0.22);
    const noiseBuffer = ctx.createBuffer(1, noiseLength, ctx.sampleRate);
    const noiseData = noiseBuffer.getChannelData(0);
    for (let i = 0; i < noiseLength; i++) {
      noiseData[i] = Math.random() * 2 - 1;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuffer;
    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = "bandpass";
    noiseFilter.Q.setValueAtTime(0.8, start);
    noiseFilter.frequency.setValueAtTime(850, start + 0.34);
    noiseFilter.frequency.exponentialRampToValueAtTime(1450, end - 0.05);
    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.0001, start + 0.34);
    noiseGain.gain.exponentialRampToValueAtTime(0.032, start + 0.38);
    noiseGain.gain.exponentialRampToValueAtTime(0.016, start + 0.47);
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, end - 0.015);
    noise.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(master);

    lfo.start(start);
    osc1.start(start);
    osc2.start(start);
    noise.start(start + 0.34);
    lfo.stop(end + 0.03);
    osc1.stop(end + 0.03);
    osc2.stop(end + 0.03);
    noise.stop(end + 0.01);

    let stopped = false;
    const handle: ActiveBuzz = {
      master,
      stop: (fadeSeconds = 0.03) => {
        if (stopped) return;
        stopped = true;
        const now = ctx.currentTime;
        const fadeEnd = now + Math.max(0.005, fadeSeconds);
        try {
          const currentGain = master.gain.value;
          master.gain.cancelScheduledValues(now);
          master.gain.setValueAtTime(Math.max(0.0001, currentGain), now);
          master.gain.exponentialRampToValueAtTime(0.0001, fadeEnd);
        } catch {
          // Ignore automation errors if the context is shutting down.
        }
        for (const source of [lfo, osc1, osc2, noise]) {
          try {
            source.stop(fadeEnd + 0.02);
          } catch {
            // Node may already have ended.
          }
        }
      },
    };

    activeBuzz = handle;
    osc1.onended = () => {
      if (activeBuzz === handle) activeBuzz = null;
      try {
        lfo.disconnect();
        osc1.disconnect();
        osc2.disconnect();
        noise.disconnect();
        lfoDepth.disconnect();
        osc1Gain.disconnect();
        osc2Gain.disconnect();
        buzzGain.disconnect();
        shaper.disconnect();
        filter.disconnect();
        noiseFilter.disconnect();
        noiseGain.disconnect();
        master.disconnect();
      } catch {
        // Ignore cleanup errors.
      }
    };
  } catch {
    // Audio is best-effort; never block the theme modal.
  }
};
