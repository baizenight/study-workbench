import type { Snapshot } from '../../shared/domain';
import type { WorkbenchActions } from '../actions';
import { PageShell } from '../components/PageShell';
import { AboutCard } from '../components/profile/AboutCard';
import { AppearanceCard } from '../components/profile/AppearanceCard';
import { IdentityCard } from '../components/profile/IdentityCard';
import { ModelSettingsSection } from '../components/profile/ModelSettingsSection';
import '../styles/profile.css';

export function ProfilePage({
  snapshot,
  actions
}: {
  snapshot: Snapshot;
  actions: WorkbenchActions;
}): React.JSX.Element {
  return (
    <PageShell title="个人">
      <div className="profile-page">
        <IdentityCard snapshot={snapshot} actions={actions} />
        <AppearanceCard snapshot={snapshot} actions={actions} />
        <ModelSettingsSection snapshot={snapshot} actions={actions} />
        <AboutCard />
      </div>
    </PageShell>
  );
}
