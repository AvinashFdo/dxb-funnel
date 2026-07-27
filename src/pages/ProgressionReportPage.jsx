import { useState, useEffect, useRef } from 'react';
import { PILLAR_LIST, PILLAR_COLORS } from '../constants';
import { getUsers, getSnapshots } from '../api';
import { useIsMobile } from '../hooks/useIsMobile';

const filterControlStyle = {
  padding: '5px 10px',
  border: '1px solid var(--border2)',
  borderRadius: 8,
  fontSize: 12,
  fontFamily: 'var(--font)',
  color: 'var(--text)',
  background: 'var(--surface)',
  cursor: 'pointer',
  outline: 'none',
  minWidth: 160,
};

export default function ProgressionReportPage({ appUser, courses }) {
  const isMobile = useIsMobile();
  const isAdminOrManager = appUser?.role === 'admin' || appUser?.role === 'manager';

  const [reps, setReps] = useState([]);
  const [selectedEmail, setSelectedEmail] = useState(null);
  // null = untouched (placeholder state), [] = "All Programs" explicitly, [...] = specific programs
  const [selectedCourseIds, setSelectedCourseIds] = useState(null);
  const [courseDropdownOpen, setCourseDropdownOpen] = useState(false);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [snapshots, setSnapshots] = useState(null);
  const [loading, setLoading] = useState(false);
  const requestIdRef = useRef(0);

  useEffect(() => {
    getUsers()
      .then(res => setReps((res || []).filter(u => u.role === 'user')))
      .catch(() => setReps([]));
  }, []);

  const coursesByPillar = PILLAR_LIST.reduce((acc, pillar) => {
    acc[pillar] = (courses || [])
      .filter(c => c.pillar === pillar && c.active !== false)
      .sort((a, b) => a.order - b.order);
    return acc;
  }, {});

  const filtersReady = !!selectedEmail && selectedCourseIds !== null && !!startDate && !!endDate;

  useEffect(() => {
    if (!filtersReady) { setSnapshots(null); return; }
    setLoading(true);
    const requestId = ++requestIdRef.current;
    getSnapshots({ email: selectedEmail, startDate, endDate })
      .then(res => {
        if (requestId !== requestIdRef.current) return; // superseded by a newer fetch
        setSnapshots(res || []);
      })
      .catch(() => { if (requestId === requestIdRef.current) setSnapshots([]); })
      .finally(() => { if (requestId === requestIdRef.current) setLoading(false); });
  }, [filtersReady, selectedEmail, startDate, endDate]);

  const toggleCourse = (courseId) => {
    setSelectedCourseIds(prev => {
      const current = prev || [];
      return current.includes(courseId)
        ? current.filter(id => id !== courseId)
        : [...current, courseId];
    });
  };

  const courseLabel = selectedCourseIds === null
    ? 'Select Program(s)…'
    : selectedCourseIds.length === 0
      ? 'All Programs'
      : selectedCourseIds.length === 1
        ? ((courses || []).find(c => c.id === selectedCourseIds[0])?.name || '1 Program')
        : `${selectedCourseIds.length} Programs selected`;

  const selectedRepName = selectedEmail
    ? (reps.find(r => r.email === selectedEmail)?.name || selectedEmail)
    : null;

  if (!isAdminOrManager) return null;

  return (
    <>
      <div className="page-header">
        <div style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', alignItems: isMobile ? 'flex-start' : 'center', justifyContent: 'space-between', gap: isMobile ? 8 : 0 }}>
          <div>
            <div className="page-title">Progression Report</div>
            <div className="page-subtitle">Track a rep&apos;s pipeline numbers over a date range</div>
          </div>
        </div>
      </div>

      <div className="page-body" style={{ padding: isMobile ? '16px' : '28px 32px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, marginBottom: 22 }}>
          <select
            value={selectedEmail || ''}
            onChange={e => setSelectedEmail(e.target.value || null)}
            style={filterControlStyle}
          >
            <option value="">Select a rep…</option>
            {reps.map(r => (
              <option key={r.email} value={r.email}>{r.name || r.email}</option>
            ))}
          </select>

          <div style={{ position: 'relative' }}>
            <button
              type="button"
              onClick={() => setCourseDropdownOpen(o => !o)}
              style={{ ...filterControlStyle, display: 'flex', alignItems: 'center', gap: 8, minWidth: 200 }}
            >
              <span style={{ flex: 1, textAlign: 'left', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {courseLabel}
              </span>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                <path d="M6 9l6 6 6-6"/>
              </svg>
            </button>

            {courseDropdownOpen && (
              <>
                <div onClick={() => setCourseDropdownOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 49 }} />
                <div style={{
                  position: 'absolute', top: '100%', left: 0, marginTop: 4,
                  background: 'var(--surface)', border: '1px solid var(--border2)', borderRadius: 8,
                  boxShadow: '0 4px 16px rgba(0,0,0,0.12)', padding: 12, minWidth: 260, maxHeight: 320,
                  overflowY: 'auto', zIndex: 50,
                }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 12, fontWeight: 600, color: 'var(--text)', marginBottom: 8 }}>
                    <input
                      type="checkbox"
                      checked={selectedCourseIds !== null && selectedCourseIds.length === 0}
                      onChange={() => setSelectedCourseIds([])}
                    />
                    All Programs
                  </label>
                  <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '0 0 8px' }} />
                  {PILLAR_LIST.filter(pl => (coursesByPillar[pl] || []).length > 0).map(pillar => (
                    <div key={pillar} style={{ marginBottom: 8 }}>
                      <div style={{ fontSize: 11, fontWeight: 700, color: PILLAR_COLORS[pillar], textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 4 }}>
                        {pillar}
                      </div>
                      {coursesByPillar[pillar].map(c => (
                        <label key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text2)', cursor: 'pointer', padding: '2px 0' }}>
                          <input
                            type="checkbox"
                            checked={(selectedCourseIds || []).includes(c.id)}
                            onChange={() => toggleCourse(c.id)}
                          />
                          {c.name}
                        </label>
                      ))}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>

          <input
            type="date"
            value={startDate}
            onChange={e => setStartDate(e.target.value)}
            style={filterControlStyle}
          />
          <span style={{ fontSize: 12, color: 'var(--text3)' }}>to</span>
          <input
            type="date"
            value={endDate}
            onChange={e => setEndDate(e.target.value)}
            style={filterControlStyle}
          />
        </div>

        {!filtersReady ? (
          <div className="empty-state">
            <div className="empty-state-text">
              Select a rep, at least one program, and a date range to view their progression.
            </div>
          </div>
        ) : loading ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 200 }}>
            <div style={{ color: 'var(--text3)', fontSize: 13 }}>
              <span className="spin">⟳</span> Loading progression data…
            </div>
          </div>
        ) : (
          <div style={{ fontSize: 13, color: 'var(--text2)' }}>
            Loaded {snapshots?.length || 0} snapshots for {selectedRepName} from {startDate} to {endDate}
          </div>
        )}
      </div>
    </>
  );
}
