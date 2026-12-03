import { useState, useEffect, useRef } from 'react';
import { PILLARS, PILLAR_LIST, PILLAR_COLORS, getStageColor, stageColorByName } from '../constants';
import { getData, getCourseBranches } from '../api';
import { useIsMobile } from '../hooks/useIsMobile';

function darkenColor(hex) {
  if (!hex || !hex.startsWith('#')) return '#374151';
  try {
    const num = parseInt(hex.replace('#', ''), 16);
    const r = Math.max(0, (num >> 16) - 60);
    const g = Math.max(0, ((num >> 8) & 0xff) - 60);
    const b = Math.max(0, (num & 0xff) - 60);
    return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
  } catch {
    return '#374151';
  }
}

// getStageMap(courseName) => that course's flat { stageName: value } map, already scoped
// to the viewer's current location — see getCourseStageMap in the component below, which
// mirrors EntryPage.jsx's own helper of the same name/purpose.
function stTotal(getStageMap, stageName, accessibleCourses) {
  return accessibleCourses.reduce((a, c) => a + (getStageMap(c.name)[stageName] || 0), 0);
}

function plStTotal(getStageMap, pillar, stageName, accessibleCourses) {
  return accessibleCourses
    .filter(c => c.pillar === pillar)
    .reduce((a, c) => a + (getStageMap(c.name)[stageName] || 0), 0);
}

function emptyData() {
  const d = {};
  PILLAR_LIST.forEach(pl => PILLARS[pl].forEach(c => { d[c] = {}; }));
  return d;
}

function calcForecast(courseData) {
  const enrolled    = courseData?.['Enrolled'] || 0;
  const appReceived = courseData?.['Application Received'] || 0;
  const appSent     = courseData?.['Application Sent'] || 0;
  const hotProspect = courseData?.['Hot Prospect'] || 0;
  const approved    = courseData?.['Approved'] || 0;
  return Math.round(enrolled + (0.95 * appReceived) + (0.75 * appSent) + (0.50 * hotProspect) + approved);
}

function achColor(pct) {
  return pct >= 100 ? 'var(--green)' : pct >= 70 ? 'var(--amber)' : 'var(--red)';
}

const EXCLUDED_FROM_FUNNEL = ['Forecast', 'Target', 'Removed', 'Variance'];

export function KpiCard({ icon, value, label, subtitle, color, target, style }) {
  return (
    <div className="kpi-card" style={style}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 12 }}>
        <div>
          <div className="kpi-label">{label}</div>
          {subtitle && (
            <div style={{
              fontSize: 11,
              color: 'var(--text3)',
              fontWeight: 500,
              marginTop: 2,
              textTransform: 'none',
              letterSpacing: 0,
            }}>
              {subtitle}
            </div>
          )}
        </div>
        <div style={{ color, opacity: 0.8 }}>{icon}</div>
      </div>
      <div className="kpi-value" style={{ color }}>{value}</div>
      {target !== undefined && (
        <div style={{ marginTop: 8 }}>
          <div style={{ height: 4, borderRadius: 2, background: 'var(--border)', overflow: 'hidden', marginBottom: 4 }}>
            <div style={{
              height: '100%',
              borderRadius: 2,
              background: color,
              width: `${Math.min(100, target > 0 ? (value / target) * 100 : 0)}%`,
              transition: 'width 0.4s ease',
            }} />
          </div>
          <div style={{ fontSize: 10, color: 'var(--text3)', fontWeight: 500, display: 'flex', justifyContent: 'space-between' }}>
            <span>{target > 0 ? `${Math.round((value / target) * 100)}% of target` : 'No target set'}</span>
            <span>Target: {target}</span>
          </div>
        </div>
      )}
    </div>
  );
}

