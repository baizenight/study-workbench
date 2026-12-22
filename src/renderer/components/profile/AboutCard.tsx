import { APP_VERSION, OPEN_SOURCE_NOTICES, PRODUCT_NAME } from '../../../shared/about';

export function AboutCard(): React.JSX.Element {
  return (
    <section className="profile-card" aria-labelledby="profile-about-title">
      <header className="profile-card-header">
        <h2 id="profile-about-title" className="profile-card-title">
          关于
        </h2>
      </header>
      <div className="profile-about-product">
        <p className="profile-about-name">{PRODUCT_NAME}</p>
        <span className="badge profile-about-version">版本 {APP_VERSION}</span>
      </div>
      <p className="profile-about-description">
        本应用基于以下开源组件构建，开源许可信息如下：
      </p>
      <ul className="profile-about-list">
        {OPEN_SOURCE_NOTICES.map((notice) => (
          <li key={notice.name} className="profile-about-item">
            <span className="profile-about-item-name">{notice.name}</span>
            <span className="badge profile-about-license">{notice.license}</span>
            <span className="profile-about-item-description">{notice.description}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
