import { useEffect, useState, type ReactNode } from "react";
import { IconActivity, IconAlert, IconLock, IconOrg, IconOverview, IconSink, IconSource, Logo } from "./components/icons";
import { ThemeCycleButton, ThemeSwitch } from "./components/ThemeToggle";
import { Button, cx } from "./components/ui";
import { api, onSessionExpired } from "./lib/api";
import { useResource } from "./lib/hooks";
import { Link, matchPath, useRouter } from "./lib/router";
import { useTheme } from "./lib/theme";
import { ActivityPage } from "./pages/Activity";
import { NotFound } from "./pages/NotFound";
import { OrganizationsPage } from "./pages/Organizations";
import { OverviewPage } from "./pages/Overview";
import { SinksPage } from "./pages/Sinks";
import { SourceDetailPage } from "./pages/SourceDetail";
import { SourcesPage } from "./pages/Sources";

const NAV: Array<{ to: string; label: string; icon: ReactNode; match: (path: string) => boolean }> = [
  { to: "/", label: "Overview", icon: <IconOverview />, match: (p) => p === "/" },
  { to: "/organizations", label: "Organizations", icon: <IconOrg />, match: (p) => p.startsWith("/organizations") },
  { to: "/sources", label: "Sources", icon: <IconSource />, match: (p) => p.startsWith("/sources") },
  { to: "/sinks", label: "Sinks", icon: <IconSink />, match: (p) => p.startsWith("/sinks") },
  { to: "/activity", label: "Activity", icon: <IconActivity />, match: (p) => p.startsWith("/activity") },
];

function Routes() {
  const { location } = useRouter();
  const path = location.pathname.replace(/\/+$/, "") || "/";

  if (path === "/") return <OverviewPage />;
  if (path === "/organizations") return <OrganizationsPage />;
  if (path === "/sources") return <SourcesPage />;
  const source = matchPath("/sources/:id", path);
  if (source?.id) return <SourceDetailPage key={source.id} id={source.id} />;
  if (path === "/sinks") return <SinksPage />;
  if (path === "/activity") return <ActivityPage />;
  return <NotFound />;
}

export function App() {
  const { location } = useRouter();
  const me = useResource(() => api.me(), []);
  const [expired, setExpired] = useState(false);
  const { preference, setPreference } = useTheme();

  useEffect(() => onSessionExpired(() => setExpired(true)), []);

  return (
    <div className="shell">
      <aside className="sidebar">
        <Link to="/" className="brand">
          <Logo />
          <span className="brand-name">Repo Syncer</span>
        </Link>
        <nav className="nav" aria-label="Main">
          {NAV.map((item) => {
            const active = item.match(location.pathname);
            return (
              <Link key={item.to} to={item.to} className={cx("nav-item", active && "is-active")} aria-current={active ? "page" : undefined}>
                {item.icon}
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>
        <ThemeCycleButton preference={preference} onChange={setPreference} />
        <div className="sidebar-foot">
          <ThemeSwitch preference={preference} onChange={setPreference} />
          {me.data && (
            <div className="whoami" title={me.data.email}>
              <span className="whoami-avatar" aria-hidden="true">
                {me.data.email.slice(0, 1).toUpperCase()}
              </span>
              <span className="whoami-email">{me.data.email}</span>
            </div>
          )}
          <div className="access-note">
            <IconLock size={12} /> Protected by Cloudflare Access
          </div>
        </div>
      </aside>

      <main className="main" id="main">
        {expired && (
          <div className="session-banner" role="alert">
            <IconAlert />
            <span>Your Cloudflare Access session has expired. Reload to sign in again; nothing you saved is lost.</span>
            <Button size="sm" variant="primary" onClick={() => window.location.reload()}>
              Reload
            </Button>
          </div>
        )}
        <div className="content">
          <Routes />
        </div>
      </main>
    </div>
  );
}
