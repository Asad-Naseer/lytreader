import * as tts from "@realtimex/piper-tts-web";

type PiperVoiceId = Parameters<typeof tts.download>[0];
type PiperProgress = Parameters<NonNullable<Parameters<typeof tts.download>[1]>>[0];
type TtsSessionInstance = Awaited<ReturnType<typeof tts.TtsSession.create>>;

export type WorkerInMessage =
  | {
      type: "prepare";
      requestId: number;
      voiceId: string;
      ttsBaseUrl?: string;
    }
  | {
      type: "synthesize";
      requestId: number;
      voiceId: string;
      text: string;
      ttsBaseUrl?: string;
    }
  | {
      type: "cancel";
      minRequestId: number;
    };

export type WorkerOutMessage =
  | {
      type: "status";
      requestId: number;
      voiceId: string;
      stage: "downloading" | "loading" | "ready";
    }
  | {
      type: "progress";
      requestId: number;
      voiceId: string;
      loaded: number;
      total: number;
      percent: number;
    }
  | {
      type: "result";
      requestId: number;
      voiceId: string;
      buffer: ArrayBuffer;
    }
  | {
      type: "error";
      requestId: number;
      voiceId: string;
      message: string;
    };

interface DedicatedWorkerScopeLike {
  onmessage: ((event: MessageEvent<WorkerInMessage>) => void) | null;
  postMessage: (message: WorkerOutMessage, transfer?: Transferable[]) => void;
}

const workerSelf = globalThis as unknown as DedicatedWorkerScopeLike;

const sessionClass = tts.TtsSession as unknown as {
  _instance?: unknown;
  create: typeof tts.TtsSession.create;
};

let activeVoiceId: string | null = null;
let activeSession: TtsSessionInstance | null = null;
let minValidRequestId = 0;
let isProcessing = false;
let ttsAssetBaseUrl: string | null = null;

type QueuedTask =
  | {
      type: "prepare";
      requestId: number;
      voiceId: string;
    }
  | {
      type: "synthesize";
      requestId: number;
      voiceId: string;
      text: string;
    };

const taskQueue: QueuedTask[] = [];

const postProgress = (
  requestId: number,
  voiceId: string,
  progress: PiperProgress,
) => {
  const loaded = typeof progress.loaded === "number" ? progress.loaded : 0;
  const total = typeof progress.total === "number" ? progress.total : 0;

  // Skip tiny config JSON progress spikes so the bar tracks the model cleanly
  if (total <= 100_000) return;

  const percent = Math.min(100, Math.max(0, Math.round((loaded / total) * 100)));
  workerSelf.postMessage({
    type: "progress",
    requestId,
    voiceId,
    loaded,
    total,
    percent,
  });
};

const ensureSession = async (
  requestId: number,
  voiceId: string,
): Promise<TtsSessionInstance> => {
  if (activeSession && activeVoiceId === voiceId) {
    return activeSession;
  }

  const typedVoiceId = voiceId as PiperVoiceId;
  const storedVoices = await tts.stored();
  const isStored = storedVoices.includes(typedVoiceId);

  if (!isStored) {
    workerSelf.postMessage({
      type: "status",
      requestId,
      voiceId,
      stage: "downloading",
    });

    await tts.download(typedVoiceId, (progress) => {
      postProgress(requestId, voiceId, progress);
    });
  }

  if (requestId < minValidRequestId) {
    throw new Error("CANCELLED");
  }

  workerSelf.postMessage({
    type: "status",
    requestId,
    voiceId,
    stage: "loading",
  });

  // Reset the library's internal singleton when changing voices
  sessionClass._instance = null;
  activeSession = null;
  activeVoiceId = null;

  const sessionOptions: Parameters<typeof sessionClass.create>[0] = {
    voiceId: typedVoiceId,
    progress: (progress) => {
      postProgress(requestId, voiceId, progress);
    },
  };

  if (ttsAssetBaseUrl) {
    const base = ttsAssetBaseUrl.endsWith("/")
      ? ttsAssetBaseUrl
      : `${ttsAssetBaseUrl}/`;
    sessionOptions.wasmPaths = {
      onnxWasm: new URL("onnx/", base).href,
      piperData: new URL("piper_phonemize.data", base).href,
      piperWasm: new URL("piper_phonemize.wasm", base).href,
    };
    sessionOptions.fallbackStrategy = "local";
  }

  const session = await sessionClass.create(sessionOptions);

  activeVoiceId = voiceId;
  activeSession = session;

  workerSelf.postMessage({
    type: "status",
    requestId,
    voiceId,
    stage: "ready",
  });

  return session;
};

const processQueue = async () => {
  if (isProcessing) return;
  isProcessing = true;

  try {
    while (taskQueue.length > 0) {
      const task = taskQueue.shift();
      if (!task) continue;
      if (task.requestId < minValidRequestId) continue;

      try {
        const session = await ensureSession(task.requestId, task.voiceId);
        if (task.requestId < minValidRequestId) continue;

        if (task.type === "prepare") {
          workerSelf.postMessage({
            type: "status",
            requestId: task.requestId,
            voiceId: task.voiceId,
            stage: "ready",
          });
          continue;
        }

        const wavBlob = await session.predict(task.text);
        if (task.requestId < minValidRequestId) continue;

        const buffer = await wavBlob.arrayBuffer();
        if (task.requestId < minValidRequestId) continue;

        workerSelf.postMessage(
          {
            type: "result",
            requestId: task.requestId,
            voiceId: task.voiceId,
            buffer,
          },
          [buffer],
        );
      } catch (err: unknown) {
        if (
          task.requestId < minValidRequestId ||
          (err instanceof Error && err.message === "CANCELLED")
        ) {
          continue;
        }

        const message =
          err instanceof Error ? err.message : "Failed to synthesize speech.";
        workerSelf.postMessage({
          type: "error",
          requestId: task.requestId,
          voiceId: task.voiceId,
          message,
        });
      }
    }
  } finally {
    isProcessing = false;
  }
};

workerSelf.onmessage = (event: MessageEvent<WorkerInMessage>) => {
  const msg = event.data;

  if (msg.type === "cancel") {
    minValidRequestId = Math.max(minValidRequestId, msg.minRequestId);
    for (let i = taskQueue.length - 1; i >= 0; i--) {
      if (taskQueue[i].requestId < minValidRequestId) {
        taskQueue.splice(i, 1);
      }
    }
    return;
  }

  if (msg.requestId < minValidRequestId) {
    return;
  }

  if (msg.ttsBaseUrl) {
    ttsAssetBaseUrl = msg.ttsBaseUrl;
  }

  if (msg.type === "prepare") {
    taskQueue.push({
      type: "prepare",
      requestId: msg.requestId,
      voiceId: msg.voiceId,
    });
  } else {
    taskQueue.push({
      type: "synthesize",
      requestId: msg.requestId,
      voiceId: msg.voiceId,
      text: msg.text,
    });
  }
  void processQueue();
};