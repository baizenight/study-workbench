import type { ChatAttachment } from '../../shared/attachments';
import {
  DOSSIER_REFERENCE_ID,
  DOSSIER_REFERENCE_TITLE,
  type ChatReference
} from '../../shared/chat';
import type { LibraryEntry } from '../../shared/library';
import { normalizeLocatorKey } from '../../shared/reference-segments';
import { ReferenceRetrievalError } from './reference-errors';
import type { ReferenceFocus } from './reference-trigger';

export interface FocusedMaterial {
  entry: LibraryEntry;
  markdown: string;
}

export interface ExtraReferenceFocus {
  attachmentFocus: ReferenceFocus[];
  dossierFocus: ReferenceFocus | null;
}

export function attachmentReferenceNotFoundError(): ReferenceRetrievalError {
  return new ReferenceRetrievalError('attachment-not-found', '引用的附件不存在');
}

function explicitMentions(content: string, name: string): boolean {
  const lower = content.toLowerCase();
  const target = name.trim().toLowerCase();
  if (!target) return false;
  return lower.includes(`@${target}`) || lower.includes(`《${target}》`);
}

function pushLocator(locators: string[], locator: string | undefined): void {
  if (!locator) return;
  const trimmed = locator.trim();
  if (!trimmed) return;
  if (!locators.some((item) => normalizeLocatorKey(item) === normalizeLocatorKey(trimmed))) {
    locators.push(trimmed);
  }
}

/**
 * 附件与学习档案只接受显式引用：结构化引用（选择器）或正文中的 @名称 / 《名称》。
 * 不对普通文本做启发式标题扫描，确保学习档案绝不会在未引用时进入上下文。
 */
export function detectExtraReferenceFocus(
  content: string,
  references: readonly ChatReference[],
  attachments: readonly ChatAttachment[]
): ExtraReferenceFocus {
  const attachmentById = new Map(attachments.map((attachment) => [attachment.id, attachment]));
  const attachmentLocators = new Map<string, string[]>();
  const attachmentOrder: string[] = [];
  let dossier: ReferenceFocus | null = null;

  const touchAttachment = (id: string): void => {
    if (attachmentLocators.has(id)) return;
    attachmentLocators.set(id, []);
    attachmentOrder.push(id);
  };
  const touchDossier = (): ReferenceFocus => {
    dossier ??= { entryId: DOSSIER_REFERENCE_ID, locators: [] };
    return dossier;
  };

  for (const reference of references) {
    if (reference.kind === 'attachment') {
      if (!attachmentById.has(reference.entryId)) throw attachmentReferenceNotFoundError();
      touchAttachment(reference.entryId);
      pushLocator(attachmentLocators.get(reference.entryId)!, reference.locator);
    } else if (reference.kind === 'dossier') {
      pushLocator(touchDossier().locators, reference.locator);
    }
  }

  for (const attachment of attachments) {
    if (explicitMentions(content, attachment.name)) touchAttachment(attachment.id);
  }
  if (explicitMentions(content, DOSSIER_REFERENCE_TITLE)) touchDossier();

  return {
    attachmentFocus: attachmentOrder.map((entryId) => ({
      entryId,
      locators: attachmentLocators.get(entryId) ?? []
    })),
    dossierFocus: dossier
  };
}

function materialEntry(input: {
  id: string;
  title: string;
  fileName: string;
  type: LibraryEntry['type'];
  size: number;
  updatedAt: string;
}): LibraryEntry {
  return {
    id: input.id,
    title: input.title,
    fileName: input.fileName,
    extension: input.fileName.slice(input.fileName.lastIndexOf('.')),
    type: input.type,
    size: input.size,
    importedAt: input.updatedAt,
    updatedAt: input.updatedAt,
    digest: { status: 'done', updatedAt: input.updatedAt, summary: input.title }
  };
}

export function buildAttachmentMaterial(
  attachment: ChatAttachment,
  text: string | null,
  updatedAt: string
): FocusedMaterial {
  const entry = materialEntry({
    id: attachment.id,
    title: attachment.name,
    fileName: attachment.name,
    type: attachment.kind === 'image' ? 'image' : 'txt',
    size: attachment.size,
    updatedAt
  });
  const markdown =
    attachment.kind === 'image'
      ? `> 图片位置：附件图片\n\n图片附件「${attachment.name}」的内容由模型通过视觉理解。`
      : (text ?? '');
  return { entry, markdown };
}

export function buildDossierMaterial(markdown: string, updatedAt: string): FocusedMaterial {
  const entry = materialEntry({
    id: DOSSIER_REFERENCE_ID,
    title: DOSSIER_REFERENCE_TITLE,
    fileName: '学习档案.md',
    type: 'md',
    size: Buffer.byteLength(markdown, 'utf8'),
    updatedAt
  });
  return { entry, markdown };
}
