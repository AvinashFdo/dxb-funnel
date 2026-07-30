import { useState, useEffect } from 'react';
import { useMsal, useIsAuthenticated, MsalProvider } from '@azure/msal-react';
import { InteractionStatus, PublicClientApplication } from '@azure/msal-browser';
import { msalConfig } from './auth/authConfig';
import { getUsers, getStages, getCourses, getTargets, getSetting, getBranches } from './api';
import { STAGES as DEFAULT_STAGES, ADMIN_EMAILS } from './constants';
import { useIsMobile } from './hooks/useIsMobile';

import LoginPage   from './components/LoginPage';
import TopBar      from './components/TopBar';
import SubBar      from './components/SubBar';
import EntryPage   from './pages/EntryPage';
import DashboardPage from './pages/DashboardPage';
import TeamPage    from './pages/TeamPage';
import ProgressionReportPage from './pages/ProgressionReportPage';
import AdminPage   from './pages/AdminPage';

// ── MSAL instance (created once outside React) ───────────────────────────────
const msalInstance = new PublicClientApplication(msalConfig);

export default function AppWrapper() {
  return (
    <MsalProvider instance={msalInstance}>
      <App />
    </MsalProvider>
  );
}

function App() {
  const { accounts, inProgress } = useMsal();
  const isAuthenticated = useIsAuthenticated();
  const isMobile = useIsMobile();

  const [appUser,      setAppUser]      = useState(null);
  const [userLoading,  setUserLoading]  = useState(false);
  const [accessDenied, setAccessDenied] = useState(false);
  const [currentPage,  setCurrentPage]  = useState('entry');
  const [stages,       setStages]       = useState([]);
  const [courses,      setCourses]      = useState([]);
  const [targets,      setTargets]      = useState([]);
  const [branches,     setBranches]     = useState([]);
  const [selectedCourseId, setSelectedCourseId] = useState(null);
  const [teamSelectedCourseId, setTeamSelectedCourseId] = useState(null);
  const [teamSelectedEmail, setTeamSelectedEmail] = useState(null);
  const [teamSelectedPillar, setTeamSelectedPillar] = useState(null);
  const [teamSelectedLocation, setTeamSelectedLocation] = useState(null);
  const [viewMode, setViewMode] = useState('default');

  // Toggling My User View OFF while sitting on the 'dashboard' sub-tab leaves currentPage
  // pointing at a tab that no longer exists in admin/manager's top-level nav (SubBar.jsx
  // only shows 'dashboard' when the effective role is 'user') — the page itself still
  // renders fine (App.jsx's routing switch has no guard), but no tab appears highlighted
  // until the admin clicks something else. Reset to 'entry' (the app's normal landing tab
  // for admin/manager) whenever that specific mismatch would occur.
  const handleViewModeChange = (nextMode) => {
    if (nextMode !== 'user' && currentPage === 'dashboard') {
      setCurrentPage('entry');
    }
    setViewMode(nextMode);
  };

  const handleExport = () => {
    if (currentPage === 'dashboard') {
      window.dispatchEvent(new CustomEvent('dxb-export-dashboard'));
    } else if (currentPage === 'team') {
      window.dispatchEvent(new CustomEvent('dxb-export-team'));
    } else if (currentPage === 'entry') {
      window.dispatchEvent(new CustomEvent('dxb-export-entry'));
    }
  };

  const navigate = (pageId) => {
    window.history.pushState({ page: pageId }, '', '/');
    setCurrentPage(pageId);
  };
  const [month, setMonth] = useState('Jun');
  const [year, setYear] = useState(new Date().getFullYear());

  // ── Push initial history entry when appUser is first loaded ──────────────
  useEffect(() => {
    if (!appUser) return;
    window.history.pushState({ page: 'entry' }, '', '/');
  }, [appUser]);

  // ── Load current intake setting after appUser is known ───────────────────
  useEffect(() => {
    if (!appUser) return;
    getSetting('current-intake')
      .then(res => {
        if (res?.value) {
          setMonth(res.value.month || 'Jun');
          setYear(res.value.year || new Date().getFullYear());
        }
      })
      .catch(() => {});
  }, [appUser]);

  // ── Browser back/forward button handling ─────────────────────────────────
  useEffect(() => {
    const handlePopState = (e) => {
      const page = e.state?.page;
      if (page) {
        setCurrentPage(page);
      } else {
        window.history.pushState({ page: currentPage }, '', '/');
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [currentPage]);

  // ── Fetch stages from API once appUser is loaded ─────────────────────────
  useEffect(() => {
    if (!appUser) return;
    getStages()
      .then(data => setStages(data?.length ? data : DEFAULT_STAGES.map((name, i) => ({ name, order: i, active: true }))))
      .catch(() => setStages(DEFAULT_STAGES.map((name, i) => ({ name, order: i, active: true }))));
  }, [appUser]);

  const refreshStages = () => {
    getStages()
      .then(res => { if (res && res.length > 0) setStages(res); })
      .catch(() => {});
  };

  const fetchCourses = () => {
    getCourses()
      .then(res => setCourses(res || []))
      .catch(() => setCourses([]));
  };

  const fetchTargets = (y, m) => {
    getTargets(y, m)
      .then(res => setTargets(res || []))
      .catch(() => setTargets([]));
  };

  // appUser is fetched once at login and never re-fetched afterwards. If an admin/manager
  // edits their OWN record via AdminPage.jsx (e.g. adding a course to their own
  // coursesByBranch for a location), that edit lands in the DB immediately but this stale
  // in-memory appUser never picks it up — so a newly-added course silently doesn't show on
  // EntryPage/DashboardPage until a full page reload. Call this after such a self-edit.
  const refreshAppUser = () => {
    if (!appUser?.email) return;
    getUsers()
      .then(users => {
        const match = users.find(u => u.email.toLowerCase() === appUser.email.toLowerCase() && !u.disabled);
        if (match) setAppUser(prev => ({ ...match, name: match.name || prev?.name || match.email }));
      })
      .catch(() => {});
  };

  // ── Fetch courses from API once appUser is loaded ─────────────────────────
  useEffect(() => {
    if (!appUser) return;
    fetchCourses();
  }, [appUser]);

  // ── Fetch locations (branches) from API once appUser is loaded ────────────
  useEffect(() => {
    if (!appUser) return;
    getBranches()
      .then(res => setBranches(res || []))
      .catch(() => setBranches([]));
  }, [appUser]);

  // ── Fetch targets when appUser, year or month changes ────────────────────
  useEffect(() => {
    if (!appUser) return;
    fetchTargets(year, month);
  }, [appUser, year, month]);

  // ── After authentication, look up user in our DB ─────────────────────────
  useEffect(() => {
    if (!isAuthenticated) return;
    if (accounts.length === 0) return;

    const email = accounts[0]?.username?.toLowerCase();
    console.log('[DXB] Signed-in email:', email, '| ADMIN_EMAILS:', ADMIN_EMAILS);
    if (!email) return;

    const isHardcodedAdmin = ADMIN_EMAILS.some(a => a.toLowerCase() === email);

    const resolveAsAdmin = () => {
      setAppUser({
        email,
        name: accounts[0]?.name || email,
        role: 'admin',
        pillars: ['Aviation', 'Built Environment', 'Tech', 'Business'],
        branchIds: [],
        coursesByBranch: {},
      });
    };

    getUsers()
      .then(users => {
        const match = users.find(u =>
          u.email.toLowerCase() === email && !u.disabled
        );

        if (match) {
          // Found in DB - use DB record but prefer MS account name
          setAppUser({
            ...match,
            name: match.name || accounts[0]?.name || email,
          });
        } else if (isHardcodedAdmin) {
          // Not in DB yet but is a hardcoded admin (bootstrap case)
          resolveAsAdmin();
        } else {
          setAccessDenied(true);
        }
      })
      .catch(() => {
        // API not available (mock server not running, or not deployed yet)
        // Fall back to hardcoded admin list so you can always get in
        if (isHardcodedAdmin) {
          resolveAsAdmin();
        } else {
          setAccessDenied(true);
        }
      })
      .finally(() => setUserLoading(false));
  }, [isAuthenticated, accounts]);

  // ── Loading states ────────────────────────────────────────────────────────
  if (
    inProgress === InteractionStatus.Startup ||
    inProgress === InteractionStatus.HandleRedirect
  ) {
    return <Splash message="Signing you in…" />;
  }

  if (!isAuthenticated) {
    return <LoginPage />;
  }

  if (userLoading) {
    return <Splash message="Loading your profile…" />;
  }

  if (accessDenied) {
    return (
      <LoginPage error="Your account is not authorised to access this tool. Contact your administrator." />
    );
  }

  if (!appUser) {
    return <Splash message="Setting up…" />;
  }

  // ── Render app shell ──────────────────────────────────────────────────────
  const intake = { month, year, setMonth, setYear };

  const effectiveUser = viewMode === 'user' &&
    (appUser?.role === 'admin' || appUser?.role === 'manager')
    ? { ...appUser, role: 'user' }
    : appUser;

  const page = (() => {
    switch (currentPage) {
      case 'dashboard': return <DashboardPage appUser={effectiveUser} intake={intake} stages={stages} courses={courses} targets={targets} refreshTargets={() => fetchTargets(year, month)} selectedCourseId={selectedCourseId} onCourseFilter={setSelectedCourseId} branches={branches} />;
      case 'team':      return <TeamPage      intake={intake} stages={stages} courses={courses} targets={targets} branches={branches} refreshTargets={() => fetchTargets(year, month)} teamSelectedCourseId={teamSelectedCourseId} onTeamCourseFilter={setTeamSelectedCourseId} teamSelectedEmail={teamSelectedEmail} onTeamMemberFilter={(email) => { setTeamSelectedEmail(email); setTeamSelectedCourseId(null); setTeamSelectedPillar(null); setTeamSelectedLocation(null); }} teamSelectedPillar={teamSelectedPillar} onTeamPillarFilter={setTeamSelectedPillar} teamSelectedLocation={teamSelectedLocation} onTeamLocationFilter={setTeamSelectedLocation} />;
      case 'progression': return <ProgressionReportPage appUser={appUser} courses={courses} stages={stages} targets={targets} branches={branches} intake={intake} />;
      case 'admin':
        return (appUser.role === 'admin' || appUser.role === 'manager')
          ? <AdminPage appUser={appUser} courses={courses} refreshAppUser={refreshAppUser} />
          : <EntryPage appUser={effectiveUser} intake={intake} stages={stages} refreshStages={refreshStages} courses={courses} refreshCourses={fetchCourses} targets={targets} refreshTargets={() => fetchTargets(year, month)} selectedCourseId={selectedCourseId} onCourseFilter={setSelectedCourseId} viewMode={viewMode} onViewModeChange={handleViewModeChange} realRole={appUser?.role} branches={branches} teamSelectedLocation={teamSelectedLocation} onTeamLocationFilter={setTeamSelectedLocation} />;
      default:          return <EntryPage     appUser={effectiveUser} intake={intake} stages={stages} refreshStages={refreshStages} courses={courses} refreshCourses={fetchCourses} targets={targets} refreshTargets={() => fetchTargets(year, month)} selectedCourseId={selectedCourseId} onCourseFilter={setSelectedCourseId} viewMode={viewMode} onViewModeChange={handleViewModeChange} realRole={appUser?.role} branches={branches} teamSelectedLocation={teamSelectedLocation} onTeamLocationFilter={setTeamSelectedLocation} />;
    }
  })();

  return (
    <div className="app-shell">
      <TopBar
        currentPage={currentPage}
        onNavigate={navigate}
        appUser={appUser}
      />
      <SubBar
        currentPage={currentPage}
        onNavigate={navigate}
        appUser={effectiveUser}
        intake={intake}
        onExport={handleExport}
        viewMode={viewMode}
        realRole={appUser?.role}
      />
      <main className="main-content" style={{ paddingTop: currentPage === 'admin' ? 56 : isMobile ? 152 : 104 }}>
        {page}
      </main>
    </div>
  );
}

function Splash({ message }) {
  return (
    <div style={{
      minHeight: '100vh',
      background: '#0f172a',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      color: 'rgba(255,255,255,0.5)',
      fontFamily: 'var(--font)',
      fontSize: 14,
    }}>
      <div><span className="spin" style={{ marginRight: 8 }}>⟳</span>{message}</div>
    </div>
  );
}
