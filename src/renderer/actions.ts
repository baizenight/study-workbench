import type {
  CreateWorkspaceRequest,
  DeleteWorkspaceRequest,
  RenameWorkspaceRequest,
  SelectWorkspaceRequest,
  SetActiveModeRequest,
  SetThemeRequest
} from '../shared/contract';

export interface WorkbenchActions {
  createWorkspace(input: CreateWorkspaceRequest): Promise<void>;
  renameWorkspace(input: RenameWorkspaceRequest): Promise<void>;
  deleteWorkspace(input: DeleteWorkspaceRequest): Promise<void>;
  selectWorkspace(input: SelectWorkspaceRequest): Promise<void>;
  setActiveMode(input: SetActiveModeRequest): Promise<void>;
  setTheme(input: SetThemeRequest): Promise<void>;
}
