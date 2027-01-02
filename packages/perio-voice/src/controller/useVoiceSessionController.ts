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
 * Effect body of the hook, extracted so StrictMode-style setup→cleanup→setup
 * cycles can be tested without a DOM. Cleanup only detaches (reversible), so a
 * re-run of setup re-binds the same controller and catches up on lock state.
 */
export function bindControllerLifecycle(controller: VoiceSessionController): () => void {
  controller.attach();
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
    controller.detach();
  };
}

/**
 * Thin React hook wrapper around headless `VoiceSessionController`.
 * Automatically binds `document.visibilitychange` background pause and detaches
 * all port subscriptions and timers on unmount.
 */
export function useVoiceSessionController(
  factory: () => VoiceSessionControllerDeps,
): UseVoiceSessionControllerResult {
  const controllerRef = useRef<VoiceSessionController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new VoiceSessionController({ ...factory(), autoAttach: false });
  }
  const controller = controllerRef.current;

  const snapshot = useSyncExternalStore(
    (onStoreChange) => controller.subscribe(onStoreChange),
    () => controller.getSnapshot(),
    () => controller.getSnapshot(),
  );

  useEffect(() => bindControllerLifecycle(controller), [controller]);

  return {
    controller,
    snapshot,
    waveformSamplesRef: controller.waveformSamplesRef,
    waveformLastAtRef: controller.waveformLastAtRef,
  };
}
