import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import type { Snapshot } from '../shared/domain';
import type { WorkbenchActions } from './actions';
import { ChatProvider } from './chat/ChatProvider';
import { Sidebar } from './components/Sidebar';
import { createDataResetGate } from './data-reset-gate';
import { TitleBar } from './components/TitleBar';
import { TimerNoticeBanner } from './components/timer/TimerNoticeBanner';
import { getUserFacingErrorMessage } from './error-message';
import { PresetProvider } from './presets/PresetProvider';
import { InspirationProvider } from './inspiration/InspirationProvider';
import { HomePage } from './pages/HomePage';
import { InspirationPage } from './pages/InspirationPage';
import { LibraryPage } from './pages/LibraryPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { ProfilePage } from './pages/ProfilePage';
import { PresetManagementPage } from './presets/PresetManagementPage';
import { SkillProvider } from './skills/SkillProvider';
import { StatsPage } from './pages/StatsPage';
import { TimerPage } from './pages/TimerPage';
import { TodoPage } from './pages/TodoPage';
import { WorkspacePage } from './pages/WorkspacePage';
import { ROUTES, isKnownRoute } from './router';
import { TimerProvider } from './timer/TimerContext';
import { TodoProvider } from './todo/TodoProvider';
import { useHashRoute } from './useHashRoute';
import {
  UnsavedGuardProvider,
  createUnsavedGuardRegistry,
  useUnsavedGuard
} from './unsaved-guard';
import { WhiteNoiseProvider } from './white-noise/WhiteNoiseContext';

function renderRoute(
  route: string,
  snapshot: Snapshot,
  actions: WorkbenchActions,
  resetNotice: string | null
): React.JSX.Element {
  if (!isKnownRoute(route)) {
    return <NotFoundPage />;
  }

  switch (route) {
    case ROUTES.home:
      return <HomePage snapshot={snapshot} actions={actions} />;
    case ROUTES.todo:
      return <TodoPage />;
    case ROUTES.timer:
      return <TimerPage />;
    case ROUTES.stats:
      return <StatsPage />;
    case ROUTES.inspiration:
      return <InspirationPage />;
    case ROUTES.management:
      return <PresetManagementPage />;
    case ROUTES.library:
      return <LibraryPage snapshot={snapshot} />;
    case ROUTES.profile:
      return <ProfilePage snapshot={snapshot} actions={actions} resetNotice={resetNotice} />;
    case ROUTES.workspace:
      return <WorkspacePage snapshot={snapshot} />;
    default:
      return <NotFoundPage />;
  }
}