function FunnelChart({ getStageMap, stages, accessibleCourses, totalTarget, isMobile }) {
  const funnelStages = stages.filter(s => !EXCLUDED_FROM_FUNNEL.includes(s.name));
  const inquiryTotal = stTotal(getStageMap, 'Inquiry', accessibleCourses);
  const nonEnrolledStages = funnelStages.filter(s => s.name !== 'Enrolled');
  const maxVal = Math.max(
    ...nonEnrolledStages.map(s => stTotal(getStageMap, s.name, accessibleCourses)),
    1
  );

  const enrolledStage = funnelStages.find(s => s.name === 'Enrolled');
  const enrolledValue = enrolledStage ? stTotal(getStageMap, 'Enrolled', accessibleCourses) : 0;
  const enrolledColor = enrolledStage?.color || '#22c55e';
  const enrolledBarWidth = totalTarget > 0
    ? Math.min(100, (enrolledValue / totalTarget) * 100)
    : (maxVal > 0 ? (enrolledValue / maxVal) * 100 : 0);

  const forecastTotal = accessibleCourses.reduce((a, c) => a + calcForecast(getStageMap(c.name)), 0);
  const removedTotal = stTotal(getStageMap, 'Removed', accessibleCourses);
  const varianceTotal = (() => {
    if (inquiryTotal === 0) return null;
    const sumStages = accessibleCourses.reduce((a, c) => {
      const d = getStageMap(c.name);
      return a + (d['Lead (Contacted)'] || 0) + (d['Lead Connected'] || 0) +
        (d['Prospect'] || 0) + (d['Hot Prospect'] || 0) +
        (d['Application Sent'] || 0) + (d['Application Received'] || 0) +
        (d['Approved'] || 0) + (d['Enrolled'] || 0) + (d['Removed'] || 0);
    }, 0);
    return inquiryTotal - sumStages;
  })();
  const leadConnectedTotal = stTotal(getStageMap, 'Lead Connected', accessibleCourses);
  const conversionRateTotal = leadConnectedTotal > 0
    ? ((enrolledValue / leadConnectedTotal) * 100).toFixed(1)
    : null;
  const forecastColor = stageColorByName('Forecast', stages);
  const removedColor = '#78716c';

  return (
    // minWidth: 0 overrides the default min-width:auto a grid item gets from the outer
    // "1fr"/"1fr 1fr" charts grid in DashboardPage — without it, this card's min-content
    // width (computed from its own content, ignoring that .funnel-bar-track can shrink)
    // was winning over the grid track's "1fr" sizing, forcing the whole column wider than
    // the viewport on mobile and pushing the bars off the right edge instead of letting
    // them actually resize to fit. Confirmed directly: every .funnel-bar-track is already
    // flex:1 (not a fixed pixel width) and every .funnel-label already narrows via
    // isMobile — the bars were never hard-coded wide, the CONTAINER just wasn't being
    // constrained to the viewport in the first place.
    <div className="card" style={{ minWidth: 0 }}>
      <div className="card-header"><span className="card-title">Funnel</span></div>
      <div className="card-body">
        <div className="funnel-chart">
          {nonEnrolledStages.map((stage, i) => {
            const v = stTotal(getStageMap, stage.name, accessibleCourses);
            const color = stage.color || getStageColor(i);
            const barWidth = inquiryTotal > 0
              ? Math.min(100, (v / inquiryTotal) * 100)
              : (v / maxVal) * 100;

            return (
              <div key={stage.name} className="funnel-row">
                <div className="funnel-label" style={{ color, width: isMobile ? 80 : undefined }}>{stage.name}</div>
                <div className="funnel-bar-track">
                  <div className="funnel-bar-fill" style={{ width: `${barWidth}%`, background: color }} />
                </div>
                <div className="funnel-count">{v}</div>
              </div>
            );
          })}
          {enrolledStage && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 0 }}>
              <div className="funnel-label" style={{ color: enrolledColor, width: isMobile ? 80 : undefined }}>
                {enrolledStage.name}
              </div>
              <div className="funnel-bar-track" style={{ position: 'relative', flex: 1 }}>
                <div className="funnel-bar-fill" style={{ width: `${enrolledBarWidth}%`, background: enrolledColor }} />
                {totalTarget > 0 && (() => {
                  const enrolledMarkerPos = totalTarget > 0 && enrolledValue > totalTarget
                    ? (totalTarget / enrolledValue) * 100
                    : 100;
                  return (
                    <div style={{
                      position: 'absolute',
                      left: `${enrolledMarkerPos}%`,
                      top: 0,
                      width: 2,
                      height: '100%',
                      background: darkenColor(enrolledColor),
                      borderRadius: 1,
                      transform: 'translateX(-1px)',
                    }} />
                  );
                })()}
              </div>
              <div style={{
                width: 36, flexShrink: 0, textAlign: 'right',
                fontFamily: 'var(--mono)', fontWeight: 700, fontSize: 12,
                color: totalTarget > 0 && enrolledValue >= totalTarget ? '#16a34a' : 'var(--text)',
              }}>
                {enrolledValue}
                {totalTarget > 0 && (
                  <span style={{ fontSize: 10, color: 'var(--text3)', fontWeight: 400 }}>
                    /{totalTarget}
                  </span>
                )}
              </div>
            </div>
          )}
          <div style={{ borderTop: '1px dashed var(--border)', margin: '8px 0' }} />
          <div className="funnel-row">
            <div className="funnel-label" style={{ color: forecastColor, width: isMobile ? 80 : undefined }}>
              Forecast
              <span style={{ fontSize: 9, color: 'var(--text3)', fontStyle: 'italic', marginLeft: 4 }}>vs target</span>
            </div>
            <div className="funnel-bar-track" style={{ position: 'relative' }} title="Forecast vs Target">
              <div className="funnel-bar-fill" style={{
                width: `${totalTarget > 0 ? Math.min(100, (forecastTotal / totalTarget) * 100) : 0}%`,
                background: forecastColor,
              }} />
              {totalTarget > 0 && (() => {
                const forecastMarkerPos = forecastTotal > totalTarget
                  ? (totalTarget / forecastTotal) * 100
                  : 100;
                return (
                  <div style={{
                    position: 'absolute', left: `${forecastMarkerPos}%`, top: 0,
                    width: 2, height: '100%',
                    background: darkenColor(forecastColor),
                    borderRadius: 1, transform: 'translateX(-1px)',
                  }} />
                );
              })()}
            </div>
            <div style={{
              width: 36, flexShrink: 0, textAlign: 'right',
              fontFamily: 'var(--mono)', fontWeight: 700, fontSize: 12,
              color: totalTarget > 0 && forecastTotal >= totalTarget ? '#16a34a' : 'var(--text)',
            }}>
              {forecastTotal}
              {totalTarget > 0 && (
                <span style={{ fontSize: 10, color: 'var(--text3)', fontWeight: 400 }}>
                  /{totalTarget}
                </span>
              )}
            </div>
          </div>
          <div className="funnel-row">
            <div className="funnel-label" style={{ color: removedColor, width: isMobile ? 80 : undefined }}>Removed</div>
            <div className="funnel-bar-track">
              <div className="funnel-bar-fill" style={{
                width: `${inquiryTotal > 0 ? Math.min(100, (removedTotal / inquiryTotal) * 100) : 0}%`,
                background: removedColor,
              }} />
            </div>
            <div className="funnel-count">{removedTotal}</div>
          </div>
          <div className="funnel-row">
            <div className="funnel-label" style={{ color: '#b45309', width: isMobile ? 80 : undefined }}>Variance</div>
            <div className="funnel-bar-track" style={{ background: 'transparent', border: 'none' }} />
            <div style={{
              fontFamily: 'var(--mono)', fontWeight: 700, fontSize: 12,
              color: varianceTotal === null ? 'var(--text3)'
                : varianceTotal < 0 ? 'var(--red)'
                : varianceTotal > 5 ? 'var(--amber)'
                : 'var(--green)',
              width: 36, textAlign: 'right',
            }}>
              {varianceTotal === null ? '-' : `${varianceTotal}`}
            </div>
          </div>
          <div className="funnel-row">
            <div className="funnel-label" style={{ color: '#0d9488', width: isMobile ? 80 : undefined }}>Conversion Rate</div>
            <div className="funnel-bar-track" style={{ background: 'transparent', border: 'none' }} />
            <div style={{
              fontFamily: 'var(--mono)', fontWeight: 700, fontSize: 12,
              color: conversionRateTotal === null ? 'var(--text3)'
                : Number(conversionRateTotal) > 70 ? 'var(--green)'
                : Number(conversionRateTotal) >= 30 ? 'var(--amber)'
                : 'var(--red)',
              width: 36, textAlign: 'right',
            }}>
              {conversionRateTotal === null ? '-' : `${conversionRateTotal}%`}
            </div>
          </div>
        </div>
        {inquiryTotal === 0 && (
          <div style={{ fontSize: 11, color: 'var(--text3)', textAlign: 'center', marginTop: 8 }}>
            Enter inquiry numbers to see funnel proportions
          </div>
        )}
      </div>
    </div>
  );
}

