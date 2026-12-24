import type {
  CreateModelConfigRequest,
  CreateWorkspaceRequest,
  DataManagementInfo,
  DeleteModelConfigRequest,
  DeleteWorkspaceRequest,
  EnterHomePresetRequest,
  EnterHomePresetResult,
  ExportDataBackupResult,
  OpenDataFolderRequest,
  RenameWorkspaceRequest,
  SelectWorkspaceRequest,
  SetActiveModeRequest,
  SetDefaultModelRequest,
  SetProfileAvatarRequest,
  SetThemeRequest,
  TestModelConnectionRequest,
  UpdateModelConfigRequest,
  UpdateProfileRequest
} from '../shared/contract';
import type { ConnectionTestResult } from '../shared/domain';

export interface WorkbenchActions {
  createWorkspace(input: CreateWorkspaceRequest): Promise<void>;
  renameWorkspace(input: RenameWorkspaceRequest): Promise<void>;
  deleteWorkspace(input: DeleteWorkspaceRequest): Promise<void>;
  selectWorkspace(input: SelectWorkspaceRequest): Promise<void>;
  setActiveMode(input: SetActiveModeRequest): Promise<void>;
  setTheme(input: SetThemeRequest): Promise<void>;
  updateProfile(input: UpdateProfileRequest): Promise<void>;
  setProfileAvatar(input: SetProfileAvatarRequest): Promise<void>;
  createModelConfig(input: CreateModelConfigRequest): Promise<void>;
  updateModelConfig(input: UpdateModelConfigRequest): Promise<void>;
  deleteModelConfig(input: DeleteModelConfigRequest): Promise<void>;
  setDefaultModel(input: SetDefaultModelRequest): Promise<void>;
  getProfileAvatar(): Promise<string | null>;
  testModelConnection(input: TestModelConnectionRequest): Promise<ConnectionTestResult>;
  enterHomePreset(input: EnterHomePresetRequest): Promise<EnterHomePresetResult>;
  getDataManagementInfo(): Promise<DataManagementInfo>;
  openDataFolder(input: OpenDataFolderRequest): Promise<void>;
  exportDataBackup(): Promise<ExportDataBackupResult>;
  resetData(): Promise<void>;
}
