import { MONTHS } from '../constants';
import { useIsMobile } from '../hooks/useIsMobile';

export default function SubBar({ currentPage, onNavigate, appUser, intake, onExport, viewMode, realRole }) {
  const isMobile = useIsMobile();

  if (currentPage === 'admin') return null;

  const { month, year, setMonth, setYear } = intake;
  const CY = new Date().getFullYear();
  const START_YEAR = 2026;
  const YEARS = [];
  for (let y = START_YEAR; y <= CY + 1; y++) YEARS.push(y);

  const entryLabel = (realRole === 'admin' || realRole === 'manager') && viewMode !== 'user'
    ? 'Team Entry'
    : 'My Entry';

  // appUser here is the viewMode-overridden effective role (App.jsx passes effectiveUser,
  // not the real appUser) — so appUser?.role === 'user' is true both for a genuine
  // 'user'-role person AND for an admin/manager currently in My User View (their role is
  // forced to 'user' for exactly this kind of check). That single condition is what makes
  // "My Dashboard" a top-level tab for a real user, and a sub-tab alongside "My Entry" for
  // admin/manager only once they've toggled into My User View — never a standalone
  // always-visible top-level tab for admin/manager outside that mode.
  const tabs = [
    { id: 'entry',     label: entryLabel },
    ...(appUser?.role === 'user' ? [{ id: 'dashboard', label: 'My Dashboard' }] : []),
    ...((appUser?.role === 'admin' || appUser?.role === 'manager') ? [
      { id: 'team',        label: 'Team Dashboard' },
      { id: 'progression', label: 'Progression' },
      { id: 'inquiry-sources', label: 'Inquiry Sources' },
    ] : []),
  ];

  const tabRow = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
      {tabs.map(tab => (
        <button
          key={tab.id}
          onClick={() => onNavigate(tab.id)}
          style={{
            height: isMobile ? 36 : 48,
            padding: isMobile ? '0 2px' : '0 4px',
            background: 'none',
            border: 'none',
            borderBottom: currentPage === tab.id
              ? '2px solid var(--accent)'
              : '2px solid transparent',
            color: currentPage === tab.id ? 'var(--accent)' : 'var(--text2)',
            fontWeight: currentPage === tab.id ? 600 : 400,
            fontSize: isMobile ? 12 : 13,
            fontFamily: 'var(--font)',
            cursor: 'pointer',
            transition: 'color 0.15s',
            whiteSpace: 'nowrap',
          }}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );

  // Hidden only on Inquiry Sources (its own course/date-range filters make the shared
  // intake selector redundant there) — a narrower, separate condition from the
  // currentPage === 'admin' early-return bail above, which hides the whole SubBar and
  // stays untouched. Every other page keeps showing the intake selector as before.
  const intakeRow = currentPage === 'inquiry-sources' ? null : (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
      <span style={{
        fontSize: 10,
        fontWeight: 600,
        textTransform: 'uppercase',
        letterSpacing: '1.5px',
        color: 'var(--text3)',
        userSelect: 'none',
      }}>
        INTAKE
      </span>

      <div style={{ display: 'flex', gap: 6 }}>
        {MONTHS.map(m => (
          <button
            key={m}
            onClick={() => setMonth(m)}
            style={{
              padding: '4px 12px',
              fontSize: 11,
              fontWeight: 600,
              fontFamily: 'var(--font)',
              borderRadius: 100,
              border: month === m ? 'none' : '1px solid var(--border2)',
              background: month === m ? 'var(--accent)' : 'transparent',
              color: month === m ? '#fff' : 'var(--text2)',
              cursor: 'pointer',
              transition: 'all 0.15s',
            }}
          >
            {m}
          </button>
        ))}
      </div>

      <select
        value={year}
        onChange={e => setYear(Number(e.target.value))}
        style={{
          width: 80,
          padding: '4px 8px',
          fontSize: 11,
          fontWeight: 600,
          fontFamily: 'var(--font)',
          borderRadius: 100,
          border: '1px solid var(--border2)',
          background: 'transparent',
          color: 'var(--text2)',
          cursor: 'pointer',
          textAlign: 'center',
          appearance: 'none',
          backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%2394a3b8' stroke-width='2'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E\")",
          backgroundRepeat: 'no-repeat',
          backgroundPosition: 'right 8px center',
          paddingRight: 24,
        }}
      >
        {YEARS.map(y => (
          <option key={y} value={y}>{y}</option>
        ))}
      </select>
    </div>
  );

  const exportBtn = (
    <button
      onClick={onExport}
      className="btn btn-secondary btn-sm"
      style={{ display: 'flex', alignItems: 'center', gap: 6 }}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" strokeWidth="2" strokeLinecap="round"
        strokeLinejoin="round">
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
        <polyline points="7 10 12 15 17 10"/>
        <line x1="12" y1="15" x2="12" y2="3"/>
      </svg>
      Export
    </button>
  );

  if (isMobile) {
    return (
      <div style={{
        position: 'fixed',
        top: 56,
        left: 0,
        right: 0,
        background: 'var(--surface)',
        borderBottom: '1px solid var(--border)',
        padding: '8px 16px',
        zIndex: 40,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 0' }}>
          {tabRow}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 0' }}>
          {intakeRow}
          {exportBtn}
        </div>
      </div>
    );
  }

  return (
    <div style={{
      position: 'fixed',
      top: 56,
      left: 0,
      right: 0,
      height: 48,
      background: 'var(--surface)',
      borderBottom: '1px solid var(--border)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '0 32px',
      zIndex: 40,
    }}>
      {/* LEFT - tab buttons */}
      {tabRow}

      {/* RIGHT - intake selector + export */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        {intakeRow}
        <div style={{ width: 1, height: 16, background: 'var(--border2)' }} />
        {exportBtn}
      </div>
    </div>
  );
}