function PillarPanel({ getStageMap, accessibleCourses, targets, isMobile }) {
  const totalEnrolled = stTotal(getStageMap, 'Enrolled', accessibleCourses);
  const totalTarget = accessibleCourses.reduce((a, c) => {
    const t = (targets || []).find(t => t.courseId === c.id);
    return a + (t?.target || 0);
  }, 0);
  const totalLeadConnected = stTotal(getStageMap, 'Lead Connected', accessibleCourses);
  const totalConversionRate = totalLeadConnected > 0
    ? ((totalEnrolled / totalLeadConnected) * 100).toFixed(1)
    : null;
  const conversionColor = (rate) => rate === null ? 'var(--text3)'
    : Number(rate) > 70 ? 'var(--green)'
    : Number(rate) >= 30 ? 'var(--amber)'
    : 'var(--red)';

  const plStagesTotal = (pl, names) => names.reduce((a, n) => a + plStTotal(getStageMap, pl, n, accessibleCourses), 0);

  const activePillars = PILLAR_LIST.filter(pl => accessibleCourses.some(c => c.pillar === pl));

  return (
    // Same minWidth:0 grid-item fix as FunnelChart's own root above — this flex column is
    // this component's contribution to the same outer charts grid, and without it the
    // Pillar Summary table below (whose .summary-table-scroll intentionally sizes itself
    // to width:max-content so its own overflow-x:auto container can scroll) was reporting
    // that full un-scrolled width as this column's min-content, forcing the grid track
    // wider than the viewport instead of letting the table's own scroll container do its
    // job — same root cause as the Funnel bars overflowing, just surfacing as "cramped
    // Pillar Summary" instead of "cut-off bars".
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
      {/* Enrolled by Pillar */}
      <div className="card">
        <div className="card-header"><span className="card-title">Enrolled by Pillar</span></div>
        <div className="card-body">
          <div className="pillar-bars">
            {activePillars.map(pl => {
              const enrolled = plStTotal(getStageMap, pl, 'Enrolled', accessibleCourses);
              const pillarTarget = accessibleCourses
                .filter(c => c.pillar === pl)
                .reduce((a, c) => {
                  const t = (targets || []).find(t => t.courseId === c.id);
                  return a + (t?.target || 0);
                }, 0);
              const barWidth = pillarTarget > 0
                ? (enrolled > pillarTarget ? 100 : (enrolled / pillarTarget) * 100)
                : (totalEnrolled > 0 ? (enrolled / totalEnrolled) * 100 : 0);
              const markerPosition = enrolled > pillarTarget && pillarTarget > 0
                ? (pillarTarget / enrolled) * 100
                : 100;
              return (
                <div key={pl} className="pillar-bar-row">
                  <div className="pillar-bar-label" style={{ width: isMobile ? 80 : undefined }}>{pl}</div>
                  <div className="pillar-bar-track" style={{ position: 'relative' }}>
                    <div className="pillar-bar-fill" style={{ width: `${barWidth}%`, background: PILLAR_COLORS[pl] }} />
                    {pillarTarget > 0 && (
                      <div style={{
                        position: 'absolute', left: `${markerPosition}%`, top: 0,
                        width: 2, height: '100%',
                        background: darkenColor(PILLAR_COLORS[pl]),
                        borderRadius: 1, transform: 'translateX(-1px)',
                      }} />
                    )}
                  </div>
                  <div style={{
                    fontFamily: 'var(--mono)', fontWeight: 700, fontSize: 12,
                    color: pillarTarget > 0 && enrolled >= pillarTarget ? '#16a34a' : 'var(--text)',
                    whiteSpace: 'nowrap', minWidth: 48, textAlign: 'right',
                  }}>
                    {enrolled}
                    {pillarTarget > 0 && (
                      <span style={{ fontSize: 10, color: 'var(--text3)', fontWeight: 400 }}>
                        /{pillarTarget}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Pillar Summary */}
      <div className="card">
        <div className="card-header"><span className="card-title">Pillar Summary</span></div>
        <div className="card-body" style={{ padding: '12px 0 0', overflowX: 'auto' }}>
          <table className="summary-table summary-table-scroll">
            <thead>
              <tr>
                <th style={{ textAlign: 'left', paddingLeft: 16, position: 'sticky', left: 0, background: 'var(--surface2)', zIndex: 2, boxShadow: '2px 0 4px rgba(0,0,0,0.08)' }}>Pillar</th>
                <th className="center">Inquiry</th>
                <th className="center">Leads</th>
                <th className="center">Prospects</th>
                <th className="center">Applications</th>
                <th className="center">Enrolled</th>
                <th className="center">Target</th>
                <th className="center">Conversion Rate</th>
                <th className="center">Achievement</th>
              </tr>
            </thead>
            <tbody>
              {activePillars.map(pl => {
                const pillarTarget = accessibleCourses
                  .filter(c => c.pillar === pl)
                  .reduce((a, c) => {
                    const t = (targets || []).find(t => t.courseId === c.id);
                    return a + (t?.target || 0);
                  }, 0);
                const inquiry = plStTotal(getStageMap, pl, 'Inquiry', accessibleCourses);
                const leads = plStagesTotal(pl, ['Lead Connected']);
                const prospects = plStagesTotal(pl, ['Hot Prospect', 'Application Sent']);
                const apps = plStagesTotal(pl, ['Application Received']);
                const enrolled = plStTotal(getStageMap, pl, 'Enrolled', accessibleCourses);
                const pct = pillarTarget > 0 ? Math.round((enrolled / pillarTarget) * 100) : null;
                const convRate = leads > 0 ? ((enrolled / leads) * 100).toFixed(1) : null;
                return (
                  <tr key={pl}>
                    <td style={{ paddingLeft: 16, position: 'sticky', left: 0, background: 'var(--surface)', zIndex: 1, boxShadow: '2px 0 4px rgba(0,0,0,0.06)' }}>
                      <span style={{
                        display: 'inline-block', width: 8, height: 8,
                        borderRadius: '50%', background: PILLAR_COLORS[pl], marginRight: 6,
                      }} />
                      {pl}
                    </td>
                    <td className="center">{inquiry || '-'}</td>
                    <td className="center">{leads || '-'}</td>
                    <td className="center">{prospects || '-'}</td>
                    <td className="center">{apps || '-'}</td>
                    <td className="center" style={{ color: 'var(--green)', fontWeight: 700 }}>{enrolled || '-'}</td>
                    <td className="center">{pillarTarget || '-'}</td>
                    <td className="center" style={{ fontWeight: 700, color: conversionColor(convRate) }}>
                      {convRate !== null ? `${convRate}%` : '-'}
                    </td>
                    <td className="center" style={{ fontWeight: 700, color: pct !== null ? achColor(pct) : undefined }}>
                      {pct !== null ? `${pct}%` : '-'}
                    </td>
                  </tr>
                );
              })}
              <tr className="total-row">
                <td style={{ paddingLeft: 16, position: 'sticky', left: 0, background: 'var(--surface2)', zIndex: 1, boxShadow: '2px 0 4px rgba(0,0,0,0.06)' }}>Total</td>
                <td className="center">{stTotal(getStageMap, 'Inquiry', accessibleCourses) || '-'}</td>
                <td className="center">{totalLeadConnected || '-'}</td>
                <td className="center">{stTotal(getStageMap, 'Hot Prospect', accessibleCourses) + stTotal(getStageMap, 'Application Sent', accessibleCourses) || '-'}</td>
                <td className="center">{stTotal(getStageMap, 'Application Received', accessibleCourses) || '-'}</td>
                <td className="center" style={{ color: 'var(--green)', fontWeight: 700 }}>{totalEnrolled || '-'}</td>
                <td className="center">{totalTarget || '-'}</td>
                <td className="center" style={{ fontWeight: 700, color: conversionColor(totalConversionRate) }}>
                  {totalConversionRate !== null ? `${totalConversionRate}%` : '-'}
                </td>
                <td className="center" style={{ fontWeight: 700, color: totalTarget > 0 ? achColor(Math.round((totalEnrolled / totalTarget) * 100)) : undefined }}>
                  {totalTarget > 0 ? `${Math.round((totalEnrolled / totalTarget) * 100)}%` : '-'}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export default function DashboardPage({ appUser, intake, stages, courses, targets, selectedCourseId, onCourseFilter, branches, personalSelectedLocation, onPersonalLocationFilter }) {
  const { month, year } = intake;
  const isMobile = useIsMobile();
  // Second, wider breakpoint — only used by the KPI row (6 cards need 3 columns below 1100px).
  const isNarrow = useIsMobile(1100);
  const [data, setData]       = useState(emptyData());
  const [loading, setLoading] = useState(true);
  const dataRequestId = useRef(0);
  // Personal location switcher — same pattern as EntryPage.jsx's personal view. Shared with
  // EntryPage.jsx's My Entry (App.jsx state, personalSelectedLocation/onPersonalLocationFilter
  // props) — same sharing pattern as teamSelectedLocation, so switching it here is reflected
  // there too, and vice versa. App.jsx initializes it once to the viewer's first assigned
  // location the first time appUser loads.
  const [personalLocationModalOpen, setPersonalLocationModalOpen] = useState(false);
  const [locationCourseIds, setLocationCourseIds] = useState(null);

  const activeBranches = (branches || [])
    .filter(b => b.active !== false)
    .sort((a, b) => a.order - b.order);
  // Only the viewer's OWN locations (not every branch in the system) — this is "my own work".
  const personalLocations = activeBranches.filter(b => (appUser?.branchIds || []).includes(b.id));
  const personalLocationName = activeBranches.find(b => b.id === personalSelectedLocation)?.name || '';

  useEffect(() => {
    if (!appUser?.email) return;
    const requestId = ++dataRequestId.current;
    getData(appUser.email, year, month)
      .then(res => {
        if (requestId !== dataRequestId.current) return; // superseded by a newer fetch
        setData(res?.payload || emptyData());
      })
      .catch(() => { if (requestId === dataRequestId.current) setData(emptyData()); })
      .finally(() => { if (requestId === dataRequestId.current) setLoading(false); });
  }, [appUser?.email, year, month]);

  // The location switcher modal has no input field of its own to hang an Escape onKeyDown
  // off of, so it gets its own listener instead.
  useEffect(() => {
    if (!personalLocationModalOpen) return;
    const handler = e => { if (e.key === 'Escape') setPersonalLocationModalOpen(false); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [personalLocationModalOpen]);

  // Row structure (which courses appear at all) comes from funnel-course-branches for the
  // switcher's selected location — admins get no restriction here (their own separate
  // entered-data heuristic below already scopes their view).
  useEffect(() => {
    if (appUser?.role === 'admin' || !personalSelectedLocation) { setLocationCourseIds(null); return; }
    getCourseBranches({ branchId: personalSelectedLocation })
      .then(res => {
        setLocationCourseIds(new Set((res || []).filter(cb => cb.active === true).map(cb => cb.courseId)));
      })
      .catch(() => setLocationCourseIds(new Set()));
  }, [appUser?.role, personalSelectedLocation]);

  // Scopes to whichever single location the switcher is on (or the viewer's only location,
  // or none if they have none assigned) — never a union across locations. With exactly 1
  // location, personalSelectedLocation IS that location, so this naturally collapses to
  // "show that location's courses" with no special-casing needed.
  const userCourseIds = appUser?.role === 'admin'
    ? null
    : (appUser?.coursesByBranch?.[personalSelectedLocation] || []);

  // Since the multi-location redesign, dxb-funnel's payload is nested per-location
  // ({ courseName: { branchId: { stageName: value } } }) — this personal view's
  // location-scoping infra above (personalSelectedLocation, the switcher) was built before
  // that migration and never updated for it, so every KPI/chart/table below was reading
  // data[courseName][stageName] directly against the new shape, silently missing every
  // stage and rendering 0/dash regardless of role or how much real data existed. Mirrors
  // EntryPage.jsx's own getCourseStageMap: scopes to whichever single location the
  // switcher is on (or the viewer's only location, or none if they have none assigned).
  const getCourseStageMap = (courseName) => data[courseName]?.[personalSelectedLocation] || {};

  const adminEnteredCourseNames = appUser?.role === 'admin'
    ? Object.keys(data).filter(courseName =>
        Object.values(getCourseStageMap(courseName)).some(v => v > 0)
      )
    : null;

  const accessibleCourses = (courses || []).filter(c => {
    if (c.active === false) return false;
    if (appUser?.role === 'admin') {
      if (adminEnteredCourseNames !== null && adminEnteredCourseNames.length > 0 &&
          !adminEnteredCourseNames.includes(c.name)) return false;
      if (adminEnteredCourseNames !== null && adminEnteredCourseNames.length === 0) return false;
    } else {
      if (userCourseIds !== null && !userCourseIds.includes(c.id)) return false;
      if (locationCourseIds !== null && !locationCourseIds.has(c.id)) return false;
    }
    if (selectedCourseId && c.id !== selectedCourseId) return false;
    return true;
  });

  const visibleStages = stages.filter(s => s.active !== false);

  const stageTotal = (stageName) =>
    accessibleCourses.reduce((a, c) => a + (getCourseStageMap(c.name)[stageName] || 0), 0);
  const stagesTotalByNames = (names) =>
    names.reduce((a, n) => a + stageTotal(n), 0);

  // Targets are now per course+branchId+email+intake — each BD rep has their own. This
  // personal view shows ONLY the viewing person's own targets at their own location, never
  // the whole location's aggregate (that's Team Entry/Team Dashboard's job) — so every
  // consumer below (totalTarget, PillarPanel, CourseSummary, exportCSV) reads from this
  // pre-filtered array instead of the raw targets prop.
  const myTargets = (targets || []).filter(t => t.branchId === personalSelectedLocation && t.email === appUser?.email);

  const totalTarget = accessibleCourses.reduce((a, c) => {
    const t = (myTargets || []).find(t => t.courseId === c.id);
    return a + (t?.target || 0);
  }, 0);

  // Forecast KPI card: same calcForecast() and the same per-course-round-then-sum shape as
  // FunnelChart's own forecastTotal, over the same accessibleCourses the Enrolled card uses —
  // so the card always equals the funnel's Forecast row for the same filters.
  const forecastTotal = accessibleCourses.reduce((a, c) => a + calcForecast(getCourseStageMap(c.name)), 0);

  useEffect(() => {
    const handler = () => {
      exportCSV(getCourseStageMap, accessibleCourses, visibleStages, myTargets,
        appUser, month, year, selectedCourseId, courses);
    };
    window.addEventListener('dxb-export-dashboard', handler);
    return () => window.removeEventListener('dxb-export-dashboard', handler);
  }, [data, personalSelectedLocation, accessibleCourses, visibleStages, myTargets,
    appUser, month, year, selectedCourseId, courses]);

  if (loading) {
    return (
      <div className="page-body" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 300 }}>
        <div style={{ color: 'var(--text3)', fontSize: 13 }}><span className="spin">⟳</span> Loading…</div>
      </div>
    );
  }

  if (appUser?.role === 'admin' && Object.keys(data).length > 0 && adminEnteredCourseNames?.length === 0) {
    return (
      <>
        <div className="page-header">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div>
              <div className="page-title">My Dashboard</div>
              <div className="page-subtitle">{appUser?.name} · {month} {year} intake</div>
            </div>
          </div>
        </div>
        <div className="page-body">
          <div className="empty-state">
            <div className="empty-state-icon">📊</div>
            <div className="empty-state-text">
              No personal entries yet for this intake period.
              <br/>
              <span style={{ fontSize: 12, color: 'var(--text3)', marginTop: 6, display: 'block' }}>
                Go to My Entry to add your data.
              </span>
            </div>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="page-header">
        <div style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', alignItems: isMobile ? 'flex-start' : 'center', justifyContent: 'space-between', gap: isMobile ? 10 : 0 }}>
          <div>
            <div className="page-title">My Dashboard</div>
            <div className="page-subtitle">{appUser?.name} · {month} {year} intake</div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {personalLocations.length > 1 && (
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => setPersonalLocationModalOpen(true)}
                style={{ display: 'flex', alignItems: 'center', gap: 6 }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/>
                  <circle cx="12" cy="10" r="3"/>
                </svg>
                {personalLocationName}
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="17 1 21 5 17 9"/>
                  <path d="M3 11V9a4 4 0 0 1 4-4h14"/>
                  <polyline points="7 23 3 19 7 15"/>
                  <path d="M21 13v2a4 4 0 0 1-4 4H3"/>
                </svg>
              </button>
            )}
            {selectedCourseId && (
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => onCourseFilter(null)}
                style={{ whiteSpace: 'nowrap' }}
              >
                Clear filter
              </button>
            )}
            <select
              value={selectedCourseId || ''}
              onChange={e => onCourseFilter(e.target.value || null)}
              style={{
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
              }}
            >
            <option value="">All Programs</option>
            {(courses || [])
              .filter(c => {
                if (appUser?.role !== 'admin') {
                  return c.active !== false
                    && (userCourseIds === null || userCourseIds.includes(c.id))
                    && (locationCourseIds === null || locationCourseIds.has(c.id));
                }
                return c.active !== false && adminEnteredCourseNames?.includes(c.name);
              })
              .map(c => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))
            }
            </select>
          </div>
        </div>
      </div>

      <div className="page-body" style={{ padding: isMobile ? '16px' : '28px 32px' }}>
        {/* KPI row */}
        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : isNarrow ? 'repeat(3, 1fr)' : 'repeat(6, 1fr)', gap: isMobile ? 10 : 14, marginBottom: 22 }}>
          <KpiCard
            icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>}
            value={stageTotal('Inquiry')}
            label="Inquiries"
            color={stageColorByName('Inquiry', stages)}
          />
          <KpiCard
            icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>}
            value={stagesTotalByNames(['Lead Connected'])}
            label="Leads"
            subtitle="Connected"
            color={stageColorByName('Lead Connected', stages)}
          />
          <KpiCard
            icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/></svg>}
            value={stagesTotalByNames(['Hot Prospect', 'Application Sent'])}
            label="Hot Prospects"
            subtitle="Hot Prospect + Application Sent"
            color={stageColorByName('Application Sent', stages)}
          />
          <KpiCard
            icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>}
            value={stagesTotalByNames(['Application Received', 'Approved'])}
            label="Applications"
            subtitle="Application Received + Approved"
            color={stageColorByName('Application Received', stages)}
          />
          <KpiCard
            icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 10v6M2 10l10-5 10 5-10 5z"/><path d="M6 12v5c3 3 9 3 12 0v-5"/></svg>}
            value={stageTotal('Enrolled')}
            label="Enrolled"
            color={stageColorByName('Enrolled', stages)}
            target={totalTarget}
            style={isMobile ? { gridColumn: 'span 2' } : undefined}
          />
          <KpiCard
            icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/></svg>}
            value={forecastTotal}
            label="Forecast"
            color={stageColorByName('Forecast', stages)}
            target={totalTarget}
            style={isMobile ? { gridColumn: 'span 2' } : undefined}
          />
        </div>

        {/* Charts */}
        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 16 }}>
          <FunnelChart getStageMap={getCourseStageMap} stages={visibleStages} accessibleCourses={accessibleCourses} totalTarget={totalTarget} isMobile={isMobile} />
          <PillarPanel getStageMap={getCourseStageMap} accessibleCourses={accessibleCourses} targets={myTargets} isMobile={isMobile} />
        </div>

        {/* Course Summary */}
        <CourseSummary getStageMap={getCourseStageMap} accessibleCourses={accessibleCourses} targets={myTargets} />

      </div>
      {personalLocationModalOpen && (
        <div className="modal-overlay" onClick={e => e.target === e.currentTarget && setPersonalLocationModalOpen(false)}>
          <div className="modal" style={{ maxWidth: 340 }}>
            <div className="modal-header">
              <span className="modal-title">Select Location</span>
              <button className="btn btn-icon btn-secondary" onClick={() => setPersonalLocationModalOpen(false)}>✕</button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {personalLocations.map(b => (
                <button
                  key={b.id}
                  onClick={() => { onPersonalLocationFilter(b.id); setPersonalLocationModalOpen(false); }}
                  style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    width: '100%', textAlign: 'left', padding: '10px 12px', borderRadius: 8,
                    border: 'none', cursor: 'pointer', fontSize: 13, fontFamily: 'var(--font)',
                    background: personalSelectedLocation === b.id ? 'var(--accent-lt)' : 'transparent',
                    color: personalSelectedLocation === b.id ? 'var(--accent)' : 'var(--text)',
                    fontWeight: personalSelectedLocation === b.id ? 700 : 400,
                  }}
                >
                  {b.name}
                  {personalSelectedLocation === b.id && (
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12"/>
                    </svg>
                  )}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function CourseSummary({ getStageMap, accessibleCourses, targets }) {
  const sorted = [...accessibleCourses].sort((a, b) => {
    const pillarDiff = PILLAR_LIST.indexOf(a.pillar) - PILLAR_LIST.indexOf(b.pillar);
    if (pillarDiff !== 0) return pillarDiff;
    return a.order - b.order;
  });

  const rows = sorted.map(c => {
    const cd = getStageMap(c.name);
    const inquiry   = cd['Inquiry'] || 0;
    const leads     = cd['Lead Connected'] || 0;
    const prospects = (cd['Hot Prospect'] || 0) + (cd['Application Sent'] || 0);
    const apps      = cd['Application Received'] || 0;
    const forecast  = calcForecast(cd);
    const enrolled  = cd['Enrolled'] || 0;
    const target    = (targets || []).find(t => t.courseId === c.id)?.target || 0;
    const ach       = target > 0 ? Math.round((enrolled / target) * 100) : null;
    const convRate  = leads > 0 ? ((enrolled / leads) * 100).toFixed(1) : null;
    return { c, inquiry, leads, prospects, apps, forecast, enrolled, target, ach, convRate };
  });

  const totals = rows.reduce((a, r) => ({
    inquiry:   a.inquiry   + r.inquiry,
    leads:     a.leads     + r.leads,
    prospects: a.prospects + r.prospects,
    apps:      a.apps      + r.apps,
    forecast:  a.forecast  + r.forecast,
    enrolled:  a.enrolled  + r.enrolled,
    target:    a.target    + r.target,
  }), { inquiry: 0, leads: 0, prospects: 0, apps: 0, forecast: 0, enrolled: 0, target: 0 });

  const totalAch = totals.target > 0 ? Math.round((totals.enrolled / totals.target) * 100) : null;
  const totalConvRate = totals.leads > 0 ? ((totals.enrolled / totals.leads) * 100).toFixed(1) : null;
  const conversionColor = (rate) => rate === null ? 'var(--text3)'
    : Number(rate) > 70 ? 'var(--green)'
    : Number(rate) >= 30 ? 'var(--amber)'
    : 'var(--red)';

  const fmt = (v) => v || '-';

  return (
    <div className="card" style={{ marginTop: 16 }}>
      <div className="card-header">
        <span className="card-title">Program Summary</span>
      </div>
      <div className="card-body" style={{ padding: '12px 0 0' }}>
        <div style={{ overflowX: 'auto' }}>
          <table className="summary-table summary-table-scroll" style={{ fontSize: 12 }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'left', paddingLeft: 16, position: 'sticky', left: 0, background: 'var(--surface2)', zIndex: 2, boxShadow: '2px 0 4px rgba(0,0,0,0.08)' }}>Program</th>
                <th className="center">Inquiry</th>
                <th className="center">Leads</th>
                <th className="center">Prospects</th>
                <th className="center">Applications</th>
                <th className="center">Forecast</th>
                <th className="center">Enrolled</th>
                <th className="center">Target</th>
                <th className="center">Conversion Rate</th>
                <th className="center">Achievement</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ c, inquiry, leads, prospects, apps, forecast, enrolled, target, ach, convRate }) => (
                <tr key={c.id}>
                  <td style={{ paddingLeft: 16, position: 'sticky', left: 0, background: 'var(--surface)', zIndex: 1, boxShadow: '2px 0 4px rgba(0,0,0,0.06)' }}>{c.name}</td>
                  <td className="center">{fmt(inquiry)}</td>
                  <td className="center">{fmt(leads)}</td>
                  <td className="center">{fmt(prospects)}</td>
                  <td className="center">{fmt(apps)}</td>
                  <td className="center">{fmt(forecast)}</td>
                  <td className="center" style={{ color: 'var(--green)', fontWeight: 700 }}>{fmt(enrolled)}</td>
                  <td className="center">{fmt(target)}</td>
                  <td className="center" style={{ fontWeight: 700, color: conversionColor(convRate) }}>
                    {convRate !== null ? `${convRate}%` : '-'}
                  </td>
                  <td className="center" style={{ fontWeight: 700, color: ach !== null ? achColor(ach) : undefined }}>
                    {ach !== null ? `${ach}%` : '-'}
                  </td>
                </tr>
              ))}
              <tr className="total-row">
                <td style={{ paddingLeft: 16, position: 'sticky', left: 0, background: 'var(--surface2)', zIndex: 1, boxShadow: '2px 0 4px rgba(0,0,0,0.06)' }}>Total</td>
                <td className="center">{fmt(totals.inquiry)}</td>
                <td className="center">{fmt(totals.leads)}</td>
                <td className="center">{fmt(totals.prospects)}</td>
                <td className="center">{fmt(totals.apps)}</td>
                <td className="center">{fmt(totals.forecast)}</td>
                <td className="center" style={{ color: 'var(--green)', fontWeight: 700 }}>{fmt(totals.enrolled)}</td>
                <td className="center">{fmt(totals.target)}</td>
                <td className="center" style={{ fontWeight: 700, color: conversionColor(totalConvRate) }}>
                  {totalConvRate !== null ? `${totalConvRate}%` : '-'}
                </td>
                <td className="center" style={{ fontWeight: 700, color: totalAch !== null ? achColor(totalAch) : undefined }}>
                  {totalAch !== null ? `${totalAch}%` : '-'}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function exportCSV(getStageMap, accessibleCourses, visibleStages, targets,
  appUser, month, year, selectedCourseId, courses) {
  const exportCourses = selectedCourseId
    ? accessibleCourses.filter(c => c.id === selectedCourseId)
    : accessibleCourses;

  const headers = ['Pillar', 'Program',
    ...visibleStages.map(s => s.name), 'Target'];

  const rows = exportCourses.map(c => {
    const target = (targets || []).find(t => t.courseId === c.id)?.target || 0;
    return [
      c.pillar, c.name,
      ...visibleStages.map(s => getStageMap(c.name)[s.name] || 0),
      target,
    ];
  });

  const csv = [headers, ...rows].map(r => r.join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  const coursePart = selectedCourseId
    ? '_' + ((courses || []).find(c => c.id === selectedCourseId)?.name || '')
        .replace(/\s+/g, '-')
    : '';
  a.download = `DXB_${appUser?.name?.replace(/\s+/g, '-')}${coursePart}_${year}-${month}.csv`;
  a.click();
}
