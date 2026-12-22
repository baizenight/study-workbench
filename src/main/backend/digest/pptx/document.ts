import { DigestResourceLimitError, throwIfAborted } from '../errors';
import { dirOfPart, findExistingPart, loadRelationships, relsPathForPart, resolvePartPath } from './relationships';
import { renderSlideBlocks } from './slide-render';
import { attrByLocalName, elementChildren, findDescendant, parseXmlBytes } from './xml';
import { openPptxZip, type PptxZipArchive } from './zip';

const PRESENTATION_PART = 'ppt/presentation.xml';
const PRESENTATION_RELS_PART = 'ppt/_rels/presentation.xml.rels';
const MISSING_PRESENTATION_MESSAGE = 'PPTX 文件结构不完整（缺少 ppt/presentation.xml）';
const MAX_SLIDES = 1000;

function resolveSlideParts(
  archive: PptxZipArchive,
  presentationDocument: ReturnType<typeof parseXmlBytes>,
  signal: AbortSignal | undefined
): string[] {
  const relationships = loadRelationships(archive, PRESENTATION_RELS_PART);
  const sldIdLst =
    findDescendant(presentationDocument, 'sldIdLst', 'p') ??
    findDescendant(presentationDocument, 'sldIdLst');

  if (sldIdLst && relationships.size > 0) {
    const slideIds = elementChildren(sldIdLst).filter(
      (child) => child.localName === 'sldId' && (child.prefix === 'p' || child.prefix === '')
    );
    const ordered: string[] = [];
    let allResolved = slideIds.length > 0;
    for (const slideId of slideIds) {
      throwIfAborted(signal);
      const relId = slideId.attrs['r:id'] ?? attrByLocalName(slideId, 'id', 'r');
      if (!relId) {
        allResolved = false;
        continue;
      }
      const relationship = relationships.get(relId);
      if (!relationship || relationship.external) {
        allResolved = false;
        continue;
      }
      const targetPath = resolvePartPath('ppt', relationship.target);
      const existing = targetPath ? findExistingPart(archive, targetPath) : null;
      if (!existing) {
        allResolved = false;
        continue;
      }
      ordered.push(existing);
    }
    if (allResolved) return ordered;
  }

  // 回退：按 ppt/slides/slideN.xml 的数字顺序排列。
  const fallback: Array<{ readonly part: string; readonly number: number }> = [];
  for (const name of archive.listNames()) {
    throwIfAborted(signal);
    const match = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name);
    if (!match) continue;
    fallback.push({ part: name, number: Number.parseInt(match[1]!, 10) });
  }
  fallback.sort((left, right) => {
    if (left.number !== right.number) return left.number - right.number;
    return left.part < right.part ? -1 : left.part > right.part ? 1 : 0;
  });
  return fallback.map((item) => item.part);
}

/**
 * 将 PPTX 字节解析为结构化 Markdown：
 * - 文档以 `# ${title}` 开头，每页以 `## 第 n 页幻灯片` 定位；
 * - 标题占位符输出 `###`，多级项目符号输出列表，表格输出 GFM 表格；
 * - OMML 公式按结构化语义转 LaTeX（块级 `$$...$$` / 行内 `$...$`）；
 * - 图片输出带幻灯片页码与序号的引用定位；媒体条目不参与解压；
 * - 按 spTree 文档顺序输出，跳过空内容；signal 取消/超时时按真实原因抛出。
 */
export function digestPptxDocument(
  bytes: Uint8Array,
  options: { title: string; signal?: AbortSignal }
): string {
  const { title, signal } = options;
  throwIfAborted(signal);

  const archive = openPptxZip(bytes, signal);
  throwIfAborted(signal);

  if (!archive.has(PRESENTATION_PART)) throw new Error(MISSING_PRESENTATION_MESSAGE);
  archive.prefetch([PRESENTATION_PART, PRESENTATION_RELS_PART]);
  throwIfAborted(signal);
  const presentationBytes = archive.readPart(PRESENTATION_PART);
  if (!presentationBytes) throw new Error(MISSING_PRESENTATION_MESSAGE);

  const presentationDocument = parseXmlBytes(presentationBytes, PRESENTATION_PART, 'presentation');
  const slideParts = resolveSlideParts(archive, presentationDocument, signal);
  if (slideParts.length > MAX_SLIDES) {
    throw new DigestResourceLimitError(`PPTX 幻灯片数量超过上限（最多 ${MAX_SLIDES} 页）`);
  }

  const neededParts: string[] = [];
  for (const partPath of slideParts) {
    throwIfAborted(signal);
    neededParts.push(partPath);
    const relsPath = relsPathForPart(partPath);
    if (archive.has(relsPath)) neededParts.push(relsPath);
  }
  archive.prefetch(neededParts);
  throwIfAborted(signal);

  const blocks: string[] = [`# ${title}`];
  for (let index = 0; index < slideParts.length; index += 1) {
    throwIfAborted(signal);
    const partPath = slideParts[index]!;
    const pageNumber = index + 1;
    blocks.push(`## 第 ${pageNumber} 页幻灯片`);

    const slideBytes = archive.readPart(partPath);
    if (!slideBytes) continue;
    const slideDocument = parseXmlBytes(slideBytes, partPath, 'sld');
    const slideRelationships = loadRelationships(archive, relsPathForPart(partPath));
    const slideBlocks = renderSlideBlocks(slideDocument, {
      pageNumber,
      slideDir: dirOfPart(partPath),
      slideRelationships
    });
    blocks.push(...slideBlocks);
    throwIfAborted(signal);
  }

  return `${blocks.join('\n\n')}\n`;
}
