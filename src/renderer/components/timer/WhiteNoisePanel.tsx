import { useState } from 'react';
import {
  WHITE_NOISE_ACCEPT_ATTRIBUTE,
  formatForWhiteNoiseExtension,
  formatWhiteNoiseFileSize
} from '../../../shared/white-noise';
import { Icon } from '../Icon';
import { useWhiteNoiseController } from '../../white-noise/WhiteNoiseContext';

export function WhiteNoisePanel(): React.JSX.Element {
  const {
    tracks,
    selectedId,
    selectedTrack,
    isPlaying,
    starting,
    volume,
    loading,
    busy,
    error,
    errorKind,
    importNotice,
    dismissError,
    dismissImportNotice,
    retry,
    importFiles,
    selectTrack,
    toggle,
    pause,
    setVolume,
    deleteTrack
  } = useWhiteNoiseController();
  const [dragging, setDragging] = useState(false);

  const volumeText = volume === 0 ? '已静音' : `${volume}%`;
  const active = isPlaying || starting;

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>): void => {
    const input = event.currentTarget;
    const files = input.files ? Array.from(input.files) : [];
    // 清空 value 允许用户再次选择同一个文件。
    input.value = '';
    if (busy || files.length === 0) return;
    void importFiles(files);
  };

  const handleDragOver = (event: React.DragEvent<HTMLElement>): void => {
    event.preventDefault();
    if (busy) return;
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy';
    }
    setDragging(true);
  };

  const handleDragLeave = (event: React.DragEvent<HTMLElement>): void => {
    const related = event.relatedTarget;
    if (related instanceof Node && event.currentTarget.contains(related)) return;
    setDragging(false);
  };

  const handleDrop = (event: React.DragEvent<HTMLElement>): void => {
    event.preventDefault();
    setDragging(false);
    if (busy) return;
    const files = event.dataTransfer?.files;
    if (!files || files.length === 0) return;
    void importFiles(Array.from(files));
  };

  const handleToggle = (): void => {
    // 启动尚未完成时直接取消本次启动，避免 toggle 在 starting 分支中被忽略。
    if (starting && !isPlaying) {
      pause();
      return;
    }
    toggle();
  };

  return (
    <section
      className={`timer-card timer-noise-card${dragging ? ' timer-noise-dragging' : ''}`}
      aria-labelledby="timer-noise-heading"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="timer-card-head timer-noise-head">
        <div className="timer-noise-title-row">
          <span className="timer-noise-icon" aria-hidden="true">
            <Icon name="waveform" size={18} />
          </span>
          <h2 id="timer-noise-heading" className="timer-card-title">
            白噪音
          </h2>
        </div>
        <span className="timer-card-note">导入本地音频 · 切页或最小化不中断</span>
      </div>
      <div className="timer-noise-body">
        {error ? (
          <div className="timer-noise-message timer-noise-error" role="alert">
            <p className="timer-noise-message-text">{error}</p>
            <div className="timer-noise-message-actions">
              {errorKind ? (
                <button
                  type="button"
                  className="button timer-noise-message-action"
                  onClick={retry}
                >
                  重试
                </button>
              ) : null}
              <button
                type="button"
                className="button timer-noise-message-action"
                onClick={dismissError}
              >
                关闭
              </button>
            </div>
          </div>
        ) : null}

        {importNotice ? (
          <div className="timer-noise-message timer-noise-notice" role="status">
            <p className="timer-noise-message-text">{importNotice}</p>
            <div className="timer-noise-message-actions">
              <button
                type="button"
                className="button timer-noise-message-action"
                onClick={dismissImportNotice}
              >
                关闭
              </button>
            </div>
          </div>
        ) : null}

        {loading ? (
          <p className="timer-noise-loading" aria-live="polite">
            正在读取白噪音列表…
          </p>
        ) : null}

        {!loading && tracks.length === 0 && !(error !== null && errorKind === 'load') ? (
          <div className="timer-noise-empty">
            <span className="timer-noise-empty-icon" aria-hidden="true">
              <Icon name="waveform" size={22} />
            </span>
            <p className="timer-noise-empty-title">还没有导入白噪音</p>
            <p className="timer-noise-empty-text">
              导入本地音频后即可播放，支持 MP3、WAV、OGG、M4A、FLAC、AAC
            </p>
          </div>
        ) : null}

        <div className="timer-noise-dropzone">
          <div className="timer-noise-dropzone-copy">
            <span className="timer-noise-dropzone-title">将本地音频拖拽到此处，或点击导入</span>
            <span className="timer-noise-dropzone-hint">
              支持 MP3、WAV、OGG、M4A、FLAC、AAC，单个文件不超过 50 MB
            </span>
          </div>
          <div className="timer-noise-import-field">
            <input
              id="white-noise-file-input"
              className="timer-noise-file-input"
              type="file"
              multiple
              accept={WHITE_NOISE_ACCEPT_ATTRIBUTE}
              aria-label="导入白噪音音频"
              disabled={busy}
              onChange={handleFileChange}
            />
            <label
              htmlFor="white-noise-file-input"
              className={`button timer-noise-import${busy ? ' timer-noise-import-disabled' : ''}`}
              aria-disabled={busy ? 'true' : undefined}
            >
              导入音频
            </label>
          </div>
        </div>

        {tracks.length > 0 ? (
          <ul className="timer-noise-list" aria-label="白噪音列表">
            {tracks.map((track) => {
              const selected = track.id === selectedId;
              const current = selectedTrack?.id === track.id;
              const playing = isPlaying && current;
              const startingCurrent = starting && !isPlaying && current;
              return (
                <li
                  key={track.id}
                  className={`timer-noise-track${selected ? ' timer-noise-track-active' : ''}`}
                >
                  <button
                    type="button"
                    className="timer-noise-track-select"
                    aria-pressed={selected}
                    aria-label={`选择白噪音 ${track.name}`}
                    onClick={() => selectTrack(track.id)}
                    disabled={busy}
                  >
                    <span className="timer-noise-track-icon" aria-hidden="true">
                      <Icon name="waveform" size={16} />
                    </span>
                    <span className="timer-noise-track-main">
                      <span className="timer-noise-track-name">{track.name}</span>
                      <span className="timer-noise-track-meta">
                        <span className="timer-noise-track-format">
                          {formatForWhiteNoiseExtension(track.extension)}
                        </span>
                        <span className="timer-noise-track-size">
                          {formatWhiteNoiseFileSize(track.size)}
                        </span>
                        {playing ? (
                          <span className="timer-noise-playing-pill">播放中</span>
                        ) : null}
                        {startingCurrent ? (
                          <span className="timer-noise-playing-pill">加载中…</span>
                        ) : null}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="timer-noise-track-delete"
                    aria-label={`删除白噪音 ${track.name}`}
                    onClick={() => deleteTrack(track.id)}
                    disabled={busy}
                  >
                    删除
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}

        <div className="timer-noise-controls">
          <button
            type="button"
            className="button timer-noise-toggle"
            aria-label={active ? '暂停白噪音' : '播放白噪音'}
            disabled={!selectedTrack || busy}
            onClick={handleToggle}
          >
            <Icon name={active ? 'pause' : 'play'} size={16} />
            <span>{active ? '暂停' : '播放'}</span>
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
              onChange={(event) => setVolume(Number(event.currentTarget.value))}
            />
            <span className="timer-noise-volume-value">{volumeText}</span>
          </div>
        </div>
      </div>
    </section>
  );
}
