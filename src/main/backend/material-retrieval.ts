import type { ChatReference, ChatScope } from '../../shared/chat';
import type { ChatAttachment } from '../../shared/attachments';
import type { LibraryEntry } from '../../shared/library';
import type { Preset } from '../../shared/presets';
import {
  buildAttachmentMaterial,
  buildDossierMaterial,
  detectExtraReferenceFocus,
  type FocusedMaterial
} from './material-references';
import {
  createRetrievalTurn,
  detectReferenceTrigger,
  isMethodConsultationOnly,
  type ChatLibraryResolver,
  type RetrievalTurn
} from './reference-retrieval';
import { describeError } from './error-utils';
import {
  attachmentReferenceNotFoundError,
  libraryListFailedError,
  ReferenceRetrievalError,
  referenceNotFoundError
} from './reference-errors';
import { isLibrarySearchEnabled } from './tool-permissions';
import type { ChatAttachmentStore } from './attachment-store';
import { runDigestWorker } from './digest/worker/client';

export interface MaterialRetrievalCoordinatorInput {
  resolveLibrary?: ChatLibraryResolver;
  attachmentStore?: ChatAttachmentStore;
  resolveDossier?: (scope: ChatScope) => Promise<string>;
  now: () => string;
}

/** 组装本轮资料目录、附件和学习档案，并把权限与白名单交给检索轮次统一计算。 */
export class MaterialRetrievalCoordinator {
  constructor(private readonly input: MaterialRetrievalCoordinatorInput) {}

  async prepare(input: {
    scope: ChatScope;
    content: string;
    references: readonly ChatReference[];
    attachments: readonly ChatAttachment[];
    preset: Preset | null;
  }): Promise<RetrievalTurn | null> {
    if (!isLibrarySearchEnabled(input.preset)) return null;
    const libraryReferences = input.references.filter(
      (reference) => reference.kind === undefined || reference.kind === 'library'
    );
    if (!this.input.resolveLibrary && libraryReferences.length > 0) throw referenceNotFoundError();
    if (input.references.length === 0 && isMethodConsultationOnly(input.content)) return null;

    let libraryEntries: readonly LibraryEntry[] = [];
    if (this.input.resolveLibrary) {
      try {
        libraryEntries = await this.input.resolveLibrary.listEntries(input.scope);
      } catch (error) {
        throw libraryListFailedError(error);
      }
    }
    const libraryTrigger = detectReferenceTrigger(input.content, libraryReferences, libraryEntries);
    const extra = detectExtraReferenceFocus(input.content, input.references, input.attachments);
    if (!libraryTrigger.triggered && extra.attachmentFocus.length === 0 && !extra.dossierFocus) return null;

    const now = this.input.now();
    const synthetic: FocusedMaterial[] = [];
    if (extra.dossierFocus) {
      try {
        if (!this.input.resolveDossier) throw new Error('学习档案读取端口不可用');
        synthetic.push(buildDossierMaterial(await this.input.resolveDossier(input.scope), now));
      } catch (error) {
        throw new ReferenceRetrievalError('library-read-failed', `读取学习档案失败：${describeError(error)}`);
      }
    }
    if (extra.attachmentFocus.length > 0) {
      const byId = new Map(input.attachments.map((attachment) => [attachment.id, attachment]));
      for (const focus of extra.attachmentFocus) {
        const attachment = byId.get(focus.entryId);
        if (!attachment) throw attachmentReferenceNotFoundError();
        let text: string | null = null;
        if (attachment.kind === 'text') {
          if (!this.input.attachmentStore) {
            throw new ReferenceRetrievalError('library-read-failed', '读取附件失败：附件功能不可用');
          }
          try {
            const bytes = await this.input.attachmentStore.read(input.scope, attachment);
            const extension = attachment.name.slice(attachment.name.lastIndexOf('.')).toLowerCase();
            if (extension === '.pdf' || attachment.mimeType.toLowerCase().includes('application/pdf')) {
              text = await runDigestWorker({
                kind: 'pdf',
                title: attachment.name,
                fileName: attachment.name,
                bytes
              });
            } else if (extension === '.pptx' || attachment.mimeType.toLowerCase().includes('presentationml')) {
              text = await runDigestWorker({
                kind: 'pptx',
                title: attachment.name,
                fileName: attachment.name,
                bytes
              });
            } else {
              text = new TextDecoder('utf-8').decode(bytes);
            }
          } catch (error) {
            if (error instanceof ReferenceRetrievalError) throw error;
            throw new ReferenceRetrievalError(
              'library-read-failed',
              `读取附件「${attachment.name}」失败：${describeError(error)}`
            );
          }
        }
        synthetic.push(buildAttachmentMaterial(attachment, text, now));
      }
    }

    const entries = [...libraryEntries, ...synthetic.map((item) => item.entry)];
    const focused = [
      ...libraryTrigger.focused,
      ...extra.attachmentFocus,
      ...(extra.dossierFocus ? [extra.dossierFocus] : [])
    ];
    const syntheticMarkdown = new Map(synthetic.map((item) => [item.entry.id, item.markdown]));
    return createRetrievalTurn({
      entries,
      focused,
      allowAllEntries: libraryTrigger.allowAllEntries,
      readDigest: async (entryId) => {
        const material = syntheticMarkdown.get(entryId);
        if (material !== undefined) return material;
        if (!this.input.resolveLibrary) throw referenceNotFoundError();
        return this.input.resolveLibrary.readDigest(input.scope, entryId);
      }
    });
  }
}
