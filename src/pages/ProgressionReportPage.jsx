import { useState, useEffect, useRef, useMemo } from 'react';
import { PILLAR_LIST, PILLAR_COLORS, stageColorByName } from '../constants';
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

// Duplicated per-file, matching the existing convention in EntryPage.jsx/DashboardPage.jsx/TeamPage.jsx
// (see CLAUDE.md's note on calcForecast/calcVariance being intentionally duplicated per consumer).
function calcForecast(courseData) {
  const enrolled    = courseData?.['Enrolled'] || 0;
  const appReceived = courseData?.['Application Received'] || 0;
  const appSent     = courseData?.['Application Sent'] || 0;
  const hotProspect = courseData?.['Hot Prospect'] || 0;
  const approved    = courseData?.['Approved'] || 0;
  return Math.round(enrolled + (0.95 * appReceived) + (0.75 * appSent) + (0.50 * hotProspect) + (0.98 * approved));
}

function calcVariance(courseData) {
  const inquiry = courseData?.['Inquiry'] || 0;
  if (inquiry === 0) return null;
  const leadC       = courseData?.['Lead (Contacted)'] || 0;
  const leadCo      = courseData?.['Lead Connected'] || 0;
  const prospect    = courseData?.['Prospect'] || 0;
  const hotProspect = courseData?.['Hot Prospect'] || 0;
  const appSent     = courseData?.['Application Sent'] || 0;
  const appReceived = courseData?.['Application Received'] || 0;
  const approved    = courseData?.['Approved'] || 0;
  const enrolled    = courseData?.['Enrolled'] || 0;
  const removed     = courseData?.['Removed'] || 0;
  const sumStages   = leadC + leadCo + prospect + hotProspect + appSent + appReceived + approved + enrolled + removed;
  return inquiry - sumStages;
}

