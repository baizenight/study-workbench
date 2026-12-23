/**
 * 计时结束/阶段切换的提示音（Web Audio 程序化合成，不依赖任何音频资源文件）。
 * 这是计时完成提示音，不是白噪音播放；共享的 Web Audio 辅助来自 ../audio/web-audio。
 * 设计约束：
 * - 不在模块导入时创建 AudioContext；
 * - 运行环境没有 Web Audio（如 jsdom 测试环境）时静默跳过；
 * - 任何环节出错都不能影响计时流程（全部 try/catch 吞掉）；
 * - 播放完毕后关闭 AudioContext，避免泄漏音频硬件句柄。
 */

import {
  disconnectQuietly,
  resolveAudioContextCtor,
  safeClose,
  safeResume,
  swallow
} from '../audio/web-audio';

interface ChimeTone {
  frequency: number;
  startOffset: number;
  duration: number;
  peakGain: number;
}

/** 三音上行提示：A5 → C#6 → E6，短促、悦耳、不刺耳。 */
const CHIME_TONES: readonly ChimeTone[] = [
  { frequency: 880, startOffset: 0, duration: 0.16, peakGain: 0.16 },
  { frequency: 1108.73, startOffset: 0.14, duration: 0.16, peakGain: 0.14 },
  { frequency: 1318.51, startOffset: 0.28, duration: 0.34, peakGain: 0.16 }
];

/** 播放一段简短的三音提示音；任何环境下都不会抛出异常。 */
export function playChime(): void {
  try {
    const Ctor = resolveAudioContextCtor();
    if (!Ctor) {
      return;
    }

    const context = new Ctor();
    let closed = false;
    const createdNodes: Array<{ disconnect?: () => void }> = [];

    const closeContext = (): void => {
      if (closed) {
        return;
      }
      closed = true;
      for (const node of createdNodes) {
        disconnectQuietly(node);
      }
      createdNodes.length = 0;
      safeClose(context);
    };

    try {
      // 某些浏览器策略下上下文可能处于 suspended；尝试恢复，失败则静默放弃。
      swallow(safeResume(context));

      const masterNode = context.createGain();
      createdNodes.push(masterNode);
      masterNode.gain.value = 0.9;
      masterNode.connect(context.destination);

      const currentTime = context.currentTime;
      const baseTime = typeof currentTime === 'number' && Number.isFinite(currentTime) ? currentTime : 0;
      let endTime = baseTime;

      for (const tone of CHIME_TONES) {
        const oscillator = context.createOscillator();
        createdNodes.push(oscillator);
        const gain = context.createGain();
        createdNodes.push(gain);
        oscillator.type = 'sine';

        const start = baseTime + tone.startOffset;
        const stop = start + tone.duration;
        const attackEnd = start + Math.min(0.02, tone.duration / 4);

        oscillator.frequency.setValueAtTime(tone.frequency, start);
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(tone.peakGain, attackEnd);
        gain.gain.exponentialRampToValueAtTime(0.0001, stop);

        oscillator.connect(gain);
        gain.connect(masterNode);

        oscillator.start(start);
        oscillator.stop(stop + 0.02);
        endTime = Math.max(endTime, stop + 0.02);
      }

      // 等最后一个音结束后再留一点余量，让尾音自然衰减完，然后关闭上下文。
      const totalMs = Math.max(300, Math.ceil((endTime - baseTime) * 1000) + 150);
      if (typeof setTimeout === 'function') {
        setTimeout(closeContext, totalMs);
      } else {
        closeContext();
      }
    } catch {
      closeContext();
    }
  } catch {
    // 静音失败不应影响计时流程
  }
}
