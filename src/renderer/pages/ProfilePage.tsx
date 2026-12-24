import type { Snapshot } from '../../shared/domain';
import type { WorkbenchActions } from '../actions';
import { PageShell } from '../components/PageShell';
import { AboutCard } from '../components/profile/AboutCard';
import { AppearanceCard } from '../components/profile/AppearanceCard';
import { DataManagementCard } from '../components/profile/DataManagementCard';
import { IdentityCard } from '../components/profile/IdentityCard';
import { ModelSettingsSection } from '../components/profile/ModelSettingsSection';
import { StudyStatsCard } from '../components/profile/StudyStatsCard';
import '../styles/profile.css';

export function ProfilePage({
  snapshot,
  actions,
  resetNotice = null
}: {
  snapshot: Snapshot;
  actions: WorkbenchActions;
  resetNotice?: string | null;
}): React.JSX.Element {
  return (
    <PageShell title="个人">
      <div className="profile-page">
        <IdentityCard snapshot={snapshot} actions={actions} />
        <StudyStatsCard />
        <AppearanceCard snapshot={snapshot} actions={actions} />
        <ModelSettingsSection snapshot={snapshot} actions={actions} />
        <DataManagementCard actions={actions} resetNotice={resetNotice} />
        <AboutCard />
      </div>
    </PageShell>
  );
}
