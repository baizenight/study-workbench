import type { ChatScope } from '../../shared/chat';
import type { LibraryEntry } from '../../shared/library';

export { LIBRARY_SEARCH_TOOL_PERMISSION } from './tool-permissions';
export {
  LIBRARY_SEARCH_TOOL_NAME,
  createRetrievalTurn,
  type MaterialCitation,
  type RetrievalTurn
} from './retrieval-turn';
export {
  detectReferenceTrigger,
  isMethodConsultationOnly,
  type ReferenceFocus,
  type ReferenceTriggerResult
} from './reference-trigger';

export interface ChatLibraryResolver {
  /** 当前工作区资料库条目（仅元数据，用于触发判断与权限校验）。 */
  listEntries(scope: ChatScope): Promise<readonly LibraryEntry[]>;
  /** 读取已完成消化的资料正文；未完成或不存在时抛错。 */
  readDigest(scope: ChatScope, entryId: string): Promise<string>;
}
