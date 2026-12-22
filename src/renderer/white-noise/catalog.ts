/**
 * 白噪音预设目录（纯数据与纯函数，无任何副作用）。
 * 所有声音均由渲染进程离线程序化合成，不依赖外部音频文件。
 */

export type WhiteNoiseId = 'rain' | 'ocean' | 'forest' | 'campfire' | 'cafe' | 'white';

export interface WhiteNoisePreset {
  id: WhiteNoiseId;
  name: string;
  description: string;
}

/** 预设顺序：雨声、海浪、森林、篝火、咖啡馆、白噪音。 */
export const WHITE_NOISE_PRESETS: readonly WhiteNoisePreset[] = [
  {
    id: 'rain',
    name: '雨声',
    description: '细密雨滴落在窗外，适合安静专注'
  },
  {
    id: 'ocean',
    name: '海浪',
    description: '缓慢起伏的海浪拍岸，节奏舒缓'
  },
  {
    id: 'forest',
    name: '森林',
    description: '林间微风与零星鸟鸣，清新自然'
  },
  {
    id: 'campfire',
    name: '篝火',
    description: '木柴燃烧的噼啪声，温暖放松'
  },
  {
    id: 'cafe',
    name: '咖啡馆',
    description: '低声交谈与杯碟轻响，柔和背景音'
  },
  {
    id: 'white',
    name: '白噪音',
    description: '均匀纯净的白噪音，帮助屏蔽干扰'
  }
];

export const DEFAULT_WHITE_NOISE_ID: WhiteNoiseId = 'rain';

export const DEFAULT_WHITE_NOISE_VOLUME: number = 60;

/** 按 id 查找预设；未知 id 兜底返回默认预设（雨声）。 */
export function findWhiteNoisePreset(id: WhiteNoiseId): WhiteNoisePreset {
  const preset = WHITE_NOISE_PRESETS.find((item) => item.id === id);
  return preset ?? WHITE_NOISE_PRESETS[0]!;
}

/**
 * 音量归一化：有限数四舍五入并限制在 0..100；
 * 非有限数（NaN / Infinity）返回 0，走静音安全侧。
 */
export function clampWhiteNoiseVolume(volume: number): number {
  if (typeof volume !== 'number' || !Number.isFinite(volume)) {
    return 0;
  }
  return Math.min(100, Math.max(0, Math.round(volume)));
}
