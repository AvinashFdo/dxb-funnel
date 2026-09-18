import { useState, useEffect, useRef } from 'react';
import { useMsal, useIsAuthenticated, MsalProvider } from '@azure/msal-react';
import { InteractionStatus, PublicClientApplication } from '@azure/msal-browser';
import { msalConfig } from './auth/authConfig';
import { getUsers, getStages, getCourses, getTargets, getSetting, getBranches } from './api';
import { STAGES as DEFAULT_STAGES, ADMIN_EMAILS, ALLOWED_TENANT_IDS, CURRENT_PAGE_STORAGE_KEY } from './constants';
import { useIsMobile } from './hooks/useIsMobile';

import LoginPage   from './components/LoginPage';
import TopBar      from './components/TopBar';
import SubBar      from './components/SubBar';
import EntryPage   from './pages/EntryPage';
import DashboardPage from './pages/DashboardPage';
import TeamPage    from './pages/TeamPage';
import ProgressionReportPage from './pages/ProgressionReportPage';
import InquirySourcesPage from './pages/InquirySourcesPage';
import AdminPage   from './pages/AdminPage';

// ── MSAL instance (created once outside React) ───────────────────────────────
const msalInstance = new PublicClientApplication(msalConfig);

// Whether the given page is reachable by this user under the given viewMode — mirrors
// SubBar.jsx's own tab-visibility rules (see CLAUDE.md's Navigation section): 'dashboard' is
// only ever reachable at the EFFECTIVE 'user' role (a real user, or admin/manager currently
// in My User View); 'team'/'progression' only at the effective admin/manager role. 'entry'
// and 'admin' have no role restriction here — 'admin' already degrades gracefully to
// EntryPage content in the routing switch below for anyone who isn't a real admin
// (a real 'user', AND — since manager access to AdminPage was removed — a manager too
// now), so it needs no special-casing here either. Used only to validate a page restored
// from sessionStorage on refresh — never to gate live navigation, which SubBar.jsx's tab
// visibility already handles.
function isPageAccessible(page, user, viewMode) {
  if (!user) return false;
  const effectiveRole = viewMode === 'user' && (user.role === 'admin' || user.role === 'manager')
    ? 'user'
    : user.role;
  if (page === 'dashboard') return effectiveRole === 'user';
  if (page === 'team' || page === 'progression' || page === 'inquiry-sources') return effectiveRole === 'admin' || effectiveRole === 'manager';
  return true;
}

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
  // True once the sessionStorage restore effect below has run at least once — guards the
  // persist-on-change effect so it never writes before that restore has had a chance to read.
  const [hasRestoredPage, setHasRestoredPage] = useState(false);
  const [stages,       setStages]       = useState([]);
  const [courses,      setCourses]      = useState([]);
  const [targets,      setTargets]      = useState([]);
  const [branches,     setBranches]     = useState([]);
  const [selectedCourseId, setSelectedCourseId] = useState(null);
  const [teamSelectedCourseId, setTeamSelectedCourseId] = useState(null);
  const [teamSelectedEmail, setTeamSelectedEmail] = useState(null);
  const [teamSelectedPillar, setTeamSelectedPillar] = useState(null);
  const [teamSelectedLocation, setTeamSelectedLocation] = useState(null);
  // Shared across EntryPage.jsx's My Entry and DashboardPage.jsx's My Dashboard, same pattern
  // as teamSelectedLocation above — but unlike that one (which defaults to null = "All
  // Locations", a constant with no dependency on appUser), this one defaults to the viewer's
  // OWN first assigned location, so it can't be a plain useState initializer here the way it
  // was in each page's own page-local state (those relied on appUser already being guaranteed
  // non-null by the time EntryPage/DashboardPage ever mount). Starts null; the effect below
  // sets the real default exactly once, the first time appUser becomes available.
  const [personalSelectedLocation, setPersonalSelectedLocation] = useState(null);
  const [viewMode, setViewMode] = useState('default');
  // "Latest request wins" guard for fetchTargets, same requestId ref-counter pattern used
  // elsewhere (EntryPage.jsx's getTeamData/getCourseBranches fetches) — see fetchTargets below
  // for why this one specifically needed it.
  const targetsRequestId = useRef(0);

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

  // ── Restore last page from sessionStorage (refresh persistence) and push the initial
  // history entry, once appUser is first loaded ────────────────────────────────────────
  // Gated on appUser exactly like every other post-login effect in this file — this only
  // ever runs after MSAL's redirect handling has already completed and resolved a signed-in
  // user, never during it (the loading-state early returns below prevent this component from
  // even rendering the authenticated app shell before that point). Falls back to 'entry' if
  // nothing is stored, or if what's stored isn't reachable under the CURRENT effective role.
  // Deliberately passes the literal 'default' rather than the viewMode state variable: this
  // effect only ever fires once, exactly when appUser first transitions from null to truthy —
  // before the user has had any chance to toggle My User View — so viewMode is always
  // 'default' at this point (its own state isn't persisted across refresh). Passing the
  // literal instead of the variable avoids a stale-viewMode dependency footgun with no
  // behavior change, and sidesteps an exhaustive-deps warning that would otherwise fire since
  // this effect must only ever run on appUser changing, never viewMode changing.
  useEffect(() => {
    if (!appUser) return;
    const stored = sessionStorage.getItem(CURRENT_PAGE_STORAGE_KEY);
    const restoredPage = stored && isPageAccessible(stored, appUser, 'default') ? stored : 'entry';
    setCurrentPage(restoredPage);
    window.history.pushState({ page: restoredPage }, '', '/');
    setHasRestoredPage(true);
  }, [appUser]);

  // ── Persist currentPage across a refresh ──────────────────────────────────
  // sessionStorage, not localStorage — cleared automatically when the tab/browser session
  // ends, and explicitly on sign-out (TopBar.jsx) so a different person signing in on the
  // same browser never inherits it. Gated on hasRestoredPage so this never fires before the
  // restore effect above has run at least once — otherwise this would write the initial
  // 'entry' default to sessionStorage on first mount and clobber whatever was stored from the
  // PREVIOUS session before the restore effect ever got a chance to read it.
  useEffect(() => {
    if (!hasRestoredPage) return;
    sessionStorage.setItem(CURRENT_PAGE_STORAGE_KEY, currentPage);
  }, [currentPage, hasRestoredPage]);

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

  // ── Initialize personalSelectedLocation once appUser is loaded ────────────
  // Same "compute the default once, then leave it alone" behavior the old page-local
  // useState(() => (appUser?.branchIds || [])[0] || null) lazy initializers had — the
  // functional setState form checks prev first so this is a no-op on every later re-run
  // (e.g. after refreshAppUser() gives a new appUser object), never overriding a location
  // the person already explicitly picked via the switcher.
  useEffect(() => {
    if (!appUser) return;
    setPersonalSelectedLocation(prev => prev !== null ? prev : ((appUser.branchIds || [])[0] || null));
  }, [appUser]);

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

  // Unlike fetchCourses/getBranches/getStages above, this one genuinely needed request-
  // staleness protection: it's the only fetch keyed on [appUser, year, month] below, and
  // year/month themselves change asynchronously shortly after login (see the current-intake
  // setting effect above) — so on a typical page load, fetchTargets fires ONCE immediately
  // with the default year/month state, then AGAIN once getSetting('current-intake') resolves
  // and calls setYear/setMonth with the real intake. Both requests are in flight at once; with
  // no staleness guard, whichever response happened to ARRIVE last won via a plain setTargets
  // call, regardless of which one was actually requested last — so if the stale
  // default-intake request (often querying an intake with little/no target data) resolved
  // after the correct one, it silently overwrote good data with an empty/wrong array. This
  // reproduced the reported bug exactly: real users seeing Target show "-" after a refresh,
  // inconsistently, because it depended on network timing, not anything wrong with
  // EntryPage.jsx/TeamPage.jsx's own rendering — both read this same shared targets state, so
  // a bad value here corrupted both pages identically and simultaneously, as reported.
  const fetchTargets = (y, m) => {
    const requestId = ++targetsRequestId.current;
    getTargets(y, m)
      .then(res => {
        if (requestId !== targetsRequestId.current) return; // superseded by a newer fetch
        setTargets(res || []);
      })
      .catch(() => {
        if (requestId !== targetsRequestId.current) return;
        setTargets([]);
      });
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

    const tenantId = accounts[0]?.idTokenClaims?.tid;
    if (!tenantId || !ALLOWED_TENANT_IDS.includes(tenantId)) {
      setAccessDenied(true);
      setUserLoading(false);
      return;
    }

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
      case 'dashboard': return <DashboardPage appUser={effectiveUser} intake={intake} stages={stages} courses={courses} targets={targets} refreshTargets={() => fetchTargets(year, month)} selectedCourseId={selectedCourseId} onCourseFilter={setSelectedCourseId} branches={branches} personalSelectedLocation={personalSelectedLocation} onPersonalLocationFilter={setPersonalSelectedLocation} />;
      case 'team':      return <TeamPage      intake={intake} stages={stages} courses={courses} targets={targets} branches={branches} refreshTargets={() => fetchTargets(year, month)} teamSelectedCourseId={teamSelectedCourseId} onTeamCourseFilter={setTeamSelectedCourseId} teamSelectedEmail={teamSelectedEmail} onTeamMemberFilter={(email) => { setTeamSelectedEmail(email); setTeamSelectedCourseId(null); setTeamSelectedPillar(null); }} teamSelectedPillar={teamSelectedPillar} onTeamPillarFilter={setTeamSelectedPillar} teamSelectedLocation={teamSelectedLocation} onTeamLocationFilter={setTeamSelectedLocation} />;
      case 'progression': return <ProgressionReportPage appUser={appUser} courses={courses} stages={stages} targets={targets} branches={branches} intake={intake} />;
      case 'inquiry-sources': return <InquirySourcesPage appUser={appUser} />;
      case 'admin':
        return appUser.role === 'admin'
          ? <AdminPage appUser={appUser} courses={courses} refreshAppUser={refreshAppUser} />
          : <EntryPage appUser={effectiveUser} intake={intake} stages={stages} refreshStages={refreshStages} courses={courses} refreshCourses={fetchCourses} targets={targets} refreshTargets={() => fetchTargets(year, month)} selectedCourseId={selectedCourseId} onCourseFilter={setSelectedCourseId} viewMode={viewMode} onViewModeChange={handleViewModeChange} realRole={appUser?.role} branches={branches} teamSelectedLocation={teamSelectedLocation} onTeamLocationFilter={setTeamSelectedLocation} personalSelectedLocation={personalSelectedLocation} onPersonalLocationFilter={setPersonalSelectedLocation} />;
      default:          return <EntryPage     appUser={effectiveUser} intake={intake} stages={stages} refreshStages={refreshStages} courses={courses} refreshCourses={fetchCourses} targets={targets} refreshTargets={() => fetchTargets(year, month)} selectedCourseId={selectedCourseId} onCourseFilter={setSelectedCourseId} viewMode={viewMode} onViewModeChange={handleViewModeChange} realRole={appUser?.role} branches={branches} teamSelectedLocation={teamSelectedLocation} onTeamLocationFilter={setTeamSelectedLocation} personalSelectedLocation={personalSelectedLocation} onPersonalLocationFilter={setPersonalSelectedLocation} />;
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
