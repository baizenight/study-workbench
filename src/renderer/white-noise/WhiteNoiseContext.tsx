import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react';
import {
  DEFAULT_WHITE_NOISE_ID,
  DEFAULT_WHITE_NOISE_VOLUME,
  WHITE_NOISE_PRESETS,
  clampWhiteNoiseVolume,
  findWhiteNoisePreset,
  type WhiteNoiseId,
  type WhiteNoisePreset
} from './catalog';
import { createWhiteNoiseEngine, type WhiteNoiseEngine } from './engine';

export interface WhiteNoiseControllerValue {
  presets: readonly WhiteNoisePreset[];
  selectedId: WhiteNoiseId;
  selectedPreset: WhiteNoisePreset;
  isPlaying: boolean;
  volume: number;
  selectPreset(id: WhiteNoiseId): void;
  toggle(): void;
  play(): void;
  pause(): void;
  setVolume(volume: number): void;
}

export interface WhiteNoiseProviderProps {
  children: ReactNode;
  /** 可注入音频引擎，默认在首次需要时懒创建 Web Audio 引擎。 */
  engine?: WhiteNoiseEngine;
}

const WhiteNoiseContext = createContext<WhiteNoiseControllerValue | null>(null);

export function WhiteNoiseProvider({
  children,
  engine
}: WhiteNoiseProviderProps): React.JSX.Element {
  const [selectedId, setSelectedId] = useState<WhiteNoiseId>(DEFAULT_WHITE_NOISE_ID);
  const [volume, setVolumeState] = useState<number>(DEFAULT_WHITE_NOISE_VOLUME);
  const [isPlaying, setIsPlaying] = useState(false);

  // 交互回调需要同步读取最新状态，避免同一事件循环内连续操作读到旧值。
  const selectedIdRef = useRef<WhiteNoiseId>(DEFAULT_WHITE_NOISE_ID);
  const volumeRef = useRef<number>(DEFAULT_WHITE_NOISE_VOLUME);
  const isPlayingRef = useRef(false);

  const injectedEngineRef = useRef<WhiteNoiseEngine | undefined>(engine);
  injectedEngineRef.current = engine;
  const engineRef = useRef<WhiteNoiseEngine | null>(null);

  // 引擎懒创建：初始渲染/模块导入时都不创建，只有首次播放或调音量时才创建。
  const getEngine = useCallback((): WhiteNoiseEngine | null => {
    if (engineRef.current !== null) return engineRef.current;
    try {
      const next = injectedEngineRef.current ?? createWhiteNoiseEngine();
      engineRef.current = next;
      return next;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    return () => {
      const current = engineRef.current;
      engineRef.current = null;
      if (current === null) return;
      try {
        current.stop();
      } catch {
        // 引擎停止失败不影响卸载。
      }
      try {
        current.dispose();
      } catch {
        // 引擎关闭失败不影响卸载。
      }
    };
  }, []);

  const play = useCallback((): void => {
    if (isPlayingRef.current) return;
    isPlayingRef.current = true;
    setIsPlaying(true);
    const id = selectedIdRef.current;
    const currentVolume = volumeRef.current;
    try {
      getEngine()?.play(id, currentVolume);
    } catch {
      // 音频引擎异常不应中断界面。
    }
  }, [getEngine]);

  const pause = useCallback((): void => {
    if (!isPlayingRef.current) return;
    isPlayingRef.current = false;
    setIsPlaying(false);
    try {
      getEngine()?.stop();
    } catch {
      // 音频引擎异常不应中断界面。
    }
  }, [getEngine]);

  const toggle = useCallback((): void => {
    if (isPlayingRef.current) {
      pause();
    } else {
      play();
    }
  }, [pause, play]);

  const selectPreset = useCallback(
    (id: WhiteNoiseId): void => {
      if (id === selectedIdRef.current) return;
      selectedIdRef.current = id;
      setSelectedId(id);
      if (!isPlayingRef.current) return;
      try {
        getEngine()?.play(id, volumeRef.current);
      } catch {
        // 音频引擎异常不应中断界面。
      }
    },
    [getEngine]
  );

  const setVolume = useCallback(
    (nextVolume: number): void => {
      const next = clampWhiteNoiseVolume(nextVolume);
      volumeRef.current = next;
      setVolumeState(next);
      try {
        getEngine()?.setVolume(next);
      } catch {
        // 音频引擎异常不应中断界面。
      }
    },
    [getEngine]
  );

  const selectedPreset = useMemo(() => findWhiteNoisePreset(selectedId), [selectedId]);

  const value = useMemo<WhiteNoiseControllerValue>(
    () => ({
      presets: WHITE_NOISE_PRESETS,
      selectedId,
      selectedPreset,
      isPlaying,
      volume,
      selectPreset,
      toggle,
      play,
      pause,
      setVolume
    }),
    [selectedId, selectedPreset, isPlaying, volume, selectPreset, toggle, play, pause, setVolume]
  );

  return <WhiteNoiseContext.Provider value={value}>{children}</WhiteNoiseContext.Provider>;
}

export function useWhiteNoiseController(): WhiteNoiseControllerValue {
  const value = useContext(WhiteNoiseContext);
  if (value === null) {
    throw new Error('useWhiteNoiseController 必须在 WhiteNoiseProvider 内使用');
  }
  return value;
}
