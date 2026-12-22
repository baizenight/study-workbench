/**
 * 轻量 Web Audio 测试替身，供提示音（chime）与白噪音播放器/上下文/集成测试共用。
 * 只模拟实际用到的节点与参数方法，行为可通过公开字段观察。
 */

export class FakeAudioParam {
  value = 0;
  calls: Array<{ method: string; value: number; time: number }> = [];

  setValueAtTime(value: number, time: number): this {
    this.calls.push({ method: 'setValueAtTime', value, time });
    return this;
  }

  exponentialRampToValueAtTime(value: number, time: number): this {
    this.calls.push({ method: 'exponentialRampToValueAtTime', value, time });
    return this;
  }
}

export class FakeNode {
  connections: unknown[] = [];
  disconnected = false;

  connect(target: unknown): void {
    this.connections.push(target);
  }

  disconnect(): void {
    this.disconnected = true;
  }
}

export class FakeGainNode extends FakeNode {
  gain = new FakeAudioParam();
}

export class FakeOscillatorNode extends FakeNode {
  type = 'sine';
  frequency = new FakeAudioParam();
  startedAt: number[] = [];
  stoppedAt: number[] = [];

  start(when?: number): void {
    this.startedAt.push(when ?? 0);
  }

  stop(when?: number): void {
    this.stoppedAt.push(when ?? 0);
  }
}

export class FakeAudioBuffer {}

export class FakeAudioBufferSourceNode extends FakeNode {
  buffer: FakeAudioBuffer | null = null;
  loop = false;
  startedAt: number[] = [];
  stoppedAt: number[] = [];

  start(when?: number): void {
    this.startedAt.push(when ?? 0);
  }

  stop(when?: number): void {
    this.stoppedAt.push(when ?? 0);
  }
}

export interface FakeAudioContextOptions {
  state?: string;
  resumeImpl?: () => Promise<void> | void;
  suspendImpl?: () => Promise<void> | void;
  closeImpl?: () => Promise<void> | void;
  decodeImpl?: (data: ArrayBuffer) => Promise<FakeAudioBuffer> | FakeAudioBuffer;
  createBufferSourceImpl?: () => FakeAudioBufferSourceNode;
  createGainImpl?: () => FakeGainNode;
  createOscillatorImpl?: () => FakeOscillatorNode;
}

type FakeAudioEventListener = (event: Event | { type: string }) => void;

export class FakeAudioContext {
  static instances: FakeAudioContext[] = [];

  currentTime = 0;
  state: string;
  destination: { kind: 'destination' } = { kind: 'destination' };
  gains: FakeGainNode[] = [];
  oscillators: FakeOscillatorNode[] = [];
  bufferSources: FakeAudioBufferSourceNode[] = [];
  buffers: FakeAudioBuffer[] = [];
  decodedInputs: ArrayBuffer[] = [];
  resumeCalls = 0;
  suspendCalls = 0;
  closeCalls = 0;
  closed = false;

  private readonly options: FakeAudioContextOptions;
  private readonly listeners = new Map<string, Set<FakeAudioEventListener>>();

  constructor(options: FakeAudioContextOptions = {}) {
    this.options = options;
    this.state = options.state ?? 'running';
    this.closed = this.state === 'closed';
    FakeAudioContext.instances.push(this);
  }

  createGain(): FakeGainNode {
    const gain = this.options.createGainImpl
      ? this.options.createGainImpl()
      : new FakeGainNode();
    this.gains.push(gain);
    return gain;
  }

  createOscillator(): FakeOscillatorNode {
    const oscillator = this.options.createOscillatorImpl
      ? this.options.createOscillatorImpl()
      : new FakeOscillatorNode();
    this.oscillators.push(oscillator);
    return oscillator;
  }

  createBufferSource(): FakeAudioBufferSourceNode {
    const source = this.options.createBufferSourceImpl
      ? this.options.createBufferSourceImpl()
      : new FakeAudioBufferSourceNode();
    this.bufferSources.push(source);
    return source;
  }

  decodeAudioData(
    data: ArrayBuffer,
    success?: unknown,
    error?: unknown
  ): Promise<FakeAudioBuffer> {
    this.decodedInputs.push(data);
    const decoded = (async (): Promise<FakeAudioBuffer> => {
      const buffer = this.options.decodeImpl
        ? await this.options.decodeImpl(data)
        : new FakeAudioBuffer();
      this.buffers.push(buffer);
      return buffer;
    })();

    if (typeof success === 'function' || typeof error === 'function') {
      void decoded.then(
        (buffer) => {
          if (typeof success === 'function') {
            (success as (result: FakeAudioBuffer) => void)(buffer);
          }
        },
        (reason: unknown) => {
          if (typeof error === 'function') {
            (error as (err: unknown) => void)(reason);
          }
        }
      );
    }

    return decoded;
  }

  resume(): Promise<void> {
    this.resumeCalls += 1;
    const impl = this.options.resumeImpl;
    if (!impl) {
      if (this.state !== 'closed') {
        this.state = 'running';
      }
      return Promise.resolve();
    }

    let result: Promise<void> | void;
    try {
      result = impl();
    } catch (error) {
      if (this.state !== 'closed') {
        this.state = 'suspended';
      }
      return Promise.reject(error);
    }

    return Promise.resolve(result).then(
      () => {
        if (this.state !== 'closed') {
          this.state = 'running';
        }
      },
      (error: unknown) => {
        if (this.state !== 'closed') {
          this.state = 'suspended';
        }
        throw error;
      }
    );
  }

  suspend(): Promise<void> {
    this.suspendCalls += 1;
    const impl = this.options.suspendImpl;
    if (!impl) {
      if (this.state !== 'closed') {
        this.state = 'suspended';
      }
      return Promise.resolve();
    }

    let result: Promise<void> | void;
    try {
      result = impl();
    } catch (error) {
      return Promise.reject(error);
    }

    return Promise.resolve(result).then(() => {
      if (this.state !== 'closed') {
        this.state = 'suspended';
      }
    });
  }

  close(): Promise<void> {
    this.closeCalls += 1;
    this.closed = true;
    this.state = 'closed';
    const impl = this.options.closeImpl;
    if (!impl) {
      return Promise.resolve();
    }
    try {
      return Promise.resolve(impl());
    } catch (error) {
      return Promise.reject(error);
    }
  }

  addEventListener(type: string, listener: FakeAudioEventListener): void {
    const set = this.listeners.get(type) ?? new Set<FakeAudioEventListener>();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: FakeAudioEventListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  listenerCount(type?: string): number {
    if (type === undefined) {
      let total = 0;
      for (const set of this.listeners.values()) {
        total += set.size;
      }
      return total;
    }
    return this.listeners.get(type)?.size ?? 0;
  }

  dispatchStateChange(nextState: string): void {
    this.state = nextState;
    if (nextState === 'closed') {
      this.closed = true;
    }
    const event = { type: 'statechange' };
    for (const listener of [...(this.listeners.get('statechange') ?? [])]) {
      listener(event);
    }
  }
}

export function installFakeAudioContext(
  ctor: typeof FakeAudioContext = FakeAudioContext
): typeof FakeAudioContext {
  if (typeof window !== 'undefined') {
    Object.defineProperty(window, 'AudioContext', {
      value: ctor,
      configurable: true,
      writable: true
    });
  }
  return ctor;
}

export function resetFakeAudioContext(): void {
  if (typeof window !== 'undefined') {
    Reflect.deleteProperty(window, 'AudioContext');
    Reflect.deleteProperty(window, 'webkitAudioContext');
  }
  FakeAudioContext.instances.length = 0;
}
