import { useEffect, useRef, useSyncExternalStore } from 'react';
import {
  VoiceSessionController,
  type VoiceSessionControllerDeps,
  type VoiceSessionControllerSnapshot,
} from './voiceSessionController';

export interface UseVoiceSessionControllerResult {
  controller: VoiceSessionController;
  snapshot: VoiceSessionControllerSnapshot;
  waveformSamplesRef: React.MutableRefObject<number[]>;
  waveformLastAtRef: React.MutableRefObject<number>;
}

/**
 * Thin React hook wrapper around headless `VoiceSessionController`.
 * Automatically binds `document.visibilitychange` background pause and disposes
 * all port subscriptions and timers on unmount.
 */
export function useVoiceSessionController(
  factory: () => VoiceSessionControllerDeps,
): UseVoiceSessionControllerResult {
  const controllerRef = useRef<VoiceSessionController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new VoiceSessionController(factory());
  }
  const controller = controllerRef.current;

  const snapshot = useSyncExternalStore(
    (onStoreChange) => controller.subscribe(onStoreChange),
    () => controller.getSnapshot(),
    () => controller.getSnapshot(),
  );

  useEffect(() => {
    void controller.refreshAsrStatus();
    void controller.refreshTtsStatus();

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        controller.handleBackgroundPause();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      controller.dispose();
    };
  }, [controller]);

  return {
    controller,
    snapshot,
    waveformSamplesRef: controller.waveformSamplesRef,
    waveformLastAtRef: controller.waveformLastAtRef,
  };
}
