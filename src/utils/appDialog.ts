export interface AppDialogOptions {
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

export interface AppDialogState {
  id: number;
  type: "confirm" | "alert";
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  danger: boolean;
}

interface QueuedDialog extends AppDialogState {
  resolve: (confirmed: boolean) => void;
}

let nextId = 1;
let active: QueuedDialog | null = null;
const queue: QueuedDialog[] = [];
const listeners = new Set<() => void>();

const emit = () => {
  for (const listener of listeners) listener();
};

const pump = () => {
  if (!active && queue.length > 0) {
    active = queue.shift() ?? null;
    emit();
  }
};

const enqueue = (
  type: AppDialogState["type"],
  message: string,
  options: AppDialogOptions = {},
): Promise<boolean> =>
  new Promise((resolve) => {
    queue.push({
      id: nextId++,
      type,
      title:
        options.title?.trim() || (type === "confirm" ? "Confirm" : "Notice"),
      message,
      confirmLabel:
        options.confirmLabel?.trim() || (type === "confirm" ? "OK" : "OK"),
      cancelLabel: options.cancelLabel?.trim() || "Cancel",
      danger: Boolean(options.danger),
      resolve,
    });
    pump();
  });

export function showAppConfirm(
  message: string,
  options?: AppDialogOptions,
): Promise<boolean> {
  return enqueue("confirm", message, options);
}

export async function showAppAlert(
  message: string,
  options?: AppDialogOptions,
): Promise<void> {
  await enqueue("alert", message, options);
}

export function settleAppDialog(confirmed: boolean): void {
  if (!active) return;
  const current = active;
  active = null;
  current.resolve(confirmed);
  if (queue.length > 0) {
    active = queue.shift() ?? null;
  }
  emit();
}

export function subscribeAppDialog(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getAppDialogSnapshot(): AppDialogState | null {
  return active;
}
