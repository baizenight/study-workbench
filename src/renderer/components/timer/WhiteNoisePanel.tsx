import { Icon } from '../Icon';
import { useWhiteNoiseController } from '../../white-noise/WhiteNoiseContext';

export function WhiteNoisePanel(): React.JSX.Element {
  const { presets, selectedId, isPlaying, volume, selectPreset, toggle, setVolume } =
    useWhiteNoiseController();

  const volumeText = volume === 0 ? '已静音' : `${volume}%`;

  return (
    <section className="timer-card timer-noise-card" aria-labelledby="timer-noise-heading">
      <div className="timer-card-head timer-noise-head">
        <div className="timer-noise-title-row">
          <span className="timer-noise-icon" aria-hidden="true">
            <Icon name="waveform" size={18} />
          </span>
          <h2 id="timer-noise-heading" className="timer-card-title">
            白噪音
          </h2>
        </div>
        <span className="timer-card-note">本地合成 · 切页或最小化不中断</span>
      </div>
      <div className="timer-noise-body">
        <div className="timer-noise-presets" role="group" aria-label="白噪音场景">
          {presets.map((preset) => {
            const selected = preset.id === selectedId;
            return (
              <button
                key={preset.id}
                type="button"
                className={`timer-noise-preset${selected ? ' timer-noise-preset-active' : ''}`}
                aria-pressed={selected}
                title={preset.description}
                onClick={() => selectPreset(preset.id)}
              >
                <span className="timer-noise-preset-name">{preset.name}</span>
                <span className="timer-noise-preset-desc">{preset.description}</span>
              </button>
            );
          })}
        </div>
        <div className="timer-noise-controls">
          <button
            type="button"
            className="button timer-noise-toggle"
            aria-label={isPlaying ? '暂停白噪音' : '播放白噪音'}
            onClick={toggle}
          >
            <Icon name={isPlaying ? 'pause' : 'play'} size={16} />
            <span>{isPlaying ? '暂停' : '播放'}</span>
          </button>
          <div className="timer-noise-volume">
            <label className="timer-noise-volume-label" htmlFor="timer-noise-volume">
              音量
            </label>
            <input
              id="timer-noise-volume"
              className="timer-noise-slider"
              type="range"
              min={0}
              max={100}
              step={1}
              value={volume}
              aria-label="白噪音音量"
              aria-valuetext={volumeText}
              onChange={(event) => setVolume(Number(event.target.value))}
            />
            <span className="timer-noise-volume-value">{volumeText}</span>
          </div>
        </div>
      </div>
    </section>
  );
}
