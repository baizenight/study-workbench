import {
  DIGEST_STATUS_LABELS,
  LIBRARY_FILE_TYPE_LABELS,
  type LibraryEntry
} from '../../shared/library';

function singleLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function inlineText(value: string): string {
  return singleLine(value).replace(/([\\`*_[\]<>])/g, '\\$1');
}

function linkLabel(value: string): string {
  return singleLine(value).replace(/([\\[\]])/g, '\\$1');
}

function encodeLinkSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/\(/g, '%28').replace(/\)/g, '%29');
}

/**
 * 资料库索引渲染（纯函数）：所有链接都是相对资料库根目录的路径。
 * INDEX.md 是派生文件，不参与 manifest 的事务提交，启动时可按条目清单重建。
 */
export function renderLibraryIndex(entries: readonly LibraryEntry[]): string {
  const lines: string[] = [
    '# 索引文件',
    '',
    '> 由学习工作台自动维护，列出每份资料及其消化产物的位置。'
  ];
  if (entries.length === 0) {
    lines.push('', '暂无资料。', '');
    return lines.join('\n');
  }
  entries.forEach((entry, index) => {
    const typeLabel = LIBRARY_FILE_TYPE_LABELS[entry.type];
    const sourceLink = `sources/${encodeLinkSegment(entry.id)}/${encodeLinkSegment(entry.fileName)}`;
    const digestLink = `digested/${encodeLinkSegment(entry.id)}.md`;
    lines.push('', `## ${index + 1}. ${inlineText(entry.title)}`, '');
    lines.push(`- 标题：${singleLine(entry.title)}`);
    lines.push(`- 类型：${typeLabel}（${entry.extension}）`);
    lines.push(`- 导入日期：${singleLine(entry.importedAt)}`);
    lines.push(`- 消化状态：${DIGEST_STATUS_LABELS[entry.digest.status]}`);
    lines.push(`- 简短说明：${entry.digest.summary ? inlineText(entry.digest.summary) : '暂无'}`);
    lines.push(
      `- 关键词：${
        entry.digest.keywords && entry.digest.keywords.length > 0
          ? entry.digest.keywords.map((keyword) => inlineText(keyword)).join('、')
          : '暂无'
      }`
    );
    lines.push(`- 源文件：[${linkLabel(entry.fileName)}](${sourceLink})`);
    if (entry.digest.status === 'done') {
      lines.push(`- 消化产物：[${linkLabel(`${entry.title} · 消化产物`)}](${digestLink})`);
    } else if (entry.digest.status === 'failed') {
      lines.push(
        `- 消化产物：未生成（${entry.digest.error ? inlineText(entry.digest.error) : '消化失败'}）`
      );
    } else {
      lines.push(`- 消化产物：未生成（${DIGEST_STATUS_LABELS[entry.digest.status]}）`);
    }
  });
  lines.push('');
  return lines.join('\n');
}
