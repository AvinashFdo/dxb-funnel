import { useMsal } from '@azure/msal-react';
import { useIsMobile } from '../hooks/useIsMobile';
import { CURRENT_PAGE_STORAGE_KEY } from '../constants';

const AVATAR_PALETTE = ['#0C4A6E','#2E6FA3','#C2622D','#3A7D5B','#7C3AED','#BE185D'];

function avatarColor(name) {
  let h = 0;
  for (const c of (name || '')) h = (h * 31 + c.charCodeAt(0)) & 0xffff;
  return AVATAR_PALETTE[h % AVATAR_PALETTE.length];
}

function getInitials(name) {
  const parts = (name || '?').trim().split(/\s+/);
  return parts.length === 1
    ? parts[0][0].toUpperCase()
    : (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export default function TopBar({ currentPage, onNavigate, appUser }) {
  const { instance } = useMsal();
  const isMobile = useIsMobile();

  const handleSignOut = () => {
    // So a different person signing in on the same browser doesn't inherit this person's
    // last page (App.jsx restores this from sessionStorage on refresh — see its comments).
    sessionStorage.removeItem(CURRENT_PAGE_STORAGE_KEY);
    instance.clearCache();
    window.location.href = window.location.origin;
  };

  return (
    <header style={{
      position: 'fixed',
      top: 0,
      left: 0,
      right: 0,
      height: 56,
      background: '#FFFFFF',
      borderBottom: '1px solid #E2E8F0',
      display: 'flex',
      alignItems: 'center',
      padding: isMobile ? '0 16px' : '0 1.5rem',
      gap: '0.75rem',
      zIndex: 1000,
    }}>
      {/* LEFT */}
      <div
        onClick={() => onNavigate('entry')}
        style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', cursor: 'pointer' }}
      >
        <img src="/logo.png" alt="NEXT Education Group" style={{ height: 24, width: 24, objectFit: 'contain' }} />
        <div>
          <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)', lineHeight: 1.2 }}>
            DXB Enrolment Funnel
          </div>
          {!isMobile && (
            <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 1 }}>
              NEXT Education Group
            </div>
          )}
        </div>
      </div>

      {/* SPACER */}
      <div style={{ flex: 1 }} />

      {/* RIGHT */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        {(appUser?.role === 'admin' || appUser?.role === 'manager') && (
          <button
            onClick={() => onNavigate('admin')}
            title="User Management"
            style={{
              background: 'none',
              border: 'none',
              color: currentPage === 'admin' ? 'var(--accent)' : '#1E293B',
              cursor: 'pointer',
              padding: '4px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <PeopleIcon />
          </button>
        )}

        <div style={{
          width: 28,
          height: 28,
          borderRadius: '50%',
          background: avatarColor(appUser?.name || appUser?.email),
          color: '#fff',
          fontSize: '0.65rem',
          fontWeight: 700,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          userSelect: 'none',
        }}>
          {getInitials(appUser?.name || appUser?.email)}
        </div>

        {!isMobile && (
          <div>
            <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#1E293B', whiteSpace: 'nowrap' }}>
              {appUser?.name || appUser?.email}
            </div>
            <div style={{
              fontSize: '0.6rem',
              fontWeight: 600,
              textTransform: 'uppercase',
              letterSpacing: '0.05em',
              color: { admin: '#F59E0B', manager: '#7c3aed', user: '#3B82F6' }[appUser?.role] || '#3B82F6',
            }}>
              {appUser?.role || 'user'}
            </div>
          </div>
        )}

        <button
          onClick={handleSignOut}
          title="Sign out"
          style={{
            background: 'none',
            border: 'none',
            color: '#1E293B',
            cursor: 'pointer',
            padding: '4px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <SignOutIcon />
        </button>
      </div>
    </header>
  );
}

function PeopleIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/>
      <circle cx="9" cy="7" r="4"/>
      <path d="M23 21v-2a4 4 0 0 0-3-3.87"/>
      <path d="M16 3.13a4 4 0 0 1 0 7.75"/>
    </svg>
  );
}

function SignOutIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>
      <polyline points="16 17 21 12 16 7"/>
      <line x1="21" y1="12" x2="9" y2="12"/>
    </svg>
  );
}
