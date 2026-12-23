import type { WhiteNoiseImportSkipped, WhiteNoiseTrack } from '../../shared/white-noise';
import { getUserFacingErrorMessage } from '../error-message';

const MAX_LISTED_SKIPPED = 3;
export const PLAY_FALLBACK_ERROR = '播放白噪音失败，请重试';

export function withPrefix(prefix: string, error: unknown, fallback: string): string {
  const detail = getUserFacingErrorMessage(error, '').trim();
  return detail.length > 0 ? `${prefix}：${detail}` : fallback;
}

function formatSkippedDetails(skipped: readonly WhiteNoiseImportSkipped[]): string {
  return skipped.map((item) => `${item.name}（${item.reason}）`).join('、');
}

export function formatImportNotice(
  importedCount: number,
  skipped: readonly WhiteNoiseImportSkipped[]
): string {
  if (importedCount === 0 && skipped.length === 0) {
    return '本批没有导入任何音频';
  }
  if (skipped.length === 0) {
    return `已导入 ${importedCount} 首音频`;
  }
  const listed = formatSkippedDetails(skipped.slice(0, MAX_LISTED_SKIPPED));
  const overflow = skipped.length > MAX_LISTED_SKIPPED ? ' 等' : '';
  const suffix = `跳过 ${skipped.length} 个：${listed}${overflow}`;
  return importedCount > 0
    ? `已导入 ${importedCount} 首；${suffix}`
    : `本批没有导入任何音频；${suffix}`;
}

export function formatReadFailure(skipped: readonly WhiteNoiseImportSkipped[]): string {
  return skipped.length > 0
    ? `读取音频文件失败：${formatSkippedDetails(skipped)}`
    : '读取音频文件失败，请重试';
}

export function normalizePlayError(error: string): string {
  const detail = error.trim();
  return detail.length > 0 ? detail : PLAY_FALLBACK_ERROR;
}

export function resolveSelectedAfterDelete(
  nextTracks: readonly WhiteNoiseTrack[],
  deletedId: string,
  previousTracks: readonly WhiteNoiseTrack[],
  previousIndex: number,
  currentSelectedId: string | null
): string | null {
  if (currentSelectedId === deletedId) {
    const previousNeighbor =
      previousTracks[previousIndex + 1] ?? previousTracks[previousIndex - 1] ?? null;
    if (
      previousNeighbor !== null &&
      nextTracks.some((track) => track.id === previousNeighbor.id)
    ) {
      return previousNeighbor.id;
    }
    return nextTracks[0]?.id ?? null;
  }
  if (
    currentSelectedId === null ||
    !nextTracks.some((track) => track.id === currentSelectedId)
  ) {
    return nextTracks[0]?.id ?? null;
  }
  return currentSelectedId;
}
