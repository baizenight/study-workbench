import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { MAX_AVATAR_BYTES, MAX_NICKNAME_LENGTH, type Snapshot } from '../../../shared/domain';
import type { WorkbenchActions } from '../../actions';
import { getUserFacingErrorMessage } from '../../error-message';
import { Icon } from '../Icon';

interface IdentityCardProps {
  snapshot: Snapshot;
  actions: WorkbenchActions;
}

type Feedback = { kind: 'status' | 'alert'; message: string };

type AvatarMimeType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

function readFileAsArrayBuffer(file: File): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(reader.result);
      } else {
        reject(new Error('无法读取所选图片'));
      }
    };
    reader.onerror = () => {
      reject(new Error('无法读取所选图片'));
    };
    reader.onabort = () => {
      reject(new Error('无法读取所选图片'));
    };
    reader.readAsArrayBuffer(file);
  });
}

/**
 * 某些系统下 File.type 为空或为 application/octet-stream，readAsDataURL 会生成后端不接受的
 * MIME。这里直接读取字节并按文件魔数嗅探真实图片类型，再构造标准 data URL。
 */
function detectAvatarMimeType(bytes: Uint8Array): AvatarMimeType | null {
  const startsWith = (signature: readonly number[], offset = 0): boolean => {
    if (bytes.length < offset + signature.length) return false;
    for (let index = 0; index < signature.length; index += 1) {
      if (bytes[offset + index] !== signature[index]) return false;
    }
    return true;
  };
  if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith([0xff, 0xd8, 0xff])) return 'image/jpeg';
  const header = (length: number, offset = 0): string => {
    if (bytes.length < offset + length) return '';
    let value = '';
    for (let index = 0; index < length; index += 1) {
      value += String.fromCharCode(bytes[offset + index]!);
    }
    return value;
  };
  if (header(6) === 'GIF87a' || header(6) === 'GIF89a') return 'image/gif';
  if (header(4) === 'RIFF' && header(4, 8) === 'WEBP') return 'image/webp';
  return null;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

async function readFileAsAvatarDataUrl(file: File): Promise<string> {
  const buffer = await readFileAsArrayBuffer(file);
  const bytes = new Uint8Array(buffer);
  const mimeType = detectAvatarMimeType(bytes);
  if (!mimeType) {
    throw new Error('头像仅支持 PNG、JPEG、WebP 或 GIF 格式的图片');
  }
  return `data:${mimeType};base64,${bytesToBase64(bytes)}`;
}

const ALLOWED_AVATAR_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function validateAvatarFile(file: File): string | null {
  if (file.size === 0) return '头像图片不能为空';
  if (file.size > MAX_AVATAR_BYTES) return '头像图片不能超过 1 MB';
  // 空 MIME 或 application/octet-stream 交给下方魔数嗅探；其余明确不允许的类型提前拒绝。
  if (
    file.type.length > 0 &&
    file.type !== 'application/octet-stream' &&
    !ALLOWED_AVATAR_MIME_TYPES.has(file.type)
  ) {
    return '头像仅支持 PNG、JPEG、WebP 或 GIF 格式的图片';
  }
  return null;
}