function formatStageName(name) {
  if (name.length <= 10) return name;
  const words = name.split(' ');
  if (words.length === 1) return name;
  const mid = Math.ceil(words.length / 2);
  return (
    <>
      {words.slice(0, mid).join(' ')}
      <br/>
      {words.slice(mid).join(' ')}
    </>
  );
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// Parses "YYYY-MM-DD" into its raw numeric parts via string split — never handed to
// the Date constructor as a bare string, since a date-only string with an appended
// time-of-day (e.g. "T00:00:00") is parsed as LOCAL midnight, not UTC. Converting that
// back with toISOString() re-expresses it in UTC, which shifts the date backward by one
// day for any timezone ahead of UTC (e.g. Dubai, UTC+4) — the exact off-by-one this fixes.
function parseISODate(str) {
  const [y, m, d] = str.split('-').map(Number);
  return { y, m, d };
}

function formatUTCDate(ms) {
  const d = new Date(ms);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function dateRange(start, end) {
  if (!start || !end) return [];
  const s = parseISODate(start);
  const e = parseISODate(end);
  const startMs = Date.UTC(s.y, s.m - 1, s.d);
  const endMs   = Date.UTC(e.y, e.m - 1, e.d);
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) return [];
  const dates = [];
  for (let ms = startMs; ms <= endMs; ms += MS_PER_DAY) {
    dates.push(formatUTCDate(ms));
  }
  return dates;
}

// Builds one stage's value/delta across every date in range. Target is a constant
// (courses have no historical/dated target — only the current funnel-targets value),
// so it never participates in delta comparisons. For every other column, a date with
// no snapshot, or a snapshot where this course was never touched, is treated as a true
// gap: delta lookback skips straight past it to the last date that had a real value.
function buildStageSeries(dates, snapshotsByDate, courseName, stageName, targetValue) {
  if (stageName === 'Target') {
    return dates.map(date => ({ date, value: targetValue, delta: null }));
  }
  let lastActual = null;
  return dates.map(date => {
    const snapshot = snapshotsByDate.get(date);
    const courseData = snapshot?.payload?.[courseName];
    let value = null;
    if (courseData !== undefined) {
      if (stageName === 'Forecast') value = calcForecast(courseData);
      else if (stageName === 'Variance') value = calcVariance(courseData); // may itself be null
      else value = Object.prototype.hasOwnProperty.call(courseData, stageName) ? courseData[stageName] : null;
    }
    let delta = null;
    if (value !== null && lastActual !== null) delta = value - lastActual;
    if (value !== null) lastActual = value;
    return { date, value, delta };
  });
}

export default function ProgressionReportPage({ appUser, courses, stages, targets }) {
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

  // "All Locations" sum convention (excludes legacy no-branchId rows) — same as
  // EntryPage.jsx's getCourseTarget / TeamPage.jsx's getCourseTargetValue with no location filter.
  const getCourseTarget = (courseId) =>
    (targets || [])
      .filter(t => t.courseId === courseId && t.branchId != null)
      .reduce((sum, t) => sum + (t.target || 0), 0);

  const visibleStages = [...(stages || [])]
    .filter(s => s.active !== false)
    .sort((a, b) => a.order - b.order);

  const selectedCourseObjects = (() => {
    if (selectedCourseIds === null) return [];
    const active = (courses || []).filter(c => c.active !== false);
    const list = selectedCourseIds.length === 0
      ? active
      : active.filter(c => selectedCourseIds.includes(c.id));
    return [...list].sort((a, b) => {
      const pillarDiff = PILLAR_LIST.indexOf(a.pillar) - PILLAR_LIST.indexOf(b.pillar);
      return pillarDiff !== 0 ? pillarDiff : a.order - b.order;
    });
  })();

  const dates = dateRange(startDate, endDate);
  const snapshotsByDate = useMemo(
    () => new Map((snapshots || []).map(s => [s.date, s])),
    [snapshots]
  );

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
        ) : selectedCourseObjects.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-text">
              No programs match the current selection.
            </div>
          </div>
        ) : (
          <div>
            <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text2)', marginBottom: 14 }}>
              {selectedRepName} · {startDate} to {endDate}
            </div>
            {selectedCourseObjects.map(course => {
              const targetValue = getCourseTarget(course.id);
              const seriesByStage = Object.fromEntries(
                visibleStages.map(s => [s.name, buildStageSeries(dates, snapshotsByDate, course.name, s.name, targetValue)])
              );
              return (
                <div className="card" key={course.id} style={{ marginBottom: 16 }}>
                  <div className="card-header"><span className="card-title">{course.name}</span></div>
                  <div className="card-body" style={{ padding: 0 }}>
                    <div className="entry-table-wrap" style={{ border: 'none', borderRadius: 0, boxShadow: 'none', maxHeight: 'none' }}>
                      <table className="entry-table">
                        <thead>
                          <tr>
                            <th>Date</th>
                            {visibleStages.map(s => (
                              <th key={s.name} style={{ background: s.name === 'Target' ? '#166534' : stageColorByName(s.name, stages), color: '#fff' }}>
                                {formatStageName(s.name)}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {dates.map((date, i) => (
                            <tr key={date}>
                              <td>{date}</td>
                              {visibleStages.map(s => {
                                const { value, delta } = seriesByStage[s.name][i];
                                const display = value === null ? '-' : value;
                                const valueColor = s.name === 'Variance'
                                  ? (value === null ? 'var(--text3)'
                                    : value < 0 ? 'var(--red)'
                                    : value > 5 ? 'var(--amber)'
                                    : 'var(--green)')
                                  : 'var(--text)';
                                return (
                                  <td key={s.name}>
                                    {/* Outer flex centers the number span itself; the number span's own box
                                        (minWidth, textAlign) never changes size based on delta presence, since
                                        the delta badge is positioned absolutely — taken out of flow entirely —
                                        so it can never push the number left/right. */}
                                    <div style={{ display: 'flex', justifyContent: 'center' }}>
                                      <span style={{
                                        position: 'relative', display: 'inline-block',
                                        minWidth: 20, textAlign: 'center',
                                        fontFamily: 'var(--mono)', fontWeight: 600, fontSize: 12, color: valueColor,
                                      }}>
                                        {display}
                                        {delta !== null && delta !== 0 && (
                                          <span style={{
                                            position: 'absolute', left: '100%', top: '50%',
                                            transform: 'translateY(-50%)', marginLeft: 4, whiteSpace: 'nowrap',
                                            display: 'inline-flex', alignItems: 'center', gap: 2,
                                            fontSize: 10, fontWeight: 700, color: delta > 0 ? 'var(--green)' : 'var(--red)',
                                          }}>
                                            <svg width="8" height="8" viewBox="0 0 24 24" fill="currentColor">
                                              {delta > 0
                                                ? <path d="M12 4L20 18H4Z"/>
                                                : <path d="M12 20L4 6H20Z"/>}
                                            </svg>
                                            {Math.abs(delta)}
                                          </span>
                                        )}
                                      </span>
                                    </div>
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
