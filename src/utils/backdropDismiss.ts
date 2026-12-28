import {
  useCallback,
  useRef,
  type MouseEvent,
  type PointerEvent,
} from "react";

/**
 * Touch/mouse-safe backdrop dismissal.
 *
 * A single tap/click outside the modal must dismiss only the modal. Closing on
 * pointerdown lets the following synthesized click hit the UI underneath, so
 * only dismiss on click after a press that started on the backdrop itself.
 */
export function useBackdropDismiss(
  onDismiss: () => void,
  disabled = false,
) {
  const pressedBackdropRef = useRef(false);

  const onPointerDownCapture = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const isPrimary = event.pointerType !== "mouse" || event.button === 0;
      pressedBackdropRef.current =
        !disabled && isPrimary && event.target === event.currentTarget;
    },
    [disabled],
  );

  const onPointerCancelCapture = useCallback(() => {
    pressedBackdropRef.current = false;
  }, []);

  const onClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const startedOnBackdrop = pressedBackdropRef.current;
      pressedBackdropRef.current = false;
      if (
        disabled ||
        !startedOnBackdrop ||
        event.target !== event.currentTarget
      ) {
        return;
      }
      event.stopPropagation();
      onDismiss();
    },
    [disabled, onDismiss],
  );

  return { onPointerDownCapture, onPointerCancelCapture, onClick };
}