export function IdentityCard({ snapshot, actions }: IdentityCardProps): React.JSX.Element {
  const [nickname, setNickname] = useState<string>(snapshot.profile.nickname);
  const [savingNickname, setSavingNickname] = useState(false);
  const [avatarDataUrl, setAvatarDataUrl] = useState<string | null>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const mountedRef = useRef(true);
  const avatarRequestRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setNickname(snapshot.profile.nickname);
  }, [snapshot.profile.nickname]);

  useEffect(() => {
    let active = true;
    if (!snapshot.profile.hasAvatar) {
      avatarRequestRef.current += 1;
      setAvatarDataUrl(null);
      return () => {
        active = false;
      };
    }
    const requestId = ++avatarRequestRef.current;
    actions
      .getProfileAvatar()
      .then((url) => {
        if (active && requestId === avatarRequestRef.current) {
          setAvatarDataUrl(url);
        }
      })
      .catch((error: unknown) => {
        if (active && requestId === avatarRequestRef.current) {
          setAvatarDataUrl(null);
          setFeedback({ kind: 'alert', message: getUserFacingErrorMessage(error) });
        }
      });
    return () => {
      active = false;
    };
  }, [snapshot.profile.hasAvatar, actions]);

  const handleNicknameSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (savingNickname) return;
    setFeedback(null);
    setSavingNickname(true);
    try {
      await actions.updateProfile({ nickname });
      if (mountedRef.current) {
        setFeedback({ kind: 'status', message: '昵称已保存' });
      }
    } catch (error) {
      if (mountedRef.current) {
        setFeedback({ kind: 'alert', message: getUserFacingErrorMessage(error) });
      }
    } finally {
      if (mountedRef.current) {
        setSavingNickname(false);
      }
    }
  };

  const handleAvatarChange = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file || avatarBusy) {
      input.value = '';
      return;
    }
    setFeedback(null);
    const validationError = validateAvatarFile(file);
    if (validationError !== null) {
      setFeedback({ kind: 'alert', message: validationError });
      input.value = '';
      return;
    }
    setAvatarBusy(true);
    try {
      const dataUrl = await readFileAsAvatarDataUrl(file);
      await actions.setProfileAvatar({ dataUrl });
      if (mountedRef.current) {
        avatarRequestRef.current += 1;
        setAvatarDataUrl(dataUrl);
        setFeedback({ kind: 'status', message: '头像已更新' });
      }
    } catch (error) {
      if (mountedRef.current) {
        setFeedback({ kind: 'alert', message: getUserFacingErrorMessage(error) });
      }
    } finally {
      input.value = '';
      if (mountedRef.current) {
        setAvatarBusy(false);
      }
    }
  };

  const handleRemoveAvatar = async (): Promise<void> => {
    if (avatarBusy) return;
    setFeedback(null);
    setAvatarBusy(true);
    try {
      await actions.setProfileAvatar({ dataUrl: null });
      if (mountedRef.current) {
        avatarRequestRef.current += 1;
        setAvatarDataUrl(null);
        setFeedback({ kind: 'status', message: '头像已移除' });
      }
    } catch (error) {
      if (mountedRef.current) {
        setFeedback({ kind: 'alert', message: getUserFacingErrorMessage(error) });
      }
    } finally {
      if (mountedRef.current) {
        setAvatarBusy(false);
      }
    }
  };

  const trimmedNickname = snapshot.profile.nickname.trim();
  const avatarInitial = trimmedNickname.length > 0 ? (Array.from(trimmedNickname)[0] ?? null) : null;
  const showAvatarImage =
    snapshot.profile.hasAvatar && avatarDataUrl !== null && avatarDataUrl.length > 0;

  return (
    <section className="profile-card" aria-labelledby="profile-identity-title">
      <header className="profile-card-header">
        <h2 id="profile-identity-title" className="profile-card-title">
          个人资料
        </h2>
      </header>

      <form className="profile-field" onSubmit={(event) => void handleNicknameSubmit(event)}>
        <label className="profile-field-label" htmlFor="profile-nickname">
          昵称
        </label>
        <div className="profile-nickname-row">
          {/* HTML maxlength 按 UTF-16 码元计数，而后端按码点校验（最多 MAX_NICKNAME_LENGTH 个码点）；
              放宽为 2 倍以允许 24 个 emoji 等辅助平面字符，超限仍由后端给出可读错误。 */}
          <input
            id="profile-nickname"
            className="text-input"
            type="text"
            maxLength={MAX_NICKNAME_LENGTH * 2}
            placeholder="输入昵称"
            value={nickname}
            onChange={(event) => setNickname(event.target.value)}
          />
          <button type="submit" className="button button-primary" disabled={savingNickname}>
            {savingNickname ? '保存中…' : '保存昵称'}
          </button>
        </div>
        <p className="profile-nickname-current">
          {snapshot.profile.nickname.length > 0 ? (
            <>
              <span className="profile-hint-label">当前昵称：</span>
              <span className="profile-nickname-value">{snapshot.profile.nickname}</span>
            </>
          ) : (
            <span className="profile-hint">未设置昵称，仅保存在本机</span>
          )}
        </p>
      </form>

      <div className="profile-subsection">
        <span className="profile-field-label">头像</span>
        <div className="profile-avatar-row">
          <div className="profile-avatar">
            {showAvatarImage ? (
              <img className="profile-avatar-image" src={avatarDataUrl} alt="头像" />
            ) : (
              <span className="profile-avatar-fallback" aria-hidden="true">
                {avatarInitial ?? <Icon name="user" size={30} />}
              </span>
            )}
          </div>
          <div className="profile-avatar-actions">
            <div className="profile-avatar-buttons">
              <label
                className="profile-avatar-label"
                htmlFor="profile-avatar-input"
                tabIndex={0}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    document.getElementById('profile-avatar-input')?.click();
                  }
                }}
              >
                选择头像
              </label>
              <input
                id="profile-avatar-input"
                className="profile-avatar-input"
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                disabled={avatarBusy}
                onChange={(event) => void handleAvatarChange(event)}
              />
              {snapshot.profile.hasAvatar ? (
                <button
                  type="button"
                  className="button button-ghost button-small"
                  disabled={avatarBusy}
                  onClick={() => void handleRemoveAvatar()}
                >
                  移除头像
                </button>
              ) : null}
            </div>
            <p className="profile-hint">头像会保存在本机（≤1 MiB，支持 PNG/JPEG/WebP/GIF）。</p>
          </div>
        </div>
      </div>

      {feedback?.kind === 'status' ? (
        <p className="profile-feedback profile-feedback-status" role="status">
          {feedback.message}
        </p>
      ) : null}
      {feedback?.kind === 'alert' ? (
        <p className="form-error profile-feedback profile-feedback-alert" role="alert">
          {feedback.message}
        </p>
      ) : null}
    </section>
  );
}