function WorkbenchShell({
  onResetData,
  resetNotice
}: {
  onResetData: () => Promise<void>;
  resetNotice: string | null;
}): React.JSX.Element {
  const unsavedGuard = useUnsavedGuard();
  const route = useHashRoute(unsavedGuard);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoadError(null);

    const load = async (): Promise<void> => {
      try {
        const next = await window.workbench.getSnapshot();
        if (!cancelled) {
          setSnapshot(next);
        }
      } catch (error) {
        if (!cancelled) {
          setLoadError(getUserFacingErrorMessage(error, '无法载入工作台数据'));
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [loadAttempt]);

  // 加载态 / 载入失败时 snapshot 为 null，绝不写 data-theme：保留 preload 写入的 boot 主题。
  // 只有拿到真实 snapshot 后才同步主题，且 effect 只依赖 snapshot.settings.theme。
  const snapshotTheme = snapshot === null ? null : snapshot.settings.theme;
  useEffect(() => {
    if (snapshotTheme === null) return;
    document.documentElement.dataset.theme = snapshotTheme;
  }, [snapshotTheme]);

  const applySnapshot = useCallback(async (operation: () => Promise<Snapshot>): Promise<void> => {
    setSnapshot(await operation());
  }, []);

  const actions = useMemo<WorkbenchActions>(
    () => ({
      createWorkspace: (input) => applySnapshot(() => window.workbench.createWorkspace(input)),
      renameWorkspace: (input) => applySnapshot(() => window.workbench.renameWorkspace(input)),
      deleteWorkspace: (input) => applySnapshot(() => window.workbench.deleteWorkspace(input)),
      selectWorkspace: (input) => applySnapshot(() => window.workbench.selectWorkspace(input)),
      setActiveMode: (input) => applySnapshot(() => window.workbench.setActiveMode(input)),
      setTheme: (input) => applySnapshot(() => window.workbench.setTheme(input)),
      updateProfile: (input) => applySnapshot(() => window.workbench.updateProfile(input)),
      setProfileAvatar: (input) => applySnapshot(() => window.workbench.setProfileAvatar(input)),
      createModelConfig: (input) => applySnapshot(() => window.workbench.createModelConfig(input)),
      updateModelConfig: (input) => applySnapshot(() => window.workbench.updateModelConfig(input)),
      deleteModelConfig: (input) => applySnapshot(() => window.workbench.deleteModelConfig(input)),
      setDefaultModel: (input) => applySnapshot(() => window.workbench.setDefaultModel(input)),
      getProfileAvatar: () => window.workbench.getProfileAvatar(),
      testModelConnection: (input) => window.workbench.testModelConnection(input),
      enterHomePreset: async (input) => {
        const result = await window.workbench.enterHomePreset(input);
        setSnapshot(result.snapshot);
        return result;
      },
      getDataManagementInfo: () => window.workbench.getDataManagementInfo(),
      openDataFolder: (input) => window.workbench.openDataFolder(input),
      exportDataBackup: () => window.workbench.exportDataBackup(),
      resetData: () => onResetData()
    }),
    [applySnapshot, onResetData]
  );

  if (loadError) {
    return (
      <div className="app-backdrop">
        <div className="window-frame">
          <TitleBar />
          <div className="app-fatal" role="alert">
            <h1 className="app-fatal-title">无法载入学习工作台</h1>
            <p className="app-fatal-message">{loadError}</p>
            <button
              type="button"
              className="button button-primary"
              onClick={() => setLoadAttempt((attempt) => attempt + 1)}
            >
              重试
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!snapshot) {
    return (
      <div className="app-backdrop">
        <div className="window-frame">
          <TitleBar />
          <div className="app-loading">正在载入…</div>
        </div>
      </div>
    );
  }

  return (
    <PresetProvider>
      <SkillProvider>
        <TodoProvider>
          <ChatProvider snapshot={snapshot}>
            <InspirationProvider>
              <div className="app-backdrop">
                <div className="window-frame">
                  <TitleBar />
                  <div className="app-body">
                    <Sidebar snapshot={snapshot} route={route} actions={actions} />
                    <main className="app-main">
                      {renderRoute(route, snapshot, actions, resetNotice)}
                    </main>
                  </div>
                  {/* 提示层位于标题栏下方的内容区：transform 建立 fixed 包含块，避免全局计时提示遮挡标题栏窗口按钮。 */}
                  <div
                    style={{
                      position: 'fixed',
                      top: 'var(--titlebar-height)',
                      right: 0,
                      bottom: 0,
                      left: 0,
                      zIndex: 70,
                      pointerEvents: 'none',
                      transform: 'translateZ(0)'
                    }}
                  >
                    <div style={{ pointerEvents: 'auto' }}>
                      <TimerNoticeBanner />
                    </div>
                  </div>
                </div>
              </div>
            </InspirationProvider>
          </ChatProvider>
        </TodoProvider>
      </SkillProvider>
    </PresetProvider>
  );
}

export function App(): React.JSX.Element {
  const guardRegistry = useMemo(() => createUnsavedGuardRegistry(), []);
  // 数据重置后递增 epoch，整体重新挂载计时/白噪音/工作台与各领域 Provider，
  // 让它们从重开后的后端重新载入快照、列表、主题并释放旧订阅/音频资源，避免陈旧内存态。
  const [dataEpoch, setDataEpoch] = useState(0);
  const [resetNotice, setResetNotice] = useState<string | null>(null);
  // 每个 epoch 使用独立门控：发起重置前同步挂起当前树的写入型 Provider；
  // 成功时旧门控保持挂起直至旧树卸载，新 epoch 获得全新未挂起门控；失败时恢复旧门控。
  const resetGate = useMemo(() => createDataResetGate(), [dataEpoch]);
  const handleResetData = useCallback(async (): Promise<void> => {
    resetGate.suspend();
    try {
      await window.workbench.resetData();
    } catch (error) {
      resetGate.resume();
      throw error;
    }
    setResetNotice('数据已重置，已恢复到初始状态');
    setDataEpoch((epoch) => epoch + 1);
  }, [resetGate]);
  return (
    <UnsavedGuardProvider registry={guardRegistry}>
      <Fragment key={dataEpoch}>
        <TimerProvider api={window.workbench} closeGuard={guardRegistry} resetGate={resetGate}>
          <WhiteNoiseProvider api={window.workbench}>
            <WorkbenchShell onResetData={handleResetData} resetNotice={resetNotice} />
          </WhiteNoiseProvider>
        </TimerProvider>
      </Fragment>
    </UnsavedGuardProvider>
  );
}
