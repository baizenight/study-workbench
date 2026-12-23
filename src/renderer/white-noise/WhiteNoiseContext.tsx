import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode
} from 'react';
import type { WorkbenchApi } from '../../shared/contract';
import { WHITE_NOISE_DEFAULT_VOLUME } from '../../shared/white-noise';
import {
  createWhiteNoiseController,
  type WhiteNoiseControllerStore,
  type WhiteNoiseControllerValue
} from './controller';

export type { WhiteNoiseControllerValue, WhiteNoiseErrorKind } from './controller';

export interface WhiteNoiseProviderProps {
  children: ReactNode;
  api: WorkbenchApi;
}

const noopSubscribe = (): (() => void) => () => undefined;

const loadingValue: WhiteNoiseControllerValue = {
  tracks: [],
  selectedId: null,
  selectedTrack: null,
  isPlaying: false,
  starting: false,
  volume: WHITE_NOISE_DEFAULT_VOLUME,
  loading: true,
  busy: false,
  error: null,
  errorKind: null,
  importNotice: null,
  dismissError: () => undefined,
  dismissImportNotice: () => undefined,
  retry: () => undefined,
  importFiles: async () => undefined,
  selectTrack: () => undefined,
  toggle: () => undefined,
  play: () => undefined,
  pause: () => undefined,
  setVolume: () => undefined,
  deleteTrack: () => undefined
};

function getLoadingValue(): WhiteNoiseControllerValue {
  return loadingValue;
}

const WhiteNoiseContext = createContext<WhiteNoiseControllerValue | null>(null);

/**
 * 应用级白噪音 Provider：控制器挂在路由之上，切换页面不会卸载播放器。
 * 控制器在 effect 中创建并在清理时释放，天然兼容 StrictMode 的双挂载。
 */
export function WhiteNoiseProvider({
  children,
  api
}: WhiteNoiseProviderProps): React.JSX.Element {
  const [store, setStore] = useState<WhiteNoiseControllerStore | null>(null);

  useEffect(() => {
    const next = createWhiteNoiseController(api);
    setStore(next);
    return () => {
      next.dispose();
    };
  }, [api]);

  const subscribe = store ? store.subscribe : noopSubscribe;
  const getSnapshot = store ? store.getSnapshot : getLoadingValue;
  const value = useSyncExternalStore(subscribe, getSnapshot);

  return <WhiteNoiseContext.Provider value={value}>{children}</WhiteNoiseContext.Provider>;
}

export function useWhiteNoiseController(): WhiteNoiseControllerValue {
  const value = useContext(WhiteNoiseContext);
  if (value === null) {
    throw new Error('useWhiteNoiseController 必须在 WhiteNoiseProvider 内使用');
  }
  return value;
}
