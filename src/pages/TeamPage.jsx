import { useState, useEffect, useRef } from 'react';
import { PILLARS, PILLAR_LIST, PILLAR_COLORS, getStageColor, stageColorByName } from '../constants';
import { getTeamData, getUsers, getCourseBranches } from '../api';
import { useIsMobile } from '../hooks/useIsMobile';

const AVATAR_PALETTE = ['#0C4A6E', '#2E6FA3', '#C2622D', '#3A7D5B', '#7C3AED', '#BE185D'];

function getInitials(name) {
  const parts = (name || '?').trim().split(/\s+/);
  return parts.length === 1
    ? parts[0][0].toUpperCase()
    : (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function avatarColor(name) {
  let h = 0;
  for (const c of (name || '')) h = (h * 31 + c.charCodeAt(0)) & 0xffff;
  return AVATAR_PALETTE[h % AVATAR_PALETTE.length];
}

function downloadCSV(csv, filename) {
  const blob = new Blob([csv], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
}

function stTotal(data, stageName, courses) {
  return (courses || [])
    .filter(c => c.active !== false)
    .reduce((a, c) => a + (data[c.name]?.[stageName] || 0), 0);
}

function plStTotal(data, pillar, stageName, courses) {
  return (courses || [])
    .filter(c => c.active !== false && c.pillar === pillar)
    .reduce((a, c) => a + (data[c.name]?.[stageName] || 0), 0);
}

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

const EXCLUDED_FROM_FUNNEL = ['Forecast', 'Target', 'Removed', 'Variance'];

function calcForecast(courseData) {
  const enrolled    = courseData?.['Enrolled'] || 0;
  const appReceived = courseData?.['Application Received'] || 0;
  const appSent     = courseData?.['Application Sent'] || 0;
  const hotProspect = courseData?.['Hot Prospect'] || 0;
  const approved    = courseData?.['Approved'] || 0;
  return Math.round(enrolled + (0.95 * appReceived) + (0.75 * appSent) + (0.50 * hotProspect) + approved);
}

function emptyAgg() {
  const d = {};
  PILLAR_LIST.forEach(pl => PILLARS[pl].forEach(c => { d[c] = {}; }));
  return d;
}

// Targets are now per course+branchId+email+intake (one row per BD rep), not one row per
// course+location — so the team-wide aggregate for a course+location is the SUM of every
// contributing rep's own row there, not a single lookup. With a specific location selected,
// sums every row at that location; with "All Locations" (null), sums every row for the
// course across every location (this page has no disabledFrom-chronology gating on that sum
// yet — see the Known outstanding work note in CLAUDE.md for the pre-existing narrow gap).
function getCourseTargetValue(targets, courseId, teamSelectedLocation) {
  if (!teamSelectedLocation) {
    return (targets || [])
      .filter(t => t.courseId === courseId)
      .reduce((sum, t) => sum + (t.target || 0), 0);
  }
  return (targets || [])
    .filter(t => t.courseId === courseId && t.branchId === teamSelectedLocation)
    .reduce((sum, t) => sum + (t.target || 0), 0);
}

// One specific person's own target for a course — used wherever the view is scoped to a
// single member (teamSelectedEmail set, or a per-member breakdown row), where the displayed
// number must be THAT person's own assigned target, never the whole team's sum.
function getCourseTargetForEmail(targets, courseId, teamSelectedLocation, email) {
  if (!teamSelectedLocation) {
    return (targets || [])
      .filter(t => t.courseId === courseId && t.email === email)
      .reduce((sum, t) => sum + (t.target || 0), 0);
  }
  const t = (targets || []).find(t => t.courseId === courseId && t.branchId === teamSelectedLocation && t.email === email);
  return t?.target ?? 0;
}

// Since the multi-location redesign, dxb-funnel's payload is nested per-location
// ({ courseName: { branchId: { stageName: value } } }), not the old flat
// { courseName: { stageName: value } } shape. With a specific location selected, this
// scopes to just that location's numbers; with no location selected (this page has no
// location switcher of its own yet — see CLAUDE.md), it sums across every branchId the
// user holds data for under this course. Unlike EntryPage.jsx's equivalent "All Locations"
// sum, this does NOT yet gate a location's contribution by that course-branch pair's
// disabledFrom/active status (allCourseBranchActive) — out of scope for this fix, which is
// about reading the correct nested shape, not about disable-chronology.
function getCourseStageMap(payload, courseName, teamSelectedLocation) {
  const byBranch = payload?.[courseName] || {};
  if (teamSelectedLocation) return byBranch[teamSelectedLocation] || {};
  const merged = {};
  Object.values(byBranch).forEach(stageMap => {
    Object.entries(stageMap || {}).forEach(([stage, val]) => {
      merged[stage] = (merged[stage] || 0) + (val || 0);
    });
  });
  return merged;
}

// A user's assigned course IDs, replacing the old flat `userRecord.courses` field (which
// no longer exists — see coursesByBranch under DynamoDB tables in CLAUDE.md). With a
// specific location selected, scoped to just that location's assignment; with none
// selected, the union across every location the user is assigned to.
function getUserCourseIds(userRecord, teamSelectedLocation) {
  if (!userRecord) return [];
  if (teamSelectedLocation) return userRecord.coursesByBranch?.[teamSelectedLocation] || [];
  return Object.values(userRecord.coursesByBranch || {}).flat();
}

function aggregateTeamData(teamEntries, activeEmails, teamSelectedLocation) {
  const agg = emptyAgg();
  Object.entries(teamEntries)
    .filter(([email]) => activeEmails.has(email))
    .forEach(([, entry]) => {
      const payload = entry?.payload || {};
      Object.keys(payload).forEach(course => {
        if (!agg[course]) agg[course] = {};
        const stageMap = getCourseStageMap(payload, course, teamSelectedLocation);
        Object.entries(stageMap).forEach(([stage, val]) => {
          agg[course][stage] = (agg[course][stage] || 0) + (val || 0);
        });
      });
    });
  return agg;
}

export default function TeamPage({ intake, stages, courses, targets, branches, teamSelectedCourseId, onTeamCourseFilter, teamSelectedEmail, onTeamMemberFilter, teamSelectedPillar, onTeamPillarFilter, teamSelectedLocation, onTeamLocationFilter }) {
  const { month, year } = intake;
  const isMobile = useIsMobile();
  // Second, wider breakpoint — only used by the KPI row (6 cards need 3 columns below 1100px).
  const isNarrow = useIsMobile(1100);
  const [teamEntries, setTeamEntries] = useState({});
  const [loading, setLoading]         = useState(true);
  const [users, setUsers]             = useState([]);
  const [programExpanded, setProgramExpanded] = useState(false);
  const [locationCourseIds, setLocationCourseIds] = useState(null);
  // Modal-based location switcher, same pattern as EntryPage.jsx's Team Entry switcher —
  // this REPLACES the plain Locations <select> that used to sit as a peer alongside
  // Member/Pillar/Program below.
  const [locationModalOpen, setLocationModalOpen] = useState(false);
  const teamDataRequestId = useRef(0);
  const locationRequestId = useRef(0);

  useEffect(() => {
    getUsers()
      .then(res => setUsers(res || []))
      .catch(() => setUsers([]));
  }, []);

  // Same reasoning as EntryPage.jsx's own location modal: it has no input field of its own
  // to hang an Escape onKeyDown off of, so it gets its own document-level listener.
  useEffect(() => {
    if (!locationModalOpen) return;
    const handler = e => { if (e.key === 'Escape') setLocationModalOpen(false); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [locationModalOpen]);

  useEffect(() => {
    const requestId = ++teamDataRequestId.current;
    getTeamData(year, month)
      .then(res => {
        if (requestId !== teamDataRequestId.current) return; // superseded by a newer fetch
        setTeamEntries(res || {});
      })
      .catch(() => { if (requestId === teamDataRequestId.current) setTeamEntries({}); })
      .finally(() => { if (requestId === teamDataRequestId.current) setLoading(false); });
  }, [year, month]);

  // Row structure (which courses appear at all) for a selected location comes entirely
  // from funnel-course-branches — never from whether any entry data exists.
  useEffect(() => {
    const requestId = ++locationRequestId.current;
    if (!teamSelectedLocation) { setLocationCourseIds(null); return; }
    getCourseBranches({ branchId: teamSelectedLocation })
      .then(res => {
        if (requestId !== locationRequestId.current) return; // superseded by a newer fetch
        setLocationCourseIds(new Set((res || []).filter(cb => cb.active === true).map(cb => cb.courseId)));
      })
      .catch(() => { if (requestId === locationRequestId.current) setLocationCourseIds(new Set()); });
  }, [teamSelectedLocation]);

  const activeBranches = (branches || [])
    .filter(b => b.active !== false)
    .sort((a, b) => a.order - b.order);

  const visibleStages = stages.filter(s => s.active !== false);
  const breakdownStages = visibleStages.filter(s => !['Forecast', 'Variance', 'Target'].includes(s.name));
  // Reps counted toward every aggregate below: active users, narrowed to the selected location (if any)
  const activeUserEmails = new Set(
    users
      .filter(u => !teamSelectedLocation || u.branchIds?.includes(teamSelectedLocation))
      .map(u => u.email)
  );
  const agg = aggregateTeamData(teamEntries, activeUserEmails, teamSelectedLocation);

  // Derived labels for member/course filter
  const selectedMemberRecord = teamSelectedEmail
    ? users.find(u => u.email === teamSelectedEmail)
    : null;

  // Location filter always wins, even over a specific member's real data: if the
  // selected member isn't actually assigned to the selected location, none of their
  // data should ever surface, regardless of which courses that location happens to offer.
  const memberExcludedByLocation = !!(
    teamSelectedEmail && teamSelectedLocation && !selectedMemberRecord?.branchIds?.includes(teamSelectedLocation)
  );

  const filteredCourses = (() => {
    if (memberExcludedByLocation) return [];
    let list = teamSelectedCourseId
      ? (courses || []).filter(c => c.active !== false && c.id === teamSelectedCourseId)
      : (courses || []).filter(c => c.active !== false);
    if (locationCourseIds !== null) list = list.filter(c => locationCourseIds.has(c.id));
    if (teamSelectedPillar) list = list.filter(c => c.pillar === teamSelectedPillar);
    if (teamSelectedEmail) {
      const userRecord = users.find(u => u.email === teamSelectedEmail);
      if (userRecord) {
        const userCourseIds = getUserCourseIds(userRecord, teamSelectedLocation);
        if (userCourseIds.length > 0) {
          const memberPayload = teamEntries[teamSelectedEmail]?.payload || {};
          // Keep a course if it's part of the member's current assignment OR they have
          // real entered data for it (e.g. they were reassigned after entering data) —
          // current assignment alone must never hide genuine historical entries.
          list = list.filter(c =>
            userCourseIds.includes(c.id) ||
            Object.values(getCourseStageMap(memberPayload, c.name, teamSelectedLocation)).some(v => v > 0)
          );
        }
      }
    }
    return list;
  })();

  const filteredAgg = (() => {
    if (memberExcludedByLocation) return {};
    if (!teamSelectedEmail) return agg;
    const entry = teamEntries[teamSelectedEmail];
    const payload = entry?.payload || {};
    const result = {};
    filteredCourses.forEach(c => { result[c.name] = getCourseStageMap(payload, c.name, teamSelectedLocation); });
    return result;
  })();

  // No member selected → team-wide sum across every contributing rep at this location (or
  // all locations). A specific member selected → that person's own target only, matching
  // filteredAgg's own scoping just above (which already narrows every stage number down to
  // that one member's payload) — the funnel/pillar/course views stay internally consistent.
  const getCourseTarget = (courseId) => teamSelectedEmail
    ? getCourseTargetForEmail(targets, courseId, teamSelectedLocation, teamSelectedEmail)
    : getCourseTargetValue(targets, courseId, teamSelectedLocation);

  const funnelStages = visibleStages.filter(s => !EXCLUDED_FROM_FUNNEL.includes(s.name));
  const nonEnrolledStages = funnelStages.filter(s => s.name !== 'Enrolled');
  const enrolledStage = funnelStages.find(s => s.name === 'Enrolled');
  const enrolledValue = stTotal(filteredAgg, 'Enrolled', filteredCourses);
  const inquiryTotal = stTotal(filteredAgg, 'Inquiry', filteredCourses);
  const maxVal = Math.max(
    ...nonEnrolledStages.map(s => stTotal(filteredAgg, s.name, filteredCourses)),
    1
  );
  const totalEnrolled = enrolledValue;

  const stageTotal = (stageName) =>
    filteredCourses.reduce((a, c) => a + (filteredAgg[c.name]?.[stageName] || 0), 0);
  const stagesTotalByNames = (names) =>
    names.reduce((a, n) => a + stageTotal(n), 0);

  const totalTarget = filteredCourses.reduce((a, c) => a + getCourseTarget(c.id), 0);

  // Team Forecast KPI card: same calcForecast() and the same per-course-round-then-sum shape as
  // the Team Funnel's own Forecast row (its forecastTotalTeam IIFE, left untouched), over the
  // same filteredCourses/filteredAgg the Enrolled card uses — so the card always equals that row.
  const forecastTotal = filteredCourses.reduce((a, c) => a + calcForecast(filteredAgg[c.name] || {}), 0);

  const achColor = (pct) =>
    pct >= 100 ? 'var(--green)' : pct >= 70 ? 'var(--amber)' : 'var(--red)';

  // Individual member rows (default summary view). Built from activeUserEmails (the full
  // active roster for this location), NOT from Object.entries(teamEntries) — teamEntries
  // only has a key for someone who has an actual dxb-funnel DATA entry this intake; a rep
  // with ONLY a target set (funnel-targets is a separate table, never written by entering
  // stage data) would otherwise never appear as a row at all, regardless of any filter.
  const members = [...activeUserEmails].map(email => {
    const entry      = teamEntries[email];
    const p          = entry?.payload || {};
    const userRecord = users.find(u => u.email === email);
    const name       = userRecord?.name || entry?.name || email;
    const courseIds  = getUserCourseIds(userRecord, teamSelectedLocation);
    const enr = filteredCourses.reduce((a, c) => a + (getCourseStageMap(p, c.name, teamSelectedLocation)['Enrolled'] || 0), 0);
    const inq = filteredCourses.reduce((a, c) => a + (getCourseStageMap(p, c.name, teamSelectedLocation)['Inquiry'] || 0), 0);
    const leadConnected = filteredCourses.reduce((a, c) => a + (getCourseStageMap(p, c.name, teamSelectedLocation)['Lead Connected'] || 0), 0);
    const memberTarget = (() => {
      const relevantCourses = filteredCourses.filter(c => {
        const hasTarget = getCourseTargetForEmail(targets, c.id, teamSelectedLocation, email) > 0;
        if (userRecord?.role === 'admin') {
          const courseData = getCourseStageMap(p, c.name, teamSelectedLocation);
          const hasData = Object.values(courseData).some(v => v > 0);
          return hasData || hasTarget;
        }
        // A real target must count even for a course this person is no longer currently
        // assigned to (e.g. reassigned since the target was set) — same "assignment OR real
        // data/value" principle as getInquiryEditCandidates, just applied to targets here.
        return courseIds.includes(c.id) || hasTarget;
      });
      // This row is already scoped to ONE member — their own target, never
      // getCourseTarget's team-wide sum (which would show the same total on every row).
      return relevantCourses.reduce((a, c) => a + getCourseTargetForEmail(targets, c.id, teamSelectedLocation, email), 0);
    })();
    return { email, name, enr, inq, leadConnected, memberTarget };
  })
    // Default-view-only filter: hide a person with NO data across any of their courses AND
    // NO target set anywhere — same hasData||hasTarget pattern already used for the course-
    // breakdown filters above (mode 1's memberCourses, mode 2's courseMembers), just OR'd
    // across every filteredCourse for this person instead of checked one course at a time.
    // Someone with a real target but zero entered data must still show (that's the whole
    // point of building this roster from activeUserEmails instead of teamEntries — see the
    // comment above) — only a person with BOTH nothing entered AND no target anywhere is
    // dropped here.
    .filter(m => {
      const hasData = filteredCourses.some(c =>
        Object.values(getCourseStageMap(teamEntries[m.email]?.payload || {}, c.name, teamSelectedLocation)).some(v => v > 0)
      );
      const hasTarget = filteredCourses.some(c => getCourseTargetForEmail(targets, c.id, teamSelectedLocation, m.email) > 0);
      return hasData || hasTarget;
    });

  const visibleMembers = teamSelectedPillar
    ? members.filter(m => {
        const userRecord = users.find(u => u.email === m.email);
        if (!userRecord) return false;
        if (userRecord.role === 'admin') return true;
        const userCourseIds = getUserCourseIds(userRecord, teamSelectedLocation);
        return (courses || []).some(c =>
          c.active !== false &&
          c.pillar === teamSelectedPillar &&
          userCourseIds.includes(c.id)
        );
      })
    : members;

  // Derived labels for member/course filter (selectedMemberRecord computed above)
  const selectedMemberName = selectedMemberRecord?.name
    || (teamSelectedEmail ? (teamEntries[teamSelectedEmail]?.name || teamSelectedEmail) : null);
  const selectedCourseName = teamSelectedCourseId
    ? (courses || []).find(c => c.id === teamSelectedCourseId)?.name
    : null;
  const selectedLocationName = teamSelectedLocation
    ? (branches || []).find(b => b.id === teamSelectedLocation)?.name
    : null;

  // Changing location resets Member/Pillar/Program back to "All" — same pattern
  // onTeamMemberFilter already uses when a higher-level filter changes. onTeamLocationFilter
  // is called last purely for readability (resets first, new selection last) — it no longer
  // matters for correctness: App.jsx's onTeamMemberFilter(null) wrapper used to ALSO reset
  // teamSelectedLocation to null as a side effect, which would have silently clobbered the
  // location set here if this call order were reversed. That side effect was removed (a real
  // bug — it broke viewing a multi-location member's numbers scoped to one location, since
  // picking the member always reset the location switcher back to "All Locations") — location
  // now only ever changes via its own dedicated switcher, never as a side effect of picking a
  // member. See CLAUDE.md if this history needs revisiting.
  const handleLocationChange = (locationId) => {
    onTeamMemberFilter(null);
    onTeamPillarFilter(null);
    onTeamCourseFilter(null);
    onTeamLocationFilter(locationId);
    setLocationModalOpen(false);
  };

  let summaryTitle = 'Member Summary';
  if (teamSelectedEmail && teamSelectedCourseId) {
    summaryTitle = `${selectedMemberName} - ${selectedCourseName}`;
  } else if (teamSelectedEmail) {
    summaryTitle = `${selectedMemberName} - program breakdown`;
  }

  const isFiltered = !!(teamSelectedEmail || teamSelectedCourseId || teamSelectedPillar || teamSelectedLocation);
  const kpiPrefix = isFiltered ? '' : 'Team ';

  const subtitle = (() => {
    if (!isFiltered) return `Aggregated · ${month} ${year} intake`;
    const parts = [];
    if (selectedMemberName) parts.push(selectedMemberName); else parts.push('All Members');
    if (selectedLocationName) parts.push(selectedLocationName); else parts.push('All Locations');
    if (teamSelectedPillar) parts.push(teamSelectedPillar); else parts.push('All Pillars');
    if (selectedCourseName) parts.push(selectedCourseName); else parts.push('All Programs');
    parts.push(`${month} ${year}`);
    return `Showing: ${parts.join(' · ')}`;
  })();

  useEffect(() => {
    const handler = () => {
      exportTeamCSV(teamEntries, filteredCourses, visibleStages,
        targets, users, month, year,
        teamSelectedEmail, teamSelectedCourseId, courses, teamSelectedLocation);
    };
    window.addEventListener('dxb-export-team', handler);
    return () => window.removeEventListener('dxb-export-team', handler);
  }, [teamEntries, filteredCourses, visibleStages, targets,
    users, month, year, teamSelectedEmail, teamSelectedCourseId, courses, teamSelectedLocation]);

  if (loading) {
    return (
      <div className="page-body" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 300 }}>
        <div style={{ color: 'var(--text3)', fontSize: 13 }}><span className="spin">⟳</span> Loading team data…</div>
      </div>
    );
  }

  return (
    <>
      <div className="page-header">
        <div style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: isMobile ? 10 : 0 }}>
          <div>
            <div className="page-title">Team View</div>
            <div className="page-subtitle">{subtitle}</div>
          </div>
          {/* Location switcher (top) + Member/Pillar/Program filters (below, same
              right-alignment) grouped into one column, so the switcher visually anchors the
              filter row beneath it rather than the filters spanning their own full-width row. */}
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: isMobile ? 'flex-start' : 'flex-end', gap: 10 }}>
            {/* Location switcher: modal-based, same pattern as EntryPage.jsx's Team Entry
                switcher — deliberately sits separate from the Member/Pillar/Program row
                below, rather than as a peer dropdown among them. Picking a location resets
                those three back to "All" (handleLocationChange), same as onTeamMemberFilter
                already does for course+pillar when a member is picked — but, unlike
                onTeamMemberFilter, picking a member never resets location back the other way
                (see handleLocationChange's own comment for why that mattered as a real bug). */}
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => setLocationModalOpen(true)}
              style={{ display: 'flex', alignItems: 'center', gap: 6 }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/>
                <circle cx="12" cy="10" r="3"/>
              </svg>
              {selectedLocationName || 'All Locations'}
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="17 1 21 5 17 9"/>
                <path d="M3 11V9a4 4 0 0 1 4-4h14"/>
                <polyline points="7 23 3 19 7 15"/>
                <path d="M21 13v2a4 4 0 0 1-4 4H3"/>
              </svg>
            </button>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: isMobile ? 'flex-start' : 'flex-end' }}>
            <select
              value={teamSelectedEmail || ''}
              onChange={e => onTeamMemberFilter(e.target.value || null)}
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
              <option value="">All Members</option>
              {Object.entries(teamEntries)
                .filter(([email]) => {
                  const userRecord = users.find(u => u.email === email);
                  if (!userRecord) return false;
                  // Once a specific location is picked, the option list itself scopes to
                  // members actually assigned there — "All Locations" keeps today's
                  // unscoped default (every user with an entry, regardless of location).
                  if (teamSelectedLocation) return userRecord.branchIds?.includes(teamSelectedLocation);
                  return true;
                })
                .map(([email, entry]) => {
                  const userRecord = users.find(u => u.email === email);
                  const name = userRecord?.name || entry?.name || email;
                  return <option key={email} value={email}>{name}</option>;
                })}
            </select>
            <select
              value={teamSelectedPillar || ''}
              onChange={e => {
                onTeamPillarFilter(e.target.value || null);
                onTeamCourseFilter(null);
              }}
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
                minWidth: 140,
              }}
            >
              <option value="">All Pillars</option>
              {PILLAR_LIST.filter(p => {
                // Same source of truth as the Program dropdown just below (locationCourseIds,
                // from GET /course-branches — active rows for the selected location): a
                // pillar only appears if it has at least one course actually offered there.
                if (!teamSelectedLocation || locationCourseIds === null) return true;
                return (courses || []).some(c => c.pillar === p && c.active !== false && locationCourseIds.has(c.id));
              }).map(p => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
            <select
              value={teamSelectedCourseId || ''}
              onChange={e => onTeamCourseFilter(e.target.value || null)}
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
              {(() => {
                let list;
                if (!teamSelectedEmail) {
                  list = (courses || []).filter(c => c.active !== false);
                } else {
                  const userRecord = users.find(u => u.email === teamSelectedEmail);
                  if (!userRecord || userRecord.role === 'admin') {
                    list = (courses || []).filter(c => c.active !== false);
                  } else {
                    const userCourseIds = getUserCourseIds(userRecord, teamSelectedLocation);
                    const memberPayload = teamEntries[teamSelectedEmail]?.payload || {};
                    list = (courses || []).filter(c =>
                      c.active !== false && (
                        userCourseIds.includes(c.id) ||
                        Object.values(getCourseStageMap(memberPayload, c.name, teamSelectedLocation)).some(v => v > 0)
                      )
                    );
                  }
                }
                if (locationCourseIds !== null) list = list.filter(c => locationCourseIds.has(c.id));
                if (teamSelectedPillar) list = list.filter(c => c.pillar === teamSelectedPillar);
                return list;
              })().map(c => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
            {isFiltered && (
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  onTeamMemberFilter(null);
                  onTeamCourseFilter(null);
                  onTeamPillarFilter(null);
                  onTeamLocationFilter(null);
                }}
                style={{ whiteSpace: 'nowrap' }}
              >
                Clear filters
              </button>
            )}
            </div>
          </div>
        </div>
      </div>

      <div className="page-body" style={{ padding: isMobile ? '16px' : '28px 32px' }}>
        {/* KPIs */}
        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : isNarrow ? 'repeat(3, 1fr)' : 'repeat(6, 1fr)', gap: isMobile ? 10 : 14, marginBottom: 22 }}>
          <div className="kpi-card">
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 12 }}>
              <div className="kpi-label">{kpiPrefix}Inquiries</div>
              <div style={{ color: stageColorByName('Inquiry', stages), opacity: 0.8 }}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>
              </div>
            </div>
            <div className="kpi-value" style={{ color: stageColorByName('Inquiry', stages) }}>{stageTotal('Inquiry')}</div>
          </div>
          <div className="kpi-card">
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 12 }}>
              <div>
                <div className="kpi-label">{kpiPrefix}Leads</div>
                <div style={{ fontSize: 11, color: 'var(--text3)', fontWeight: 500, marginTop: 2, textTransform: 'none', letterSpacing: 0 }}>Connected</div>
              </div>
              <div style={{ color: stageColorByName('Lead Connected', stages), opacity: 0.8 }}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
              </div>
            </div>
            <div className="kpi-value" style={{ color: stageColorByName('Lead Connected', stages) }}>{stagesTotalByNames(['Lead Connected'])}</div>
          </div>
          <div className="kpi-card">
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 12 }}>
              <div>
                <div className="kpi-label">{kpiPrefix}Hot Prospects</div>
                <div style={{ fontSize: 11, color: 'var(--text3)', fontWeight: 500, marginTop: 2, textTransform: 'none', letterSpacing: 0 }}>Hot Prospect + Application Sent</div>
              </div>
              <div style={{ color: stageColorByName('Application Sent', stages), opacity: 0.8 }}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/></svg>
              </div>
            </div>
            <div className="kpi-value" style={{ color: stageColorByName('Application Sent', stages) }}>{stagesTotalByNames(['Hot Prospect', 'Application Sent'])}</div>
          </div>
          <div className="kpi-card">
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 12 }}>
              <div>
                <div className="kpi-label">{kpiPrefix}Applications</div>
                <div style={{ fontSize: 11, color: 'var(--text3)', fontWeight: 500, marginTop: 2, textTransform: 'none', letterSpacing: 0 }}>Application Received + Approved</div>
              </div>
              <div style={{ color: stageColorByName('Application Received', stages), opacity: 0.8 }}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
              </div>
            </div>
            <div className="kpi-value" style={{ color: stageColorByName('Application Received', stages) }}>{stagesTotalByNames(['Application Received', 'Approved'])}</div>
          </div>
          <div className="kpi-card" style={isMobile ? { gridColumn: 'span 2' } : undefined}>
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 12 }}>
              <div className="kpi-label">{kpiPrefix}Enrolled</div>
              <div style={{ color: stageColorByName('Enrolled', stages), opacity: 0.8 }}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 10v6M2 10l10-5 10 5-10 5z"/><path d="M6 12v5c3 3 9 3 12 0v-5"/></svg>
              </div>
            </div>
            <div className="kpi-value" style={{ color: stageColorByName('Enrolled', stages) }}>{stageTotal('Enrolled')}</div>
            <div style={{ marginTop: 8 }}>
              <div style={{ height: 4, borderRadius: 2, background: 'var(--border)', overflow: 'hidden', marginBottom: 4 }}>
                <div style={{
                  height: '100%', borderRadius: 2, background: stageColorByName('Enrolled', stages),
                  width: `${Math.min(100, totalTarget > 0 ? (stageTotal('Enrolled') / totalTarget) * 100 : 0)}%`,
                  transition: 'width 0.4s ease',
                }} />
              </div>
              <div style={{ fontSize: 10, color: 'var(--text3)', fontWeight: 500, display: 'flex', justifyContent: 'space-between' }}>
                <span>{totalTarget > 0 ? `${Math.round((stageTotal('Enrolled') / totalTarget) * 100)}% of target` : 'No target set'}</span>
                <span>Target: {totalTarget}</span>
              </div>
            </div>
          </div>
          <div className="kpi-card" style={isMobile ? { gridColumn: 'span 2' } : undefined}>
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 12 }}>
              <div className="kpi-label">{kpiPrefix}Forecast</div>
              <div style={{ color: '#0d9488', opacity: 0.8 }}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/></svg>
              </div>
            </div>
            <div className="kpi-value" style={{ color: '#0d9488' }}>{forecastTotal}</div>
            <div style={{ marginTop: 8 }}>
              <div style={{ height: 4, borderRadius: 2, background: 'var(--border)', overflow: 'hidden', marginBottom: 4 }}>
                <div style={{
                  height: '100%', borderRadius: 2, background: '#0d9488',
                  width: `${Math.min(100, totalTarget > 0 ? (forecastTotal / totalTarget) * 100 : 0)}%`,
                  transition: 'width 0.4s ease',
                }} />
              </div>
              <div style={{ fontSize: 10, color: 'var(--text3)', fontWeight: 500, display: 'flex', justifyContent: 'space-between' }}>
                <span>{totalTarget > 0 ? `${Math.round((forecastTotal / totalTarget) * 100)}% of target` : 'No target set'}</span>
                <span>Target: {totalTarget}</span>
              </div>
            </div>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '40fr 60fr', gap: 16, alignItems: 'start' }}>
          {/* Left column */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Funnel */}
          <div className="card">
            <div className="card-header"><span className="card-title">Team Funnel</span></div>
            <div className="card-body">
              <div className="funnel-chart">
                {nonEnrolledStages.map((stage, i) => {
                  const v = stTotal(filteredAgg, stage.name, filteredCourses);
                  const color = stage.color || getStageColor(i);
                  const barWidth = inquiryTotal > 0
                    ? Math.min(100, (v / inquiryTotal) * 100)
                    : (v / maxVal) * 100;
                  return (
                    <div key={stage.name} className="funnel-row">
                      <div className="funnel-label" style={{ color }}>{stage.name}</div>
                      <div className="funnel-bar-track">
                        <div className="funnel-bar-fill" style={{ width: `${barWidth}%`, background: color }} />
                      </div>
                      <div className="funnel-count">{v}</div>
                    </div>
                  );
                })}
                {enrolledStage && (() => {
                  const enrolledColor = enrolledStage.color || getStageColor(funnelStages.indexOf(enrolledStage));
                  const enrolledBarWidth = totalTarget > 0
                    ? (enrolledValue > totalTarget ? 100 : (enrolledValue / totalTarget) * 100)
                    : (maxVal > 0 ? (enrolledValue / maxVal) * 100 : 0);
                  const markerPos = totalTarget > 0 && enrolledValue > totalTarget
                    ? (totalTarget / enrolledValue) * 100
                    : 100;
                  return (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 0 }}>
                      <div className="funnel-label" style={{ color: enrolledColor }}>{enrolledStage.name}</div>
                      <div className="funnel-bar-track" style={{ position: 'relative', flex: 1 }}>
                        <div className="funnel-bar-fill" style={{ width: `${enrolledBarWidth}%`, background: enrolledColor }} />
                        {totalTarget > 0 && (
                          <div style={{
                            position: 'absolute', left: `${markerPos}%`, top: 0,
                            width: 2, height: '100%',
                            background: darkenColor(enrolledColor),
                            borderRadius: 1, transform: 'translateX(-1px)',
                          }} />
                        )}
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
                  );
                })()}
                {(() => {
                  const forecastTotalTeam = filteredCourses.reduce((a, c) =>
                    a + calcForecast(filteredAgg[c.name] || {}), 0);
                  const removedTotalTeam = filteredCourses.reduce((a, c) =>
                    a + (filteredAgg[c.name]?.['Removed'] || 0), 0);
                  const varianceTotalTeam = (() => {
                    const inq = filteredCourses.reduce((a, c) =>
                      a + (filteredAgg[c.name]?.['Inquiry'] || 0), 0);
                    if (inq === 0) return null;
                    const sumStages = filteredCourses.reduce((a, c) => {
                      const d = filteredAgg[c.name] || {};
                      return a +
                        (d['Lead (Contacted)'] || 0) + (d['Lead Connected'] || 0) +
                        (d['Prospect'] || 0) + (d['Hot Prospect'] || 0) +
                        (d['Application Sent'] || 0) + (d['Application Received'] || 0) +
                        (d['Approved'] || 0) + (d['Enrolled'] || 0) + (d['Removed'] || 0);
                    }, 0);
                    return inq - sumStages;
                  })();
                  const leadConnectedTotalTeam = stTotal(filteredAgg, 'Lead Connected', filteredCourses);
                  const conversionRateTeam = leadConnectedTotalTeam > 0 ? ((totalEnrolled / leadConnectedTotalTeam) * 100).toFixed(1) : null;
                  return (
                    <>
                      <div style={{ borderTop: '1px dashed var(--border)', margin: '8px 0' }} />
                      <div className="funnel-row">
                        <div className="funnel-label" style={{ color: '#0d9488' }}>
                          Forecast
                          <span style={{ fontSize: 9, color: 'var(--text3)', fontStyle: 'italic', marginLeft: 4 }}>vs target</span>
                        </div>
                        <div className="funnel-bar-track" style={{ position: 'relative' }}>
                          <div className="funnel-bar-fill" style={{
                            width: `${totalTarget > 0 ? Math.min(100, (forecastTotalTeam / totalTarget) * 100) : 0}%`,
                            background: '#0d9488',
                          }} />
                          {totalTarget > 0 && (
                            <div style={{
                              position: 'absolute',
                              left: `${forecastTotalTeam > totalTarget ? (totalTarget / forecastTotalTeam) * 100 : 100}%`,
                              top: 0, width: 2, height: '100%',
                              background: '#065f46', borderRadius: 1,
                              transform: 'translateX(-1px)',
                            }} />
                          )}
                        </div>
                        <div style={{
                          width: 36, flexShrink: 0, textAlign: 'right',
                          fontFamily: 'var(--mono)', fontWeight: 700, fontSize: 12,
                          color: totalTarget > 0 && forecastTotalTeam >= totalTarget ? '#16a34a' : 'var(--text)',
                        }}>
                          {forecastTotalTeam}
                          {totalTarget > 0 && (
                            <span style={{ fontSize: 10, color: 'var(--text3)', fontWeight: 400 }}>
                              /{totalTarget}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="funnel-row">
                        <div className="funnel-label" style={{ color: '#78716c' }}>Removed</div>
                        <div className="funnel-bar-track">
                          <div className="funnel-bar-fill" style={{
                            width: `${inquiryTotal > 0 ? Math.min(100, (removedTotalTeam / inquiryTotal) * 100) : 0}%`,
                            background: '#78716c',
                          }} />
                        </div>
                        <div className="funnel-count">{removedTotalTeam}</div>
                      </div>
                      <div className="funnel-row">
                        <div className="funnel-label" style={{ color: '#b45309' }}>Variance</div>
                        <div className="funnel-bar-track" style={{ background: 'transparent', border: 'none' }} />
                        <div style={{
                          fontFamily: 'var(--mono)', fontWeight: 700, fontSize: 12,
                          color: varianceTotalTeam === null ? 'var(--text3)'
                            : varianceTotalTeam < 0 ? 'var(--red)'
                            : varianceTotalTeam > 5 ? 'var(--amber)'
                            : 'var(--green)',
                          width: 36, textAlign: 'right',
                        }}>
                          {varianceTotalTeam === null ? '-' : `${varianceTotalTeam}`}
                        </div>
                      </div>
                      <div className="funnel-row">
                        <div className="funnel-label" style={{ color: 'var(--text2)' }}>Conversion Rate</div>
                        <div className="funnel-bar-track" style={{ background: 'transparent', border: 'none' }} />
                        <div style={{
                          fontFamily: 'var(--mono)', fontWeight: 700, fontSize: 12,
                          color: conversionRateTeam === null ? 'var(--text3)'
                            : Number(conversionRateTeam) > 70 ? 'var(--green)'
                            : Number(conversionRateTeam) >= 30 ? 'var(--amber)'
                            : 'var(--red)',
                          width: 36, textAlign: 'right',
                        }}>
                          {conversionRateTeam === null ? '-' : `${conversionRateTeam}%`}
                        </div>
                      </div>
                    </>
                  );
                })()}
              </div>
              {inquiryTotal === 0 && (
                <div style={{ fontSize: 11, color: 'var(--text3)', textAlign: 'center', marginTop: 8 }}>
                  Enter inquiry numbers to see funnel proportions
                </div>
              )}
            </div>
          </div>

          {/* Enrolled by Pillar */}
            <div className="card">
              <div className="card-header"><span className="card-title">Enrolled by Pillar</span></div>
              <div className="card-body">
                <div className="pillar-bars">
                  {PILLAR_LIST.filter(pl => filteredCourses.some(c => c.pillar === pl)).map(pl => {
                    const enrolled = plStTotal(filteredAgg, pl, 'Enrolled', filteredCourses);
                    const pillarTarget = filteredCourses
                      .filter(c => c.pillar === pl)
                      .reduce((a, c) => a + getCourseTarget(c.id), 0);
                    const barWidth = pillarTarget > 0
                      ? (enrolled > pillarTarget ? 100 : (enrolled / pillarTarget) * 100)
                      : (totalEnrolled > 0 ? (enrolled / totalEnrolled) * 100 : 0);
                    const markerPosition = enrolled > pillarTarget && pillarTarget > 0
                      ? (pillarTarget / enrolled) * 100
                      : 100;
                    return (
                      <div key={pl} className="pillar-bar-row">
                        <div className="pillar-bar-label">{pl}</div>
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
          </div>

          {/* Right column */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
            {/* Member table */}
            <div className="card">
              <div className="card-header"><span className="card-title">{summaryTitle}</span></div>
              <div className="card-body" style={{ padding: '12px 0 14px', overflowX: 'auto' }}>
                {teamSelectedEmail ? (() => {
                  // Course breakdown for selected member
                  const memberEntry = teamEntries[teamSelectedEmail];
                  const memberPayload = memberEntry?.payload || {};
                  const memberCourses = filteredCourses.filter(c => {
                    if (teamSelectedCourseId) return true;
                    const d = getCourseStageMap(memberPayload, c.name, teamSelectedLocation);
                    const hasData = Object.values(d).some(v => v > 0);
                    // A course this member has a real target for but hasn't entered any
                    // stage data for yet must still show a row (with 0s for every stage and
                    // their real target) — entering data and having a target are two
                    // separate, independent actions, not a prerequisite for each other.
                    const hasTarget = getCourseTargetForEmail(targets, c.id, teamSelectedLocation, teamSelectedEmail) > 0;
                    return hasData || hasTarget;
                  });
                  return memberCourses.length === 0 ? (
                    <div style={{ padding: '24px 16px', color: 'var(--text3)', fontSize: 13, textAlign: 'center' }}>
                      No entries for this member yet
                    </div>
                  ) : (
                    <table className="summary-table summary-table-scroll">
                      <thead>
                        <tr>
                          <th style={{ textAlign: 'left', paddingLeft: 16, position: 'sticky', left: 0, background: 'var(--surface2)', zIndex: 2, boxShadow: '2px 0 4px rgba(0,0,0,0.08)' }}>Program</th>
                          {breakdownStages.map(s => (
                            <th key={s.name} className="center">{s.name}</th>
                          ))}
                          <th className="center">Forecast</th>
                          <th className="center">Variance</th>
                          <th className="center">Target</th>
                          <th className="center">Achievement</th>
                        </tr>
                      </thead>
                      <tbody>
                        {memberCourses.map(c => {
                          const d = getCourseStageMap(memberPayload, c.name, teamSelectedLocation);
                          const courseTarget = getCourseTarget(c.id);
                          const enrolled = d['Enrolled'] || 0;
                          const pct = courseTarget > 0 ? Math.round((enrolled / courseTarget) * 100) : null;
                          const courseForecast = calcForecast(d);
                          const inq = d['Inquiry'] || 0;
                          const courseVariance = inq === 0 ? null : inq - (
                            (d['Lead (Contacted)'] || 0) +
                            (d['Lead Connected'] || 0) +
                            (d['Prospect'] || 0) +
                            (d['Hot Prospect'] || 0) +
                            (d['Application Sent'] || 0) +
                            (d['Application Received'] || 0) +
                            (d['Approved'] || 0) +
                            (d['Enrolled'] || 0) +
                            (d['Removed'] || 0)
                          );
                          return (
                            <tr key={c.id}>
                              <td style={{ paddingLeft: 16, fontWeight: 500, position: 'sticky', left: 0, background: 'var(--surface)', zIndex: 1, boxShadow: '2px 0 4px rgba(0,0,0,0.06)' }}>{c.name}</td>
                              {breakdownStages.map(s => (
                                <td key={s.name} className="center" style={s.name === 'Enrolled' ? { color: 'var(--green)', fontWeight: 700 } : undefined}>{d[s.name] || '-'}</td>
                              ))}
                              <td className="center">{courseForecast || '-'}</td>
                              <td className="center" style={{ fontWeight: 700, color: courseVariance === null ? 'var(--text3)' : courseVariance < 0 ? 'var(--red)' : courseVariance > 5 ? 'var(--amber)' : 'var(--green)' }}>
                                {courseVariance === null ? '-' : courseVariance}
                              </td>
                              <td className="center">{courseTarget || '-'}</td>
                              <td className="center" style={{ fontWeight: 700, color: pct !== null ? achColor(pct) : undefined }}>
                                {pct !== null ? `${pct}%` : '-'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  );
                })() : teamSelectedCourseId ? (() => {
                  // Per-member breakdown for selected course
                  const selectedCourse = (courses || []).find(c => c.id === teamSelectedCourseId);
                  const courseTarget = getCourseTarget(teamSelectedCourseId);
                  // Built from activeUserEmails, not Object.entries(teamEntries) — same reason
                  // as the members array above: a rep with only a target (no entered data at
                  // all this intake) has no teamEntries key and would otherwise be silently
                  // dropped before the has-data-or-target filter below ever runs.
                  const courseMembers = [...activeUserEmails].map(email => {
                    const entry = teamEntries[email];
                    const userRecord = users.find(u => u.email === email);
                    const memberName = userRecord?.name || entry?.name || email;
                    const courseData = getCourseStageMap(entry?.payload, selectedCourse?.name, teamSelectedLocation);
                    return { email, name: memberName, courseData };
                  })
                    .filter(m => {
                      const hasData = Object.values(m.courseData).some(v => v > 0);
                      const hasTarget = getCourseTargetForEmail(targets, teamSelectedCourseId, teamSelectedLocation, m.email) > 0;
                      return hasData || hasTarget;
                    });

                  return (
                    <>
                      <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', paddingLeft: 20, marginBottom: 12 }}>
                        {selectedCourse?.name}
                        <span style={{ fontSize: 11, color: 'var(--text3)', fontWeight: 400, marginLeft: 8 }}>
                          - per member program breakdown
                        </span>
                      </div>
                      {courseMembers.length === 0 ? (
                        <div style={{ padding: '24px 16px', color: 'var(--text3)', fontSize: 13, textAlign: 'center' }}>
                          No entries for this program yet
                        </div>
                      ) : (
                        <table className="summary-table summary-table-scroll">
                          <thead>
                            <tr>
                              <th style={{ textAlign: 'left', paddingLeft: 16, position: 'sticky', left: 0, background: 'var(--surface2)', zIndex: 2, boxShadow: '2px 0 4px rgba(0,0,0,0.08)' }}>Member</th>
                              {breakdownStages.map(s => (
                                <th key={s.name} className="center">{s.name}</th>
                              ))}
                              <th className="center">Target</th>
                            </tr>
                          </thead>
                          <tbody>
                            {courseMembers.map(m => (
                              <tr key={m.email}>
                                <td style={{ paddingLeft: 16, position: 'sticky', left: 0, background: 'var(--surface)', zIndex: 1, boxShadow: '2px 0 4px rgba(0,0,0,0.06)' }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <div style={{
                                      width: 28, height: 28, borderRadius: '50%',
                                      background: avatarColor(m.name), color: '#fff',
                                      fontSize: 10, fontWeight: 700,
                                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                                      flexShrink: 0, userSelect: 'none',
                                    }}>{getInitials(m.name)}</div>
                                    <span style={{ fontWeight: 500 }}>{m.name}</span>
                                  </div>
                                </td>
                                {breakdownStages.map(s => (
                                  <td key={s.name} className="center" style={s.name === 'Enrolled' ? { color: 'var(--green)', fontWeight: 700 } : undefined}>{m.courseData[s.name] || '-'}</td>
                                ))}
                                <td className="center">{courseTarget || '-'}</td>
                              </tr>
                            ))}
                            <tr className="total-row">
                              <td style={{ paddingLeft: 16, position: 'sticky', left: 0, background: 'var(--surface2)', zIndex: 1, boxShadow: '2px 0 4px rgba(0,0,0,0.06)' }}>Total</td>
                              {breakdownStages.map(s => {
                                const sum = courseMembers.reduce((a, m) => a + (m.courseData[s.name] || 0), 0);
                                return <td key={s.name} className="center" style={s.name === 'Enrolled' ? { color: 'var(--green)', fontWeight: 700 } : undefined}>{sum || '-'}</td>;
                              })}
                              <td className="center">{courseTarget || '-'}</td>
                            </tr>
                          </tbody>
                        </table>
                      )}
                    </>
                  );
                })() : (
                  // Default: all members
                  <table className="summary-table summary-table-scroll">
                    <thead>
                      <tr>
                        <th style={{ textAlign: 'left', paddingLeft: 16, position: 'sticky', left: 0, background: 'var(--surface2)', zIndex: 2, boxShadow: '2px 0 4px rgba(0,0,0,0.08)' }}>Name</th>
                        <th className="center">Inquiry</th>
                        <th className="center">Lead Connected</th>
                        <th className="center">Enrolled</th>
                        <th className="center">Target</th>
                        <th className="center">Conversion Rate</th>
                        <th className="center">Achievement</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleMembers.map(m => {
                        const pct = m.memberTarget > 0 ? Math.round((m.enr / m.memberTarget) * 100) : null;
                        const conversionRate = m.leadConnected > 0 ? ((m.enr / m.leadConnected) * 100).toFixed(1) : null;
                        return (
                          <tr key={m.email}>
                            <td style={{ paddingLeft: 16, position: 'sticky', left: 0, background: 'var(--surface)', zIndex: 1, boxShadow: '2px 0 4px rgba(0,0,0,0.06)' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <div style={{
                                  width: 28, height: 28, borderRadius: '50%',
                                  background: avatarColor(m.name), color: '#fff',
                                  fontSize: 10, fontWeight: 700,
                                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                                  flexShrink: 0, userSelect: 'none',
                                }}>{getInitials(m.name)}</div>
                                <span style={{ fontWeight: 500 }}>{m.name}</span>
                              </div>
                            </td>
                            <td className="center">{m.inq || '-'}</td>
                            <td className="center">{m.leadConnected || '-'}</td>
                            <td className="center">
                              <span style={{ fontWeight: 700, color: 'var(--green)' }}>
                                {m.enr || '-'}
                              </span>
                            </td>
                            <td className="center">{m.memberTarget || '-'}</td>
                            <td className="center" style={{ fontWeight: 700, color: conversionRate === null ? 'var(--text3)' : Number(conversionRate) > 70 ? 'var(--green)' : Number(conversionRate) >= 30 ? 'var(--amber)' : 'var(--red)' }}>
                              {conversionRate === null ? '-' : `${conversionRate}%`}
                            </td>
                            <td className="center" style={{ fontWeight: 700, color: pct !== null ? achColor(pct) : undefined }}>
                              {pct !== null ? `${pct}%` : '-'}
                            </td>
                          </tr>
                        );
                      })}
                      <tr className="total-row">
                        <td style={{ paddingLeft: 16, position: 'sticky', left: 0, background: 'var(--surface2)', zIndex: 1, boxShadow: '2px 0 4px rgba(0,0,0,0.06)' }}>Total</td>
                        {(() => {
                          const totalInq = visibleMembers.reduce((a, m) => a + m.inq, 0);
                          const totalEnr = visibleMembers.reduce((a, m) => a + m.enr, 0);
                          const totalLeadConnected = visibleMembers.reduce((a, m) => a + m.leadConnected, 0);
                          const totalTarget2 = visibleMembers.reduce((a, m) => a + m.memberTarget, 0);
                          const totalConversionRate = totalLeadConnected > 0 ? ((totalEnr / totalLeadConnected) * 100).toFixed(1) : null;
                          const totalAch = totalTarget2 > 0 ? Math.round((totalEnr / totalTarget2) * 100) : null;
                          return (
                            <>
                              <td className="center">{totalInq || '-'}</td>
                              <td className="center">{totalLeadConnected || '-'}</td>
                              <td className="center">{totalEnr || '-'}</td>
                              <td className="center">{totalTarget2 || '-'}</td>
                              <td className="center" style={{ fontWeight: 700, color: totalConversionRate === null ? 'var(--text3)' : Number(totalConversionRate) > 70 ? 'var(--green)' : Number(totalConversionRate) >= 30 ? 'var(--amber)' : 'var(--red)' }}>
                                {totalConversionRate === null ? '-' : `${totalConversionRate}%`}
                              </td>
                              <td className="center" style={{ fontWeight: 700, color: totalAch !== null ? achColor(totalAch) : undefined }}>
                                {totalAch !== null ? `${totalAch}%` : '-'}
                              </td>
                            </>
                          );
                        })()}
                      </tr>
                    </tbody>
                  </table>
                )}
              </div>
            </div>

            {/* Enrolled by Program */}
            <div className="card">
              <div style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                padding: '14px 20px', cursor: 'pointer',
              }} onClick={() => setProgramExpanded(p => !p)}>
                <span className="card-title">Enrolled by Program</span>
                <button style={{
                  background: 'none', border: 'none', cursor: 'pointer',
                  color: 'var(--text2)', display: 'flex', alignItems: 'center',
                }}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none"
                    stroke="currentColor" strokeWidth="2" strokeLinecap="round"
                    strokeLinejoin="round">
                    {programExpanded
                      ? <polyline points="18 15 12 9 6 15"/>
                      : <polyline points="6 9 12 15 18 9"/>
                    }
                  </svg>
                </button>
              </div>

              {programExpanded && (
                <div className="card-body">
                  <div className="pillar-bars">
                    {[...filteredCourses]
                      .sort((a, b) => {
                        const pillarDiff = PILLAR_LIST.indexOf(a.pillar) - PILLAR_LIST.indexOf(b.pillar);
                        if (pillarDiff !== 0) return pillarDiff;
                        return a.order - b.order;
                      })
                      .map(c => {
                        const enrolled = teamSelectedEmail
                          ? (getCourseStageMap(teamEntries[teamSelectedEmail]?.payload, c.name, teamSelectedLocation)['Enrolled'] || 0)
                          : Object.entries(teamEntries)
                              .filter(([email]) => activeUserEmails.has(email))
                              .reduce((sum, [, entry]) =>
                                sum + (getCourseStageMap(entry?.payload, c.name, teamSelectedLocation)['Enrolled'] || 0), 0);
                        const courseTarget = getCourseTarget(c.id);
                        const barWidth = courseTarget > 0
                          ? Math.min(100, (enrolled / courseTarget) * 100)
                          : 0;
                        const pillarColor = PILLAR_COLORS[c.pillar];
                        return (
                          <div key={c.id} className="pillar-bar-row">
                            <div style={{
                              fontSize: 11, fontWeight: 500,
                              color: 'var(--text2)', width: 130,
                              flexShrink: 0,
                              whiteSpace: 'nowrap', overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }} title={c.name}>
                              {c.name}
                            </div>
                            <div className="pillar-bar-track" style={{ position: 'relative' }}>
                              <div className="pillar-bar-fill" style={{ width: `${barWidth}%`, background: pillarColor }} />
                              {courseTarget > 0 && (
                                <div style={{
                                  position: 'absolute',
                                  left: `${enrolled > courseTarget ? (courseTarget / enrolled) * 100 : 100}%`,
                                  top: 0, width: 2, height: '100%',
                                  background: darkenColor(pillarColor),
                                  borderRadius: 1,
                                  transform: 'translateX(-1px)',
                                }} />
                              )}
                            </div>
                            <div style={{
                              fontFamily: 'var(--mono)', fontWeight: 700,
                              fontSize: 12, whiteSpace: 'nowrap',
                              color: courseTarget > 0 && enrolled >= courseTarget ? '#16a34a' : 'var(--text)',
                              minWidth: 48, textAlign: 'right',
                            }}>
                              {enrolled}
                              {courseTarget > 0 && (
                                <span style={{ fontSize: 10, color: 'var(--text3)', fontWeight: 400 }}>
                                  /{courseTarget}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })
                    }
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

      </div>
      {locationModalOpen && (
        <div className="modal-overlay" onClick={e => e.target === e.currentTarget && setLocationModalOpen(false)}>
          <div className="modal" style={{ maxWidth: 340 }}>
            <div className="modal-header">
              <span className="modal-title">Select Location</span>
              <button className="btn btn-icon btn-secondary" onClick={() => setLocationModalOpen(false)}>✕</button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <button
                onClick={() => handleLocationChange(null)}
                style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  width: '100%', textAlign: 'left', padding: '10px 12px', borderRadius: 8,
                  border: 'none', cursor: 'pointer', fontSize: 13, fontFamily: 'var(--font)',
                  background: !teamSelectedLocation ? 'var(--accent-lt)' : 'transparent',
                  color: !teamSelectedLocation ? 'var(--accent)' : 'var(--text)',
                  fontWeight: !teamSelectedLocation ? 700 : 400,
                }}
              >
                All Locations
                {!teamSelectedLocation && (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="20 6 9 17 4 12"/>
                  </svg>
                )}
              </button>
              {activeBranches.map(b => (
                <button
                  key={b.id}
                  onClick={() => handleLocationChange(b.id)}
                  style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    width: '100%', textAlign: 'left', padding: '10px 12px', borderRadius: 8,
                    border: 'none', cursor: 'pointer', fontSize: 13, fontFamily: 'var(--font)',
                    background: teamSelectedLocation === b.id ? 'var(--accent-lt)' : 'transparent',
                    color: teamSelectedLocation === b.id ? 'var(--accent)' : 'var(--text)',
                    fontWeight: teamSelectedLocation === b.id ? 700 : 400,
                  }}
                >
                  {b.name}
                  {teamSelectedLocation === b.id && (
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12"/>
                    </svg>
                  )}
                </button>
              ))}
              {activeBranches.length === 0 && (
                <div style={{ fontSize: 12, color: 'var(--text3)', padding: '8px 12px' }}>
                  No locations yet - add one in Manage Locations.
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function exportTeamCSV(teamEntries, filteredCourses, visibleStages,
  targets, users, month, year,
  teamSelectedEmail, teamSelectedCourseId, courses, teamSelectedLocation) {
  const stageNames = visibleStages.map(s => s.name);

  if (teamSelectedEmail) {
    const entry = teamEntries[teamSelectedEmail];
    const payload = entry?.payload || {};
    const userRecord = users.find(u => u.email === teamSelectedEmail);
    const memberName = userRecord?.name || teamSelectedEmail;
    const headers = ['Program', 'Pillar', ...stageNames, 'Target'];
    const rows = filteredCourses.map(c => {
      const target = getCourseTargetForEmail(targets, c.id, teamSelectedLocation, teamSelectedEmail);
      const stageMap = getCourseStageMap(payload, c.name, teamSelectedLocation);
      return [c.name, c.pillar,
        ...stageNames.map(s => stageMap[s] || 0),
        target];
    });
    const csv = [headers, ...rows].map(r => r.join(',')).join('\n');
    const coursePart = teamSelectedCourseId
      ? '_' + ((courses || []).find(c => c.id === teamSelectedCourseId)
          ?.name || '').replace(/\s+/g, '-')
      : '';
    downloadCSV(csv, `DXB_Team_${memberName.replace(/\s+/g, '-')}${coursePart}_${year}-${month}.csv`);
  } else {
    const headers = ['Member', 'Program', 'Pillar', ...stageNames, 'Target'];
    const rows = [];
    const activeEmails = new Set(
      users
        .filter(u => !teamSelectedLocation || u.branchIds?.includes(teamSelectedLocation))
        .map(u => u.email)
    );
    Object.entries(teamEntries)
      .filter(([email]) => activeEmails.has(email))
      .forEach(([email, entry]) => {
      const payload = entry?.payload || {};
      const userRecord = users.find(u => u.email === email);
      const memberName = userRecord?.name || email;
      filteredCourses.forEach(c => {
        const target = getCourseTargetForEmail(targets, c.id, teamSelectedLocation, email);
        const stageMap = getCourseStageMap(payload, c.name, teamSelectedLocation);
        rows.push([memberName, c.name, c.pillar,
          ...stageNames.map(s => stageMap[s] || 0),
          target]);
      });
    });
    const csv = [headers, ...rows].map(r => r.join(',')).join('\n');
    const coursePart = teamSelectedCourseId
      ? '_' + ((courses || []).find(c => c.id === teamSelectedCourseId)
          ?.name || '').replace(/\s+/g, '-')
      : '';
    downloadCSV(csv, `DXB_Team${coursePart}_${year}-${month}.csv`);
  }
}
