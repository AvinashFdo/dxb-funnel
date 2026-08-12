import React, { useState, useEffect, useRef, useMemo } from 'react';
import { PILLAR_LIST, PILLAR_COLORS, stageColorByName, isIntakeAtOrAfter } from '../constants';
import { getData, saveData, addStage, updateStage, deleteStage, addCourse, updateCourse, deleteCourse, updateCourseKeyInEntries, setTarget, getTeamData, getUsers, getCourseBranches, getCoursesWithData } from '../api';
import { useIsMobile } from '../hooks/useIsMobile';

const CALCULATED_STAGES = ['Forecast', 'Variance'];
const isCalculatedStage = (stageName) => CALCULATED_STAGES.includes(stageName);

// Deterministic per-person accent color for the Target breakdown hover box below — same
// palette/hash as TeamPage.jsx's avatarColor, duplicated rather than shared (this codebase's
// established convention for small per-file helpers, e.g. calcForecast/calcVariance above).
const AVATAR_PALETTE = ['#0C4A6E', '#2E6FA3', '#C2622D', '#3A7D5B', '#7C3AED', '#BE185D'];
function avatarColor(name) {
  let h = 0;
  for (const c of (name || '')) h = (h * 31 + c.charCodeAt(0)) & 0xffff;
  return AVATAR_PALETTE[h % AVATAR_PALETTE.length];
}

// Opaque blend of a pillar's accent color over white, at the SAME ~12.5% ratio the pillar
// row's translucent band already uses (PILLAR_COLORS[pillar] + '20' — hex alpha 0x20/0xff ≈
// 0.125). Used for the pillar divider row's STICKY label cell only: that cell must be opaque
// (a sticky cell with a translucent background lets whatever's now scrolled underneath it
// show through), but a plain neutral opaque color (e.g. var(--surface2)) reads as a visibly
// different, mismatched tone butting up against the translucent band beside it. Computing the
// actual blended color instead lets the sticky cell continue the same band seamlessly.
function opaquePillarTint(hex) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const ratio = 0.125;
  const mix = (c) => Math.round(c * ratio + 255 * (1 - ratio));
  return `rgb(${mix(r)}, ${mix(g)}, ${mix(b)})`;
}

function calcForecast(courseData) {
  const enrolled    = courseData?.['Enrolled'] || 0;
  const appReceived = courseData?.['Application Received'] || 0;
  const appSent     = courseData?.['Application Sent'] || 0;
  const hotProspect = courseData?.['Hot Prospect'] || 0;
  const approved    = courseData?.['Approved'] || 0;
  return Math.round(enrolled + (0.95 * appReceived) + (0.75 * appSent) + (0.50 * hotProspect) + approved);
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

export default function EntryPage({ appUser, intake, stages, refreshStages, courses, refreshCourses, targets, refreshTargets, viewMode, onViewModeChange, realRole, branches, teamSelectedLocation, onTeamLocationFilter, personalSelectedLocation, onPersonalLocationFilter }) {
  const { month, year } = intake;
  const isMobile = useIsMobile();
  // Shared mobile-only fixed width for every stage column (th AND every row's td in that
  // column — header, plain-text Team Entry cells, calculated Forecast/Variance cells, the
  // Target stepper, the generic Inquiry/personal-entry stepper, and the Total/Grand Total
  // rows) so the column renders at the SAME width regardless of which cell type is inside
  // it. Without this, HTML table auto-layout sizes each column to whatever its single
  // widest cell needs — previously that was always the stepper's own natural content width
  // (buttons + input side by side), making every stage column on My Entry far wider than
  // the same column on Team Entry (whose plain-text cells need almost no width at all).
  // Pinning every cell in the column to this one value forces the stepper to compress into
  // it instead (see STAGE_COL_MOBILE_HEADER_STYLE's font/padding tightening, and the
  // vertical stepper layout below) rather than the column expanding to fit the stepper.
  const STAGE_COL_MOBILE_WIDTH = 64;
  const stageColMobileStyle = isMobile
    ? { width: STAGE_COL_MOBILE_WIDTH, minWidth: STAGE_COL_MOBILE_WIDTH, maxWidth: STAGE_COL_MOBILE_WIDTH }
    : {};
  // Header text needs its own tighter font/letter-spacing/padding on top of the fixed
  // width — at the table's normal 10px/uppercase/0.8px-letter-spacing header styling, a
  // single unbreakable word chunk like "APPLICATION" (from formatStageName's word-boundary
  // split of "Application Received") is wider than 64px on its own, so word-break:break-word
  // would fall back to splitting it letter-by-letter once it no longer fits — the exact
  // "wrapping awkwardly letter-by-letter" symptom reported. Shrinking font-size and
  // letter-spacing here keeps that same word-boundary split (formatStageName is unchanged)
  // fitting on one line within the fixed column width instead.
  const stageColMobileHeaderStyle = isMobile
    ? { ...stageColMobileStyle, fontSize: 8, letterSpacing: 0.2, padding: '6px 2px 5px', lineHeight: 1.2 }
    : {};
  const [data, setData]         = useState({});
  const [saveStatus, setSave]   = useState('idle'); // idle | saving | saved | error
  const saveTimer               = useRef(null);
  const targetSaveTimer         = useRef(null);
  const inquirySaveTimer        = useRef(null);
  const [loading, setLoading]   = useState(true);
  const [editMode, setEditMode]               = useState(false);
  const [stageModal, setStageModal]           = useState(null);
  const [stageDeleteConfirm, setStageDeleteConfirm] = useState(false);
  const [confirmModal, setConfirmModal]         = useState(null);
  const [promptModal, setPromptModal]           = useState(null);
  const [promptInput, setPromptInput]           = useState('');
  const [editingCourse, setEditingCourse]       = useState(null);
  const [courseNameInput, setCourseNameInput]   = useState('');
  const [addingCoursePillar, setAddingCoursePillar] = useState(null);
  const [newCourseName, setNewCourseName]           = useState('');
  // Global (All Locations) course disable — intake-picker modal, same pattern as
  // AdminPage.jsx's Course Availability disable modal, duplicated rather than shared (this
  // codebase has no shared modal component library; the location-switcher modal below is
  // duplicated the same way). { courseId, courseName, month, year } | null.
  const [disableModal, setDisableModal] = useState(null);
  const [localTargets, setLocalTargets]             = useState({});
  const [teamUsers, setTeamUsers]                   = useState([]);
  // Raw per-user payload for the currently-viewed intake — the same response the aggregation
  // effect below already fetches via getTeamData(year, month), just also kept as-is (not
  // summed) so Team View's Inquiry edit can look up ONE SPECIFIC person's own individual
  // number (see getInquiryEditCandidates/writeInquiryForPerson) without a second fetch.
  const [teamRawData, setTeamRawData]               = useState({});
  // Mirrors teamRawData, always current — read from HERE (not the teamRawData state variable
  // directly) whenever a value is needed at the moment an Inquiry edit actually resolves and
  // writes. The modal path's resolve callback is a closure created back at the ORIGINAL click's
  // render and can be invoked much later (once the admin picks a candidate); reading teamRawData
  // directly there would read whatever it was AT CLICK TIME, not the freshest value at the
  // moment of the actual write — this ref eliminates that staleness by construction.
  const teamRawDataRef = useRef({});
  useEffect(() => { teamRawDataRef.current = teamRawData; }, [teamRawData]);
  // { key: "${courseName}#${branchId}", email } | null — the ONE cell (if any) currently in
  // "person view": while set, that cell displays and edits the named person's OWN real
  // Inquiry number instead of the combined aggregate, and every other cell keeps showing the
  // aggregate as normal. Set on resolution (auto for 1 candidate, or via the modal for 2+);
  // cleared when focus leaves that cell's stepper/input group (see the onBlur handler in the
  // render below) or the viewed location/intake changes (see the effect below) — so rapid
  // successive +/- clicks or typed edits on the SAME cell reuse it without reopening the
  // modal, but navigating away reverts the cell to the aggregate view.
  const [activeInquiryEdit, setActiveInquiryEdit] = useState(null);
  // { courseName, branchId, candidates: [{email,name}], resolve(email) } | null — resolve is
  // called with the picked candidate's email; closing the modal without picking calls nothing,
  // so no edit happens on cancel.
  const [inquiryPersonModal, setInquiryPersonModal] = useState(null);
  // Parallel to activeInquiryEdit/inquiryPersonModal above, for Target's own person-aware
  // editing (targets are now per course+branchId+email+intake, see setTarget). Built as its
  // own state pair rather than generalizing the Inquiry one, matching this codebase's existing
  // precedent of duplicating small per-concern modals rather than forcing a shared abstraction
  // (see the location-switcher/disable-intake-picker modals elsewhere in this file).
  // { key: "${courseId}#${branchId}", email } | null.
  const [activeTargetEdit, setActiveTargetEdit] = useState(null);
  // { courseName, branchId, candidates: [{email,name}], resolve(email) } | null.
  const [targetPersonModal, setTargetPersonModal] = useState(null);
  // Hover-only per-person breakdown box for the aggregate Target cell (Team View, a specific
  // location) — { courseId, courseName, branchId, top, left } | null. position:fixed,
  // computed from the hovered cell's real on-screen rect at the moment the mouse enters it
  // (same escape-hatch reasoning as ProgressionReportPage.jsx's program-picker popover:
  // .main-content has overflow-y:auto with no bounded height of its own and silently clips a
  // position:absolute descendant that grows past its shrink-to-fit content box; this table
  // additionally has its own overflowX:auto wrapper, which would otherwise drag an absolutely
  // positioned box along with horizontal scroll too).
  // Generalized from a Target-only "targetHoverBox" — now drives the read-only breakdown
  // box for EVERY column (raw stages, Forecast, Variance, AND Target), keyed by columnKey
  // so the render below knows which value to fetch/display. courseId is only meaningful
  // for columnKey==='Target' (targets are courseId-keyed); every other columnKey resolves
  // via courseName+branchId against teamRawData instead (see getColumnContributors).
  const [columnHoverBox, setColumnHoverBox] = useState(null);
  const [locationCourseIds, setLocationCourseIds]   = useState(null);
  const locationCourseIdsRequestId = useRef(0);
  // Which location the CURRENT locationCourseIds Set was actually fetched for — unlike
  // AdminPage.jsx's courseBranches (an array of raw {courseId, branchId, active} rows, where
  // each lookup can cross-check cb.branchId directly), locationCourseIds collapses to a bare
  // Set<courseId> with no per-item branchId left to check. This ref carries that provenance
  // instead, so the one consumer (coursesByPillar's filter) can still verify the Set it's
  // about to trust actually belongs to the currently selected location, not a stale one.
  const locationCourseIdsForRef = useRef(null);
  // Map<courseId, disabledFrom | null> for the CURRENTLY selected location's course-branch
  // rows — populated from the exact same fetch/response as locationCourseIds above (no extra
  // API call), since GET /course-branches already returns disabledFrom once set. Built from
  // EVERY row returned, not just active ones — disabledFrom is the real source of truth for
  // intake-scoped visibility independent of the active convenience flag (see coursesByPillar's
  // filter below). Shares locationCourseIds' provenance guarantee: both are set together in
  // the same fetch callback, so locationCourseIdsValid covers this map too.
  const [locationCourseDisabledFrom, setLocationCourseDisabledFrom] = useState(new Map());
  // Every course-branch row system-wide (raw, unfiltered by branchId or active/disabledFrom),
  // independent of whichever single location the switcher currently shows. Fetched once, not
  // recomputed per intake — allCourseBranchActive (below) derives the actual "does this pair
  // currently contribute" answer from these raw rows + whatever intake is currently being
  // viewed, so switching intake doesn't need a refetch, only a recompute. Used ONLY by the "All
  // Locations" aggregation below (entry data + getCourseTarget) to decide whether a specific
  // location's contribution to a course's combined total should count — NOT for row visibility
  // (locationCourseIds, above, already handles that correctly and is untouched). Team View
  // only; personal view has no "All Locations" aggregate to compute.
  const [allCourseBranchRows, setAllCourseBranchRows] = useState([]);
  // "courseName#branchId" pairs (course NAME, since payload is keyed by name — not ids) with
  // at least one real, non-zero stage value EVER entered, for ANY user, ANY intake, all-time —
  // not scoped to the currently-viewed intake at all. Once a course has genuinely been used AT
  // A SPECIFIC LOCATION, its row should never be hidden again there by a later disable action,
  // regardless of which intake is being viewed. Location-scoped (not just course-name-scoped)
  // to fix a real bug: a course used only in Dubai must not count as "ever had data" while
  // South Africa is being viewed (see everHadData in coursesByPillar below). Kept permanently
  // simple: fetched once from the dedicated all-time endpoint (see api.js's getCoursesWithData),
  // not recomputed per intake fetch. Team View only.
  const [coursesWithDataPairs, setCoursesWithDataPairs] = useState(new Set());
  const [locationModalOpen, setLocationModalOpen]   = useState(false);
  // Personal view's own location switcher — only relevant/shown for a person with 2+
  // locations (someone with 0 or 1 gets no switcher, see personalLocations below). Shared
  // with DashboardPage.jsx's My Dashboard (App.jsx state, personalSelectedLocation/
  // onPersonalLocationFilter props) — same pattern as teamSelectedLocation above, so
  // switching it here is reflected there too, and vice versa. App.jsx initializes it once to
  // the viewer's first assigned location the first time appUser loads.
  const [personalLocationModalOpen, setPersonalLocationModalOpen] = useState(false);
  const dataRequestId = useRef(0);

  const isAdminOrManager = appUser?.role === 'admin' || appUser?.role === 'manager';

  const activeBranches = (branches || [])
    .filter(b => b.active !== false)
    .sort((a, b) => a.order - b.order);
  const selectedLocationName = teamSelectedLocation
    ? activeBranches.find(b => b.id === teamSelectedLocation)?.name
    : null;
  // Only the viewer's OWN locations (not every branch in the system) — this is "my own work".
  const personalLocations = activeBranches.filter(b => (appUser?.branchIds || []).includes(b.id));
  const personalLocationName = activeBranches.find(b => b.id === personalSelectedLocation)?.name || '';

  const pageSubtitle = isAdminOrManager
    ? `Aggregated${selectedLocationName ? ` · ${selectedLocationName}` : ''} · ${month} ${year} intake`
    : `${appUser?.name} · ${month} ${year} intake`;

  // Personal view scopes to whichever single location the switcher is on (or the viewer's
  // only location, or none if they have none assigned) — never a union across locations.
  // With exactly 1 location, personalSelectedLocation IS that location, so this naturally
  // collapses to "show that location's courses" with no special-casing needed.
  const userCourseIds = isAdminOrManager
    ? null
    : (appUser?.coursesByBranch?.[personalSelectedLocation] || []);

  // Defensive cross-check for the race-guard above: even with the requestId guard, this
  // confirms the Set actually in state was fetched for the location we're CURRENTLY scoped to
  // before trusting it — if a location switch is mid-flight and locationCourseIdsForRef hasn't
  // caught up yet, treat it the same as "not loaded yet" (no restriction) rather than risk
  // applying a stale, wrong-location Set.
  const currentLocationTarget = isAdminOrManager ? teamSelectedLocation : personalSelectedLocation;
  const locationCourseIdsValid = locationCourseIds !== null && locationCourseIdsForRef.current === currentLocationTarget;

  // Earlier (more restrictive) of two disabledFrom values — a course/location is bound by
  // whichever disable point comes FIRST, since that's the earliest intake the row must
  // already be greyed out from. null means "not disabled at all" and loses to any real value.
  const earlierDisabledFrom = (a, b) => {
    if (!a) return b;
    if (!b) return a;
    return isIntakeAtOrAfter(a, b) ? b : a;
  };

  // Resolves the disabledFrom value relevant to whichever context is currently being
  // viewed. "All Locations" uses only the course's own GLOBAL disabledFrom (funnel-courses)
  // — there's no location to combine it with. A specific location combines TWO
  // independent disable points: that location's own course-branch disabledFrom (only
  // trusted once locationCourseIdsValid — it's populated in the same fetch as
  // locationCourseIds above, so it shares that provenance guarantee; during a
  // location-switch transition, treat as not-yet-disabled rather than risk a stale
  // location's disabledFrom) AND the course's GLOBAL disabledFrom, which applies
  // everywhere regardless of any one location's own setting (a global disable from Team
  // Entry's "All Locations" toggle must grey out every location, even one that was never
  // individually disabled — the global value is safe to apply even mid-transition, since
  // it comes from the `courses` prop directly, not a per-location fetch). Whichever of the
  // two comes EARLIER wins, since that's the more restrictive/binding constraint — e.g. a
  // course disabled globally from October AND at this location from an earlier June must
  // grey out from June, not October. Shared by coursesByPillar's filter below (legacy
  // active-only fallback) and the render further down (greyed-out row / read-only stage
  // cells), so both always agree on the same effective disabledFrom for a course.
  const getCourseDisabledFrom = (course) => {
    const globalValue = course.disabledFrom ?? null;
    if (!currentLocationTarget) return globalValue;
    const locationValue = locationCourseIdsValid ? (locationCourseDisabledFrom.get(course.id) ?? null) : null;
    return earlierDisabledFrom(locationValue, globalValue);
  };

  const coursesByPillar = PILLAR_LIST.reduce((acc, pillar) => {
    acc[pillar] = (courses || [])
      .filter(c => {
        if (c.pillar !== pillar) return false;

        // disabledFrom no longer HIDES a row at all, at any intake — a disabled course's row
        // always shows, greyed out and read-only from its disable point onward (see
        // isDisabledForViewedIntake in the render below). It's still computed here, though,
        // for the legacy active-only fallback immediately below, which needs to know whether
        // a real disabledFrom exists at all.
        const disabledFrom = getCourseDisabledFrom(c);

        // Team View only: once a course has EVER had real, non-zero entered data, its row is
        // never hidden again by a disable action (global or per-location), regardless of which
        // intake is currently being viewed — but scoped to the location actually being looked
        // at: a specific location only benefits from this if it has real data AT THAT
        // location (coursesWithDataPairs.has(`${c.name}#${currentLocationTarget}`)); "All
        // Locations" still counts data at ANY location, checked against every known branch
        // rather than refetched or derived by string-splitting the pair key.
        const everHadData = isAdminOrManager && (
          currentLocationTarget
            ? coursesWithDataPairs.has(`${c.name}#${currentLocationTarget}`)
            : (branches || []).some(b => coursesWithDataPairs.has(`${c.name}#${b.id}`))
        );
        // Legacy fallback ONLY: applies purely to the plain `active` flag, and only when there
        // is NO disabledFrom to compare against at all (a course/location deactivated before
        // this feature existed, or by some other means, with no chronology recorded) — such a
        // row has no disable-point to grey out FROM, so it stays hidden outright, same as
        // before this feature existed. A course WITH a real disabledFrom is never hidden here
        // (or anywhere in this filter) — see isDisabledForViewedIntake in the render below,
        // which greys it out and locks its cells instead of removing the row.
        if (!disabledFrom && c.active === false && !editMode && !everHadData) return false;
        if (userCourseIds !== null && !userCourseIds.includes(c.id)) return false;
        // Same class of bug as the legacy fallback above, just for the per-location case: a
        // course unchecked in AdminPage's Course Availability gets its course-branch row's
        // `active` set to false alongside a real `disabledFrom` — but locationCourseIds is
        // built ONLY from active===true rows (see the fetch effect above), so without this
        // `!disabledFrom` guard, a course with a real disabledFrom would be hidden here
        // unconditionally, regardless of intake, overriding isDisabledForViewedIntake's
        // correct "not yet" answer in the render below. Only a course with NO course-branch
        // row at this location at all, OR one with a row that's inactive with no disabledFrom
        // recorded (legacy per-location disable, no chronology to grey out from), is hidden here.
        if (locationCourseIdsValid && !disabledFrom && !locationCourseIds.has(c.id) && !everHadData) return false;
        return true;
      })
      .sort((a, b) => a.order - b.order);
    return acc;
  }, {});

  const visibleStages = editMode
    ? stages
    : stages.filter(s => s.active !== false);

  // Stage 5: Team View's aggregated `data` stays flat (courseName -> stageMap) — untouched
  // here, a separate follow-up step. Personal view's `data` is now courseName -> branchId ->
  // stageMap, so every stage-map read for personal view must drill into the active location.
  // Centralizing this in one helper means pillarTotal/grandTotal/calcForecast/calcVariance/CSV
  // export/cell rendering all get the location-scoping for free without touching each one's
  // own logic.
  const getCourseStageMap = (courseName) =>
    isAdminOrManager
      ? (data[courseName] || {})
      : (data[courseName]?.[personalSelectedLocation] || {});

  // Extracts just the active location's flat courseName->stageMap slice out of personal
  // view's full nested `data`, to match putDataEntry's { branchId, payload } contract — the
  // full nested `data` itself never gets sent as-is (it would double-nest branchId server-side).
  const buildLocationPayload = (fullData, branchId) =>
    Object.fromEntries(
      Object.entries(fullData).map(([courseName, byBranch]) => [courseName, byBranch?.[branchId] || {}])
    );

  useEffect(() => {
    if (!isAdminOrManager) return;
    getUsers()
      .then(res => setTeamUsers(res || []))
      .catch(() => setTeamUsers([]));
  }, [isAdminOrManager]);

  // Neither location switcher modal has an input field of its own to hang an Escape onKeyDown
  // off of (unlike e.g. the Add Location modal's name field), so each gets its own listener.
  useEffect(() => {
    if (!locationModalOpen) return;
    const handler = e => { if (e.key === 'Escape') setLocationModalOpen(false); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [locationModalOpen]);

  useEffect(() => {
    if (!personalLocationModalOpen) return;
    const handler = e => { if (e.key === 'Escape') setPersonalLocationModalOpen(false); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [personalLocationModalOpen]);

  // Row structure (which courses appear at all) for the active location selection.
  // Team View: a SPECIFIC location scopes strictly to that location's funnel-course-branches
  // availability (unchanged). "All Locations" is corrected (was previously a union of every
  // location's active course-branch rows, which incorrectly hid any course nobody had ever
  // switched on anywhere — e.g. Business, which has zero active rows at any location) — the
  // confirmed business rule is that "All Locations" must show every globally-active course
  // regardless of per-location Course Availability, exactly like TeamPage.jsx's own "All
  // Locations" behavior. So locationCourseIds is null (no restriction) here; only the global
  // course.active flag (admin's activate/deactivate) still gates row visibility via
  // coursesByPillar's own filter. Personal view is unchanged: scopes to the switcher's
  // selected location (or no restriction if the viewer has no assigned location to scope to).
  // Same requestId "latest request wins" guard as AdminPage.jsx's courseBranches fetch —
  // without it, switching locations before an earlier fetch resolves lets a slower, now-stale
  // response for a PREVIOUS location land last and silently overwrite locationCourseIds while
  // a different location is selected (e.g. a slow Dubai fetch resolving after a fast South
  // Africa one, leaving Dubai-only courses like BSc AAAM20 showing under South Africa).
  useEffect(() => {
    const requestId = ++locationCourseIdsRequestId.current;
    const targetLocation = isAdminOrManager ? teamSelectedLocation : personalSelectedLocation;
    if (!targetLocation) {
      locationCourseIdsForRef.current = null;
      setLocationCourseIds(null);
      setLocationCourseDisabledFrom(new Map());
      return;
    }
    getCourseBranches({ branchId: targetLocation })
      .then(res => {
        if (requestId !== locationCourseIdsRequestId.current) return; // superseded by a newer fetch
        locationCourseIdsForRef.current = targetLocation;
        setLocationCourseIds(new Set((res || []).filter(cb => cb.active === true).map(cb => cb.courseId)));
        setLocationCourseDisabledFrom(new Map((res || []).map(cb => [cb.courseId, cb.disabledFrom ?? null])));
      })
      .catch(() => {
        if (requestId !== locationCourseIdsRequestId.current) return;
        locationCourseIdsForRef.current = targetLocation;
        setLocationCourseIds(new Set());
        setLocationCourseDisabledFrom(new Map());
      });
  }, [isAdminOrManager, teamSelectedLocation, personalSelectedLocation]);

  // Unfiltered by branchId — every course-branch row system-wide, so "All Locations"
  // aggregation (below) can check any location's row regardless of which single location the
  // switcher happens to be on right now. Fetched once (not per intake) — see
  // allCourseBranchActive below for why a refetch isn't needed when the viewed intake changes.
  useEffect(() => {
    if (!isAdminOrManager) return;
    getCourseBranches({})
      .then(res => setAllCourseBranchRows(res || []))
      .catch(() => setAllCourseBranchRows([]));
  }, [isAdminOrManager]);

  // Derived, not fetched: a course-branch pair contributes to "All Locations" sums (entry data
  // + getCourseTarget, both below) while the CURRENTLY VIEWED intake is before that pair's
  // disabledFrom (or it has none) — chronology-aware, matching the same isIntakeAtOrAfter
  // comparison coursesByPillar's row-visibility filter uses, not the row's active flag alone.
  // A course disabled starting October must still count toward June's "All Locations" total,
  // since June predates the disable point; recomputes on every year/month change with no
  // refetch, since the raw rows (allCourseBranchRows) don't change just because the viewed
  // intake did.
  // useMemo (not a plain const) so this has a stable reference across renders that only
  // changes when its real inputs do — lets the aggregation effect below list it directly as a
  // dependency instead of the raw allCourseBranchRows, without retriggering on every render
  // (a plain `new Set(...)` recomputed inline would be a new object identity every render).
  const allCourseBranchActive = useMemo(() => new Set(
    allCourseBranchRows
      .filter(cb => !cb.disabledFrom || !isIntakeAtOrAfter({ year, month }, cb.disabledFrom))
      .map(cb => `${cb.courseId}#${cb.branchId}`)
  ), [allCourseBranchRows, year, month]);

  // All-time, not scoped to any intake or location — fetched once (not on every intake/
  // location switch) since course lists don't change constantly; a simple one-shot fetch is
  // deliberately preferred over recomputing this per intake. Location-scoping happens when
  // this Set is CONSUMED (see everHadData in coursesByPillar), not by refetching per location.
  useEffect(() => {
    if (!isAdminOrManager) return;
    getCoursesWithData()
      .then(res => setCoursesWithDataPairs(new Set(res || [])))
      .catch(() => setCoursesWithDataPairs(new Set()));
  }, [isAdminOrManager]);

  useEffect(() => {
    if (!appUser?.email) return;
    setLoading(true);
    const requestId = ++dataRequestId.current;
    if (isAdminOrManager) {
      getTeamData(year, month)
        .then(res => {
          if (requestId !== dataRequestId.current) return; // superseded by a newer fetch
          const agg = {};
          const courseIdByName = new Map((courses || []).map(c => [c.name, c.id]));
          Object.entries(res || {}).forEach(([email, entry]) => {
            const userRecord = teamUsers.find(u => u.email === email);
            // A specific pill: user must be assigned to that location, scoped to only
            // their courses assigned under that location's coursesByBranch entry.
            // "All Locations": every user, scoped to the union of their courses across
            // ALL of their assigned locations' coursesByBranch entries. A course id
            // repeated under 2+ of a user's own locations still collapses to one Set
            // entry here (this Set only decides which COURSE ROWS are visible) — the
            // per-branch stage VALUES themselves are summed separately below, now that
            // Stage 5 made them genuinely independent per location.
            let allowedCourseIds;
            if (teamSelectedLocation) {
              if (!userRecord?.branchIds?.includes(teamSelectedLocation)) return;
              allowedCourseIds = new Set(userRecord.coursesByBranch?.[teamSelectedLocation] || []);
            } else {
              allowedCourseIds = new Set(Object.values(userRecord?.coursesByBranch || {}).flat());
            }
            const allowedCourseNames = new Set(
              (courses || []).filter(c => allowedCourseIds.has(c.id)).map(c => c.name)
            );
            const payload = entry?.payload || {};
            // Stage 5: payload[course] is now { branchId: { stageName: value } }, not a flat
            // stage map. A specific location sums only that location's own numbers. "All
            // Locations" sums across every branchId this user holds data for under this
            // course — under Stage 5 these are genuinely independent pipelines (e.g. the same
            // course run in Dubai AND South Africa), so both legitimately count toward the
            // company-wide total; this replaces the pre-Stage-5 "shared, counted once"
            // assumption that used to live in this comment.
            Object.entries(payload).forEach(([course, byBranch]) => {
              if (!allowedCourseNames.has(course)) return;
              if (!agg[course]) agg[course] = {};
              // "All Locations" only counts a branch's numbers toward this course's combined
              // total while that specific course+location pair is CURRENTLY active in
              // funnel-course-branches — a location where the course has been switched off
              // contributes zero, even though the course itself stays globally active and
              // still appears as a row (see allCourseBranchActive above). A specific
              // location's own sum is untouched: it reads only that one branchId's numbers
              // directly, already correctly gated at the row level by locationCourseIds.
              const courseId = courseIdByName.get(course);
              const stageMaps = teamSelectedLocation
                ? [byBranch?.[teamSelectedLocation] || {}]
                : Object.entries(byBranch || {})
                    .filter(([branchId]) => courseId && allCourseBranchActive.has(`${courseId}#${branchId}`))
                    .map(([, stageMap]) => stageMap);
              stageMaps.forEach(stageMap => {
                Object.entries(stageMap).forEach(([stage, val]) => {
                  agg[course][stage] = (agg[course][stage] || 0) + (val || 0);
                });
              });
            });
          });
          setData(agg);
          // Raw, unscoped by current course/location assignment — deliberately kept separate
          // from agg above, since candidate resolution for Team View's Inquiry edit needs to
          // find a person's data even if they've since been reassigned away from this
          // course+location (agg would silently exclude them).
          setTeamRawData(res || {});
        })
        .catch(() => { if (requestId === dataRequestId.current) setData({}); })
        .finally(() => { if (requestId === dataRequestId.current) setLoading(false); });
    } else {
      getData(appUser.email, year, month)
        .then(res => {
          if (requestId !== dataRequestId.current) return; // superseded by a newer fetch
          setData(res?.payload || {});
        })
        .catch(() => { if (requestId === dataRequestId.current) setData({}); })
        .finally(() => { if (requestId === dataRequestId.current) setLoading(false); });
    }
  }, [appUser?.email, isAdminOrManager, year, month, teamSelectedLocation, teamUsers, courses, allCourseBranchActive]);

  // The active "person view" cell (see activeInquiryEdit above) shouldn't silently carry over
  // to a different location or intake — the onBlur handler in the render below is the primary
  // way this clears (navigating away from the cell), this is just a safety net for the cases
  // that don't involve a DOM focus change at all (switching location or intake programmatically).
  useEffect(() => {
    setActiveInquiryEdit(null);
  }, [teamSelectedLocation, year, month]);

  // Same safety net as activeInquiryEdit's effect above, for Target's own person-view cell.
  useEffect(() => {
    setActiveTargetEdit(null);
  }, [teamSelectedLocation, year, month]);

  // isAdminOrManager/personalSelectedLocation are captured in this closure at the moment
  // triggerSave is CALLED (synchronously, from the same keystroke/click that built newData) —
  // not 800ms later when the debounced request actually fires. So if someone edits a Dubai
  // cell then immediately switches the personal switcher to South Africa before the debounce
  // elapses, the save still correctly lands on Dubai (whatever was active when the edit was
  // made), never silently retargeting to whatever location happens to be active by the time
  // the network call fires.
  // Personal view only now — Team View's Inquiry edit no longer goes through here at all (see
  // resolveAndApplyInquiryEdit/writeInquiryForPerson below). It used to, via a saveOverride
  // that wrote to `appUser.email` — a real, always-wrong bug: that's the ADMIN'S OWN dxb-funnel
  // entry, never whichever rep(s) actually have data for the course+location being edited. That
  // whole path is replaced, not just patched, by the person-aware resolution below.
  const triggerSave = (newData) => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    setSave('saving');
    saveTimer.current = setTimeout(async () => {
      try {
        await saveData(appUser.email, year, month, buildLocationPayload(newData, personalSelectedLocation), personalSelectedLocation);
        setSave('saved');
        setTimeout(() => setSave('idle'), 2000);
      } catch {
        setSave('error');
      }
    }, 800);
  };

  const handleInput = (course, stage, value) => {
    const n = Math.max(0, parseInt(value) || 0);
    setData(prev => {
      const next = { ...prev, [course]: { ...prev[course], [personalSelectedLocation]: { ...prev[course]?.[personalSelectedLocation], [stage]: n } } };
      triggerSave(next);
      return next;
    });
  };

  // ── Team View's Inquiry edit: person-aware, not just course+location-aware ─────────────────
  // Whichever course row is being displayed sums every contributing rep's own Inquiry number
  // for this location — but a WRITE has to land on exactly one specific person's dxb-funnel
  // entry. courseIdByName translates a course NAME (payload's key) to its id, needed to check
  // a user's coursesByBranch (which is id-keyed).
  const courseIdByName = new Map((courses || []).map(c => [c.name, c.id]));

  // Every user who should be offered as an edit target for courseName+branchId: currently
  // assigned there (per coursesByBranch), OR has any real non-zero Inquiry-stage data there
  // for the CURRENTLY VIEWED intake specifically (even if no longer assigned — e.g.
  // reassigned or resigned since entering it). Deliberately scoped to teamRawData (this
  // intake's raw per-user payload, not the current-assignment-scoped aggregate `data`) so a
  // reassigned rep's existing number for THIS intake stays reachable/editable.
  const getInquiryEditCandidates = (courseName, branchId) => {
    const courseId = courseIdByName.get(courseName);
    const assignedEmails = teamUsers
      .filter(u => (u.coursesByBranch?.[branchId] || []).includes(courseId))
      .map(u => u.email);
    const dataEmails = Object.entries(teamRawData)
      .filter(([, entry]) => {
        const stageMap = entry?.payload?.[courseName]?.[branchId];
        return stageMap && Object.values(stageMap).some(v => (v || 0) !== 0);
      })
      .map(([email]) => email);
    const emails = new Set([...assignedEmails, ...dataEmails]);
    return [...emails]
      .map(email => ({ email, name: teamUsers.find(u => u.email === email)?.name || email }))
      .sort((a, b) => a.name.localeCompare(b.name));
  };

  // Writes ONE specific person's own Inquiry number — never the displayed aggregate — via a
  // dedicated debounce timer (inquirySaveTimer), kept separate from triggerSave/saveTimer
  // above (personal view's own save path) so the two never contend over the same timeout.
  // computeNext(currentValue) => nextValue is called with that person's CURRENT number read
  // from teamRawDataRef (always fresh — see the ref's own comment above), so the value used is
  // whatever is true right now, at the moment this function actually runs — never a number
  // captured earlier by some other closure.
  const writeInquiryForPerson = (email, courseName, branchId, computeNext) => {
    const oldPersonValue = teamRawDataRef.current[email]?.payload?.[courseName]?.[branchId]?.['Inquiry'] || 0;
    const n = Math.max(0, computeNext(oldPersonValue));
    // Optimistic: replace only THIS person's share of the displayed aggregate, leaving every
    // other contributing person's number untouched — a plain `data[course].Inquiry = n` would
    // be wrong the moment 2+ people share this course+location, which is exactly the bug this
    // whole feature exists to fix.
    setData(prev => ({
      ...prev,
      [courseName]: { ...prev[courseName], Inquiry: Math.max(0, (prev[courseName]?.Inquiry || 0) - oldPersonValue + n) },
    }));
    setTeamRawData(prev => ({
      ...prev,
      [email]: {
        ...prev[email],
        payload: {
          ...prev[email]?.payload,
          [courseName]: {
            ...prev[email]?.payload?.[courseName],
            [branchId]: { ...prev[email]?.payload?.[courseName]?.[branchId], Inquiry: n },
          },
        },
      },
    }));
    setSave('saving');
    if (inquirySaveTimer.current) clearTimeout(inquirySaveTimer.current);
    inquirySaveTimer.current = setTimeout(async () => {
      try {
        // putDataEntry replaces this person's ENTIRE course+branch stage map with whatever is
        // sent here (course/branch-level merge, not stage-level — see lambda/index.mjs) — so a
        // bespoke { Inquiry: n } object would silently wipe every other stage (Enrolled, etc.)
        // this person has for this course+branch. Read their full current stage map fresh at
        // write time (same "always fresh" convention as oldPersonValue above) and override only
        // Inquiry, mirroring buildLocationPayload's pattern for every other save path.
        const currentStageMap = teamRawDataRef.current[email]?.payload?.[courseName]?.[branchId] || {};
        await saveData(email, year, month, { [courseName]: { ...currentStageMap, Inquiry: n } }, branchId);
        setSave('saved');
        setTimeout(() => setSave('idle'), 2000);
      } catch {
        setSave('error');
      }
    }, 800);
  };

  // Resolves WHICH person a cell's edit applies to, then calls onResolved(email) — but ONLY for
  // the cases where the person is already unambiguous: an already-active cell, or exactly 1
  // candidate. For the 2+ candidate case, the click/keystroke that triggered this resolution is
  // treated as a pure "reveal" request — the modal's pick sets activeInquiryEdit so the cell
  // switches to showing that person's real, UNCHANGED value, but onResolved is deliberately
  // never called, so whatever change was originally requested is discarded. The admin sees the
  // person's current number and must interact again (now routed through the already-active
  // branch above) to actually change it. Both the stepper and the typed-input path (below) call
  // this exact same function — there is no separate/duplicate resolution logic for either.
  const resolveInquiryEditPerson = (courseName, branchId, onResolved) => {
    const key = `${courseName}#${branchId}`;
    if (activeInquiryEdit?.key === key) {
      onResolved(activeInquiryEdit.email);
      return;
    }
    const candidates = getInquiryEditCandidates(courseName, branchId);
    if (candidates.length === 0) {
      return; // nothing to edit — the UI disables this case
    }
    if (candidates.length === 1) {
      setActiveInquiryEdit({ key, email: candidates[0].email });
      onResolved(candidates[0].email);
      return;
    }
    setInquiryPersonModal({
      courseName,
      branchId,
      candidates,
      // Reveal only — the click/keystroke that opened this modal is discarded here. Picking a
      // person just switches the cell into "person view" showing their current value; a second,
      // separate interaction (now hitting the already-active branch above) is what actually
      // applies a change.
      resolve: (email) => {
        setActiveInquiryEdit({ key, email });
      },
    });
  };

  // Stepper: adds/subtracts delta directly against the resolved person's OWN current Inquiry
  // number, read fresh at write time (see writeInquiryForPerson) — no aggregate-delta math at
  // all, per the "edit their real value directly" requirement.
  const applyInquiryStep = (courseName, branchId, delta) => {
    resolveInquiryEditPerson(courseName, branchId, (email) => {
      writeInquiryForPerson(email, courseName, branchId, current => current + delta);
    });
  };

  // Typed input: sets the resolved person's OWN Inquiry number to exactly the typed value —
  // again, no reference to the aggregate, and going through the identical
  // resolveInquiryEditPerson/writeInquiryForPerson pair the stepper uses above.
  const applyInquiryTyped = (courseName, branchId, typedValue) => {
    resolveInquiryEditPerson(courseName, branchId, (email) => {
      writeInquiryForPerson(email, courseName, branchId, () => typedValue);
    });
  };

  // Disabling opens the same intake-picker pattern as AdminPage.jsx's Course Availability
  // modal — this is the only entry point that ever calls updateCourse with active: false,
  // so disabledFrom is always a real, chosen value, never omitted. Defaults to whichever
  // intake is CURRENTLY BEING VIEWED here (year/month, already in scope), the same "current
  // intake" concept this page already exposes, rather than a separate fetch of the global
  // current-intake setting AdminPage.jsx reads for its own equivalent modal.
  const openDisableModal = (course) => {
    setDisableModal({ courseId: course.id, courseName: course.name, month, year });
  };

  const confirmDisableCourse = () => {
    if (!disableModal) return;
    const { courseId, month: disableMonth, year: disableYear } = disableModal;
    setDisableModal(null);
    updateCourse(courseId, { active: false, disabledFrom: { month: disableMonth, year: disableYear } })
      .then(() => refreshCourses())
      .catch(() => {});
  };

  const handleAddCourse = (pillar) => {
    const name = newCourseName.trim();
    if (!name) return;
    if (data[name] !== undefined) {
      alert('A course with that name already exists');
      return;
    }
    // No dxb-funnel write is needed here (removed the old triggerSave call) — a brand new
    // course has no entries anywhere yet, under any name, for any user or location. The empty
    // `{}` row below is purely a local optimistic-UI placeholder so it appears immediately;
    // the real source of truth is the funnel-courses row created by addCourse just below.
    const newData = { ...data, [name]: {} };
    setData(newData);
    setAddingCoursePillar(null);
    setNewCourseName('');
    addCourse({ name, pillar, order: coursesByPillar[pillar]?.length || 0 })
      .then(() => refreshCourses())
      .catch(() => {});
  };

  const handleStageSave = () => {
    if (!stageModal.nameInput.trim()) return;
    if (stageModal.nameInput.trim() !== stageModal.name) {
      updateStage(stageModal.name, { newName: stageModal.nameInput.trim() })
        .then(() => refreshStages())
        .catch(() => {});
    }
    setStageModal(null);
  };

  // Targets are now per course+branchId+email+intake (setTarget's new 4-segment pk), not
  // per course+location — each BD rep has their OWN target. localTargets is keyed
  // "${courseId}#${branchId}#${email}" (was "${courseId}#${branchId}") for the same
  // optimistic-write-before-refetch purpose as before, just one level more specific.

  // Reads ONE specific person's own real target for a course+branchId — local optimistic
  // override first, else whatever real row exists (0 if that person has no row at all yet).
  const getPersonTarget = (courseId, branchId, email) => {
    const key = `${courseId}#${branchId}#${email}`;
    if (localTargets[key] !== undefined) return localTargets[key];
    const t = (targets || []).find(t => t.courseId === courseId && t.branchId === branchId && t.email === email);
    return t?.target ?? 0;
  };

  // Every email with a real target row for this course+branchId, PLUS anyone with only a
  // not-yet-refetched local override (a candidate's very first target write, before the
  // targets prop catches up) — so the aggregate below never misses a just-written number.
  const getTargetContributors = (courseId, branchId) => {
    const emails = new Set(
      (targets || []).filter(t => t.courseId === courseId && t.branchId === branchId).map(t => t.email)
    );
    Object.keys(localTargets).forEach(key => {
      const [kCourseId, kBranchId, kEmail] = key.split('#');
      if (kCourseId === courseId && kBranchId === branchId) emails.add(kEmail);
    });
    return [...emails].map(email => ({
      email,
      name: teamUsers.find(u => u.email === email)?.name || email,
      value: getPersonTarget(courseId, branchId, email),
    }));
  };

  const getCourseTargetAggregate = (courseId, branchId) =>
    getTargetContributors(courseId, branchId).reduce((sum, c) => sum + c.value, 0);

  // Every BD user currently assigned to this course at this location (coursesByBranch) —
  // the assignment half only of getInquiryEditCandidates's two-part union, deliberately not
  // its historical-data half: unlike Inquiry, there's no per-person target HISTORY to
  // preserve for someone no longer assigned, so a target simply isn't editable there.
  const getTargetEditCandidates = (courseId, branchId) => {
    const assignedEmails = teamUsers
      .filter(u => (u.coursesByBranch?.[branchId] || []).includes(courseId))
      .map(u => u.email);
    return [...new Set(assignedEmails)]
      .map(email => ({ email, name: teamUsers.find(u => u.email === email)?.name || email }))
      .sort((a, b) => a.name.localeCompare(b.name));
  };

  // Personal view (mirrors getCourseStageMap's own isAdminOrManager split above): a regular
  // person sees ONLY their own target row (targets are per-person now) for THEIR OWN
  // location, scoped by personalSelectedLocation — which already collapses to their one
  // location when they have exactly one (the common case), or to whichever of their
  // locations the personal switcher is currently on when they have 2+. Deliberately does NOT
  // touch allCourseBranchActive/allCourseBranchRows: that Set is Team-View-only aggregation
  // data, fetched by an effect gated on `if (!isAdminOrManager) return;` — for a real
  // 'user'-role person that fetch never runs, so allCourseBranchRows stays permanently
  // [] and allCourseBranchActive permanently empty. Reading it here would silently zero
  // out every personal Target regardless of real data (the exact bug this replaces).
  //
  // With a specific TEAM location selected, the displayed number is the SUM of every
  // contributing rep's own target row for that course+location (getCourseTargetAggregate).
  // With "All Locations", Target is a read-only sum across every location-tagged row for
  // that course, regardless of person — gated by allCourseBranchActive (the same Set the
  // entry-data aggregation above uses), so a row only counts while the CURRENTLY VIEWED
  // intake is before that course+location pair's disabledFrom (or it has none) — chronology-
  // aware, same rule as the entry-data sum.
  const getCourseTarget = (courseId) => {
    if (!isAdminOrManager) {
      const t = (targets || []).find(t => t.courseId === courseId && t.branchId === personalSelectedLocation && t.email === appUser.email);
      return t?.target ?? 0;
    }
    if (!teamSelectedLocation) {
      return (targets || [])
        .filter(t => t.courseId === courseId && allCourseBranchActive.has(`${courseId}#${t.branchId}`))
        .reduce((sum, t) => sum + (t.target || 0), 0);
    }
    return getCourseTargetAggregate(courseId, teamSelectedLocation);
  };

  // Writes ONE specific person's own target number — never the displayed aggregate — via the
  // same debounce timer (targetSaveTimer) the old course+location-level write used.
  // computeNext(currentValue) => nextValue is called with that person's CURRENT target
  // (getPersonTarget already prefers any pending local override, so rapid successive clicks
  // before the debounce fires still compute off the latest value, not a stale one).
  const writeTargetForPerson = (email, courseId, branchId, computeNext) => {
    const oldPersonValue = getPersonTarget(courseId, branchId, email);
    const n = Math.max(0, computeNext(oldPersonValue));
    const key = `${courseId}#${branchId}#${email}`;
    setLocalTargets(prev => ({ ...prev, [key]: n }));
    setSave('saving');
    if (targetSaveTimer.current) clearTimeout(targetSaveTimer.current);
    targetSaveTimer.current = setTimeout(async () => {
      try {
        await setTarget(courseId, branchId, email, year, month, n);
        refreshTargets();
        setSave('saved');
        setTimeout(() => setSave('idle'), 2000);
      } catch {
        setSave('error');
      }
    }, 800);
  };

  // Resolves WHICH person a Target cell's edit applies to — exact same reveal-then-edit
  // structure as resolveInquiryEditPerson: an already-active cell or exactly 1 candidate
  // resolves (and applies) immediately; 2+ candidates opens the picker modal, and the
  // click/keystroke that triggered it is discarded (reveal only) — picking a person just
  // switches the cell into "person view" showing their current real target; a SEPARATE
  // subsequent interaction (now hitting the already-active branch below) actually changes it.
  const resolveTargetEditPerson = (courseId, courseName, branchId, onResolved) => {
    const key = `${courseId}#${branchId}`;
    if (activeTargetEdit?.key === key) {
      onResolved(activeTargetEdit.email);
      return;
    }
    const candidates = getTargetEditCandidates(courseId, branchId);
    if (candidates.length === 0) {
      return; // nothing to edit — the UI disables this case
    }
    if (candidates.length === 1) {
      setActiveTargetEdit({ key, email: candidates[0].email });
      onResolved(candidates[0].email);
      return;
    }
    setTargetPersonModal({
      courseName,
      branchId,
      candidates,
      resolve: (email) => {
        setActiveTargetEdit({ key, email });
      },
    });
  };

  const applyTargetStep = (courseId, courseName, branchId, delta) => {
    resolveTargetEditPerson(courseId, courseName, branchId, (email) => {
      writeTargetForPerson(email, courseId, branchId, current => current + delta);
    });
  };

  const applyTargetTyped = (courseId, courseName, branchId, typedValue) => {
    resolveTargetEditPerson(courseId, courseName, branchId, (email) => {
      writeTargetForPerson(email, courseId, branchId, () => typedValue);
    });
  };

  // rect comes from the hovered cell's own wrapper div, read fresh at hover time — mirrors
  // ProgressionReportPage.jsx's toggleCourseDropdown, just triggered by mouseEnter instead of
  // a click. Generalized from a Target-only version to drive every column's breakdown box.
  //
  // CARD_MAX_WIDTH mirrors the card's own maxWidth (see the render below) and is used ONLY
  // to decide the OPEN DIRECTION (does it fit rightward from the cell's left edge, or does
  // it need to open leftward instead) — never to compute a pixel position. An earlier
  // version of this fix also used it to compute `left = rect.right - CARD_MAX_WIDTH` for the
  // leftward case, which assumes the card actually renders AT that width — verified directly
  // in an isolated test harness (a standalone HTML page reproducing this exact table+card
  // structure, opened in a real browser, cell scrolled to the viewport's right edge) that
  // this was wrong: the card's real rendered width for a short contributor list is only
  // ~206px (clamped by minWidth:180, nowhere near the 260px maxWidth estimate), so that
  // formula left a real, measured ~54px gap between the card's right edge and the cell's
  // right edge — the exact "floating away from the column" symptom reported. e.currentTarget
  // was already correct in every case (verified by reading each call site directly — the
  // handler is always attached straight to the triggering <td>, never a wrapping row or
  // container), and no ancestor in this codebase sets a `transform` (grep-verified), so
  // neither of those was the cause; it was purely the width estimate.
  // Fix: for the leftward case, anchor via CSS `right: window.innerWidth - rect.right`
  // instead of computing `left` from an assumed width — the browser then positions the
  // card's right edge exactly at the cell's right edge regardless of how wide the card
  // actually renders, no estimate needed at all. Re-verified in the same test harness: gap
  // dropped from a real 54.4px to 0 (sub-pixel rounding only).
  const CARD_MAX_WIDTH = 260;
  const showColumnHoverBox = (e, columnKey, courseId, courseName, branchId) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const overflowsRight = rect.left + CARD_MAX_WIDTH > window.innerWidth;
    setColumnHoverBox({
      columnKey, courseId, courseName, branchId,
      top: rect.bottom + 4,
      openLeft: overflowsRight,
      left: rect.left,
      right: window.innerWidth - rect.right,
    });
  };
  const hideColumnHoverBox = () => setColumnHoverBox(null);

  // Generalizes getTargetContributors/getAllLocationsTargetContributors above to any
  // column. 'Target' keeps using the targets table via getTargetContributors, completely
  // unchanged — Target's own click-to-edit behavior and data source are untouched by this.
  // Every other columnKey (a raw stage name, or the calculated 'Forecast'/'Variance') reads
  // from teamRawData instead, scoped to the exact same course+branchId: every email with a
  // real entry object there (mirroring Target's own "who has a row for this course+
  // location" model, just sourced from entries instead of target rows), with each
  // contributor's own value computed via the SAME calcForecast/calcVariance formulas the
  // aggregate cell itself uses — just applied to one person's own stage map instead of the
  // summed team total.
  const getColumnContributors = (columnKey, courseId, courseName, branchId) => {
    if (columnKey === 'Target') return getTargetContributors(courseId, branchId);
    const emails = new Set(
      Object.entries(teamRawData)
        .filter(([, entry]) => entry?.payload?.[courseName]?.[branchId])
        .map(([email]) => email)
    );
    return [...emails].map(email => {
      const stageMap = teamRawData[email]?.payload?.[courseName]?.[branchId] || {};
      const value = columnKey === 'Forecast' ? calcForecast(stageMap)
        : columnKey === 'Variance' ? calcVariance(stageMap)
        : (stageMap[columnKey] || 0);
      return { email, name: teamUsers.find(u => u.email === email)?.name || email, value };
    });
  };

  // "All Locations" variant, generalized from getAllLocationsTargetContributors the same
  // way — same allCourseBranchActive gating, same "drop empty/zero groups" rule. A null
  // Variance value (inquiry===0 for that person) is excluded by the value>0 filter same as
  // a real zero, consistent with how the aggregate Variance cell also shows '-' rather than
  // a number in that case.
  const getAllLocationsColumnContributors = (columnKey, courseId, courseName) =>
    activeBranches
      .filter(b => allCourseBranchActive.has(`${courseId}#${b.id}`))
      .map(b => ({
        branchId: b.id,
        locationName: b.name,
        contributors: getColumnContributors(columnKey, courseId, courseName, b.id).filter(c => (c.value || 0) > 0),
      }))
      .filter(group => group.contributors.length > 0);

  const pillarTotal = (pillar, stage) =>
    (coursesByPillar[pillar] || []).filter(c => c.active !== false).reduce((a, c) => a + (getCourseStageMap(c.name)[stage] || 0), 0);

  const grandTotal = (stage) =>
    PILLAR_LIST.reduce((a, pillar) => a + pillarTotal(pillar, stage), 0);

  const pillarTargetTotal = (pillar) =>
    (coursesByPillar[pillar] || []).filter(c => c.active !== false).reduce((a, c) => a + getCourseTarget(c.id), 0);

  const grandTargetTotal = () =>
    PILLAR_LIST.reduce((a, pillar) => a + pillarTargetTotal(pillar), 0);

  // Only ever reachable in personal view (button is gated by !isAdminOrManager), so this
  // always needs the branchId-scoped save — no isAdminOrManager branch needed here.
  const handleConfirmUpdate = async () => {
    try {
      await saveData(appUser.email, year, month, buildLocationPayload(data, personalSelectedLocation), personalSelectedLocation);
      setSave('saved');
      setTimeout(() => setSave('idle'), 2000);
    } catch {
      setSave('error');
    }
  };

  const saveLabel = {
    idle: '',
    saving: '⟳ Saving…',
    saved: '✓ Saved',
    error: '✕ Save failed',
  }[saveStatus];

  useEffect(() => {
    const handler = () => {
      const headers = ['Pillar', 'Program',
        ...visibleStages.map(s => s.name), 'Target'];
      const rows = [];
      PILLAR_LIST.forEach(pillar => {
        (coursesByPillar[pillar] || []).forEach(c => {
          rows.push([
            pillar, c.name,
            ...visibleStages.map(s => getCourseStageMap(c.name)[s.name] || 0),
            getCourseTarget(c.id),
          ]);
        });
      });
      const csv = [headers, ...rows].map(r => r.join(',')).join('\n');
      const blob = new Blob([csv], { type: 'text/csv' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `DXB_Entry_${appUser?.name?.replace(/\s+/g, '-')}_${year}-${month}.csv`;
      a.click();
    };
    window.addEventListener('dxb-export-entry', handler);
    return () => window.removeEventListener('dxb-export-entry', handler);
  }, [data, visibleStages, coursesByPillar, localTargets, targets, appUser, year, month, teamSelectedLocation, personalSelectedLocation]);

  if (loading) {
    return (
      <div className="page-body" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 300 }}>
        <div style={{ color: 'var(--text3)', fontSize: 13 }}>
          <span className="spin">⟳</span> Loading data…
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="page-header">
        <div style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', alignItems: isMobile ? 'flex-start' : 'center', justifyContent: 'space-between', gap: isMobile ? 8 : 0 }}>
          <div>
            <div className="page-title">
              {(realRole === 'admin' || realRole === 'manager') && viewMode !== 'user' ? 'Team Entry' : 'My Entry'}
            </div>
            <div className="page-subtitle">
              {pageSubtitle}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            {isAdminOrManager && (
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
            )}
            {!isAdminOrManager && personalLocations.length > 1 && (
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
            {!isAdminOrManager && <div className={`save-status ${saveStatus}`}>{saveLabel}</div>}
            {(realRole === 'admin' || realRole === 'manager') &&
              Object.values(appUser?.coursesByBranch || {}).flat().length > 0 && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: viewMode === 'user' ? 'var(--accent)' : 'var(--text2)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                  My User View
                </span>
                <div style={{ position: 'relative', width: 36, height: 20 }}>
                  <input
                    type="checkbox"
                    checked={viewMode === 'user'}
                    onChange={e => onViewModeChange(e.target.checked ? 'user' : 'default')}
                    style={{ opacity: 0, width: 0, height: 0, position: 'absolute' }}
                  />
                  <span style={{
                    position: 'absolute', inset: 0,
                    background: viewMode === 'user' ? 'var(--accent)' : 'var(--border2)',
                    borderRadius: 10, transition: 'background 0.2s', cursor: 'pointer',
                  }} />
                  <span style={{
                    position: 'absolute', width: 16, height: 16,
                    background: 'white', borderRadius: '50%',
                    top: 2, left: viewMode === 'user' ? 18 : 2,
                    transition: 'left 0.2s',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                  }} />
                </div>
              </label>
            )}
            {!isAdminOrManager && (appUser?.role === 'user' || (appUser?.role === 'manager' && Object.values(appUser?.coursesByBranch || {}).flat().length > 0)) && (
              <button
                className="btn btn-secondary btn-sm"
                onClick={handleConfirmUpdate}
                style={{ display: 'flex', alignItems: 'center', gap: 6 }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
                  stroke="currentColor" strokeWidth="2" strokeLinecap="round"
                  strokeLinejoin="round">
                  <polyline points="20 6 9 17 4 12"/>
                </svg>
                Confirm Daily Update
              </button>
            )}
            {appUser?.role === 'admin' && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text2)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                  Edit Mode
                </span>
                <div style={{ position: 'relative', width: 36, height: 20 }}>
                  <input
                    type="checkbox"
                    checked={editMode}
                    onChange={e => setEditMode(e.target.checked)}
                    style={{ opacity: 0, width: 0, height: 0, position: 'absolute' }}
                  />
                  <span style={{
                    position: 'absolute', inset: 0,
                    background: editMode ? 'var(--accent)' : 'var(--border2)',
                    borderRadius: 10,
                    transition: 'background 0.2s',
                    cursor: 'pointer',
                  }} />
                  <span style={{
                    position: 'absolute',
                    width: 16, height: 16,
                    background: 'white',
                    borderRadius: '50%',
                    top: 2,
                    left: editMode ? 18 : 2,
                    transition: 'left 0.2s',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                  }} />
                </div>
              </label>
            )}
          </div>
        </div>
      </div>

      <div className="page-body" style={{ padding: isMobile ? '16px' : '28px 32px', flex: 1 }}>
        <div className="entry-table-wrap">
          <table className="entry-table">
            <thead>
              <tr>
                {/* .entry-table th (index.css) already sets position:sticky + top:0 (vertical
                    stickiness, so the header row stays put on vertical scroll) and z-index:3 —
                    left:0 here just adds horizontal stickiness on top of that, same as the
                    course/pillar/Total/Grand Total first-column cells below.
                    zIndex:4 here (overriding the class's z-index:3) is required and was
                    verified directly (DOM hit-testing with elementFromPoint across the cell's
                    full width, before/after) — every OTHER th in this row also gets
                    position:sticky + z-index:3 from the same class rule, so without an
                    explicit higher value here, Program and the stage th cells are tied on
                    z-index. CSS resolves that tie by DOM/paint order, and Program is the
                    FIRST child, so the LATER stage th cells were winning and rendering on top
                    of it once scrolled underneath — the opposite of the intended layering.
                    This asymmetry doesn't exist for the course td below: only the first td in
                    each data row is ever position:sticky at all (the rest are static/
                    unpositioned), so it always paints above its static siblings regardless of
                    z-index value — no tie to break there. */}
                <th style={isMobile
                  ? { background: 'var(--surface2)', boxShadow: '2px 0 4px rgba(0,0,0,0.08)', left: 0, zIndex: 4 }
                  : {}
                }>Program</th>
                {editMode ? (
                  <>
                    {visibleStages.map((s) => (
                      <th key={s.name} style={{ ...stageColMobileHeaderStyle, background: s.name === 'Target' ? '#166534' : stageColorByName(s.name, stages), color: '#fff' }}>
                        <span>{formatStageName(s.name)}</span>
                        <button
                          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'rgba(255,255,255,0.8)', padding: '2px 4px', borderRadius: 4, display: 'inline-flex', alignItems: 'center', verticalAlign: 'middle' }}
                          onMouseEnter={e => { e.currentTarget.style.color = '#fff'; }}
                          onMouseLeave={e => { e.currentTarget.style.color = 'rgba(255,255,255,0.8)'; }}
                          onClick={() => setStageModal({ name: s.name, nameInput: s.name })}
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                          </svg>
                        </button>
                      </th>
                    ))}
                    <th>
                      <button
                        style={{ background: 'var(--accent)', color: 'white', border: 'none', borderRadius: 4, padding: '2px 8px', fontSize: 14, cursor: 'pointer' }}
                        onClick={() => {
                          setPromptModal({
                            message: 'New stage name:',
                            onConfirm: async (val) => { await addStage({ name: val, order: stages.length }); refreshStages(); },
                          });
                          setPromptInput('');
                        }}
                      >+</button>
                    </th>
                  </>
                ) : (
                  <>
                    {visibleStages.map((s) => (
                      <th key={s.name} style={{ ...stageColMobileHeaderStyle, background: s.name === 'Target' ? '#166534' : stageColorByName(s.name, stages), color: '#fff' }}>{formatStageName(s.name)}</th>
                    ))}
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {PILLAR_LIST.map(pillar => {
                if (!editMode && coursesByPillar[pillar].length === 0) return null;
                return (
                <React.Fragment key={pillar}>
                  <tr
                    className="pillar-row"
                    style={{ '--pillar-color': PILLAR_COLORS[pillar] }}
                  >
                    {/* Split into a sticky first-column label cell + a plain filler cell
                        covering the rest of the row, instead of one colSpan cell spanning the
                        whole row — sticky positioning on a cell that's already as wide as the
                        entire scrollable row has no "not yet stuck" range to work from, so it
                        never actually stayed put during horizontal scroll the way the
                        course/Total/Grand-Total single-column sticky cells do. Splitting it
                        gives the label cell the same single-column width/sticky behavior as
                        those, while the filler cell keeps the colored divider band spanning
                        the full row visually. zIndex:2 — above the regular sticky body cells
                        (zIndex:1) since this is a sub-header of sorts, but below the true
                        table header (zIndex:3, index.css) for when a pillar row scrolls up
                        underneath it during vertical scroll. */}
                    <td
                      style={{
                        borderLeftColor: PILLAR_COLORS[pillar],
                        color: PILLAR_COLORS[pillar],
                        // Opaque, unlike the filler cell's translucent tint below — this cell
                        // is the one that goes position:sticky, and a translucent background
                        // on a sticky cell lets whatever's now scrolled underneath it (this
                        // same row's own stage-value cells) show through. A plain neutral
                        // opaque color (e.g. var(--surface2), tried previously) reads as a
                        // visibly different tone butting up against the translucent band
                        // beside it — opaquePillarTint computes the actual color that band
                        // renders as (pillar color blended over white at the same ~12.5%
                        // ratio PILLAR_COLORS[pillar]+'20' uses), so the sticky cell continues
                        // the same band seamlessly instead of switching to gray.
                        background: opaquePillarTint(PILLAR_COLORS[pillar]),
                        // Mobile-only: a long pillar name (e.g. "SOCIAL SCIENCE AND
                        // PROFESSIONS") at the row's normal 10px/uppercase/1.5px-letterspacing
                        // styling, combined with .entry-table td:first-child's inherited
                        // white-space:nowrap, forces this sticky column far wider than any
                        // course name ever does — on a narrow screen that eats most of the
                        // visible scroll width. Shrinking the font and letting it wrap keeps
                        // the column's width pinned to the widest course name instead (the
                        // column is shared across every row), so the pillar label wraps to 2
                        // lines within that width rather than blowing it out. Desktop is
                        // untouched — .entry-table td:first-child's nowrap still applies there.
                        ...(isMobile ? { position: 'sticky', left: 0, zIndex: 2, fontSize: 9, whiteSpace: 'normal', lineHeight: 1.3 } : {}),
                      }}
                    >
                      ◆ {pillar}
                    </td>
                    <td
                      colSpan={visibleStages.length + (editMode ? 2 : 1) - 1}
                      style={{
                        borderLeft: 'none',
                        color: PILLAR_COLORS[pillar],
                        background: PILLAR_COLORS[pillar] + '20',
                      }}
                    />
                  </tr>
                  {(coursesByPillar[pillar] || []).map(course => {
                    // A course disabled via a real disabledFrom NEVER hides here, at any
                    // intake or editMode state — see isDisabledForViewedIntake just below,
                    // which greys the row out and locks its cells instead of removing it.
                    // Only a LEGACY plain-inactive course (active: false with no disabledFrom
                    // recorded at all — matching coursesByPillar's own legacy fallback above)
                    // keeps its original behavior: hidden outside edit mode.
                    const courseDisabledFrom = getCourseDisabledFrom(course);
                    const isDisabledForViewedIntake = !!(courseDisabledFrom && isIntakeAtOrAfter({ year, month }, courseDisabledFrom));
                    if (!editMode && course.active === false && !course.disabledFrom && !isDisabledForViewedIntake) return null;
                    const isGreyedOut = isDisabledForViewedIntake || (editMode && course.active === false && !course.disabledFrom);
                    return (
                    <tr key={course.id} style={isGreyedOut ? { opacity: 0.55, background: 'var(--surface2)' } : undefined}>
                      <td style={isMobile ? { position: 'sticky', left: 0, background: 'var(--surface)', zIndex: 1, boxShadow: '2px 0 4px rgba(0,0,0,0.06)' } : {}}>
                        {editMode ? (
                          editingCourse === pillar + '::' + course.name ? (
                            <input
                              style={{ width: 140, fontSize: 12, padding: '4px 6px', border: '1px solid var(--accent)', borderRadius: 4, background: 'white', color: 'var(--text)', outline: 'none', fontFamily: 'var(--font)' }}
                              value={courseNameInput}
                              onChange={e => setCourseNameInput(e.target.value)}
                              onKeyDown={e => {
                                if (e.key === 'Enter') {
                                  if (courseNameInput.trim() && courseNameInput !== course.name) {
                                    const newName = courseNameInput.trim();
                                    const newData = { ...data };
                                    newData[newName] = newData[course.name] || {};
                                    delete newData[course.name];
                                    setData(newData);
                                    // Structural key move across every user's entry, every
                                    // location at once — never a per-location saveData call.
                                    updateCourseKeyInEntries({ oldName: course.name, newName }).catch(() => {});
                                    updateCourse(course.id, { name: newName })
                                      .then(() => refreshCourses())
                                      .catch(() => {});
                                  }
                                  setEditingCourse(null);
                                }
                              }}
                              onBlur={() => {
                                if (courseNameInput.trim() && courseNameInput !== course.name) {
                                  const newName = courseNameInput.trim();
                                  const newData = { ...data };
                                  newData[newName] = newData[course.name] || {};
                                  delete newData[course.name];
                                  setData(newData);
                                  updateCourseKeyInEntries({ oldName: course.name, newName }).catch(() => {});
                                  updateCourse(course.id, { name: newName })
                                    .then(() => refreshCourses())
                                    .catch(() => {});
                                }
                                setEditingCourse(null);
                              }}
                              autoFocus
                            />
                          ) : (
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                              <span style={{ color: course.active === false ? 'var(--text3)' : 'var(--text)' }}>{course.name}</span>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                                {/* Activate/deactivate controls the course's GLOBAL existence
                                    (funnel-courses' active flag) — it has no per-location
                                    meaning, so it's hidden entirely (not just disabled, unlike
                                    rename/delete below) outside "All Locations". Per-location
                                    availability is managed exclusively via AdminPage's Course
                                    Availability picker (funnel-course-branches); Team Entry's
                                    edit mode never writes to that table. */}
                                {!teamSelectedLocation && (
                                  <button
                                    title={course.active === false ? 'Activate program' : 'Deactivate program'}
                                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: course.active === false ? 'var(--text3)' : 'var(--accent)', padding: '2px 4px', borderRadius: 4, display: 'flex', alignItems: 'center' }}
                                    onClick={() => {
                                      if (course.active === false) {
                                        // Re-enabling is instant and always clears disabledFrom
                                        // back to null — an active course has no "disabled
                                        // from" intake.
                                        updateCourse(course.id, { active: true, disabledFrom: null })
                                          .then(() => refreshCourses())
                                          .catch(() => {});
                                      } else {
                                        openDisableModal(course);
                                      }
                                    }}
                                  >
                                    {course.active === false ? (
                                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/>
                                        <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/>
                                        <line x1="1" y1="1" x2="23" y2="23"/>
                                      </svg>
                                    ) : (
                                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                                        <circle cx="12" cy="12" r="3"/>
                                      </svg>
                                    )}
                                  </button>
                                )}
                                <button
                                  disabled={!!teamSelectedLocation}
                                  title={teamSelectedLocation ? 'Switch to All Locations to add, rename, or delete programs' : undefined}
                                  style={{ background: 'none', border: 'none', cursor: teamSelectedLocation ? 'not-allowed' : 'pointer', color: 'var(--text3)', padding: '2px 4px', borderRadius: 4, display: 'flex', alignItems: 'center', opacity: teamSelectedLocation ? 0.4 : 1 }}
                                  onMouseEnter={e => { if (!teamSelectedLocation) { e.currentTarget.style.color = 'var(--accent)'; e.currentTarget.style.background = 'var(--accent-lt)'; } }}
                                  onMouseLeave={e => { e.currentTarget.style.color = 'var(--text3)'; e.currentTarget.style.background = 'none'; }}
                                  onClick={() => { setEditingCourse(pillar + '::' + course.name); setCourseNameInput(course.name); }}
                                >
                                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                                    <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                                  </svg>
                                </button>
                                <button
                                  disabled={!!teamSelectedLocation}
                                  title={teamSelectedLocation ? 'Switch to All Locations to add, rename, or delete programs' : undefined}
                                  style={{ background: 'none', border: 'none', cursor: teamSelectedLocation ? 'not-allowed' : 'pointer', color: '#fca5a5', padding: '2px 4px', borderRadius: 4, display: 'flex', alignItems: 'center', opacity: teamSelectedLocation ? 0.4 : 1 }}
                                  onMouseEnter={e => { if (!teamSelectedLocation) { e.currentTarget.style.color = '#dc2626'; } }}
                                  onMouseLeave={e => { e.currentTarget.style.color = '#fca5a5'; }}
                                  onClick={() => {
                                    setConfirmModal({
                                      message: `Remove program "${course.name}"?`,
                                      onConfirm: () => {
                                        const newData = { ...data };
                                        delete newData[course.name];
                                        setData(newData);
                                        // Structural key removal across every user's entry,
                                        // every location at once — never a per-location save.
                                        updateCourseKeyInEntries({ oldName: course.name }).catch(() => {});
                                        deleteCourse(course.id)
                                          .then(() => refreshCourses())
                                          .catch(() => {});
                                      },
                                    });
                                  }}
                                >
                                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <polyline points="3 6 5 6 21 6"/>
                                    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
                                    <path d="M10 11v6"/>
                                    <path d="M14 11v6"/>
                                    <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>
                                  </svg>
                                </button>
                              </div>
                            </div>
                          )
                        ) : course.name}
                      </td>
                      {visibleStages.map(stage => {
                        const val = getCourseStageMap(course.name)[stage.name] || 0;
                        // Locks the +/- stepper buttons (see the shared generic stepper below,
                        // used by both the personal view's own entry and Team View's
                        // person-aware Inquiry edit): the legacy editMode+active===false case,
                        // same as before, OR isDisabledForViewedIntake — a course past its
                        // disable point stays locked regardless of editMode, since the toggle
                        // (not this row's own entry cells) is the mechanism to reverse it.
                        const inactive = (editMode && course.active === false) || isDisabledForViewedIntake;
                        const isInquiry = stage.name === 'Inquiry';

                        if (isCalculatedStage(stage.name)) {
                          const calcValue = stage.name === 'Forecast'
                            ? calcForecast(getCourseStageMap(course.name))
                            : calcVariance(getCourseStageMap(course.name));
                          const display = calcValue === null ? '-'
                            : stage.name === 'Variance' ? `${calcValue}`
                            : calcValue;
                          // Same read-only per-person breakdown as Target (see
                          // showColumnHoverBox/getColumnContributors) — reached by BOTH team
                          // and personal views (this branch runs before the isAdminOrManager
                          // split below), so gated the same way Target's own hover is: a
                          // no-op (undefined handlers) outside Team Entry's aggregate view.
                          // Excluded for Forecast/Variance specifically: each person's own
                          // Forecast/Variance is independently rounded, so their breakdown
                          // values don't sum cleanly to the displayed (also rounded) aggregate
                          // — confirmed with a real example (aggregate 7, breakdown 2+4=6).
                          // Rather than reconciling that rounding mismatch, the breakdown is
                          // just disabled for these two computed columns; it stays fully
                          // enabled for Target and every raw stage column.
                          const columnBreakdownEnabled = isAdminOrManager && !isCalculatedStage(stage.name);
                          const isOpenForThisCell = columnBreakdownEnabled &&
                            columnHoverBox?.columnKey === stage.name && columnHoverBox?.courseId === course.id && columnHoverBox?.branchId === teamSelectedLocation;
                          const handleCellTap = (e) => {
                            if (isOpenForThisCell) hideColumnHoverBox();
                            else showColumnHoverBox(e, stage.name, course.id, course.name, teamSelectedLocation);
                          };
                          return (
                            <td
                              key={stage.name}
                              style={{ ...stageColMobileStyle, textAlign: 'center' }}
                              onMouseEnter={(columnBreakdownEnabled && !isMobile) ? (e => showColumnHoverBox(e, stage.name, course.id, course.name, teamSelectedLocation)) : undefined}
                              onMouseLeave={(columnBreakdownEnabled && !isMobile) ? hideColumnHoverBox : undefined}
                              onClick={(columnBreakdownEnabled && isMobile) ? handleCellTap : undefined}
                            >
                              <span style={{
                                fontFamily: 'var(--mono)', fontWeight: 600, fontSize: 12,
                                color: stage.name === 'Variance'
                                  ? (calcValue === null ? 'var(--text3)'
                                    : calcValue < 0 ? 'var(--red)'
                                    : calcValue > 5 ? 'var(--amber)'
                                    : 'var(--green)')
                                  : 'var(--text)',
                              }}>
                                {display}
                              </span>
                            </td>
                          );
                        }

                        if (stage.name === 'Target') {
                          const targetEditable = editMode && appUser?.role === 'admin' && !!teamSelectedLocation && !isDisabledForViewedIntake;
                          const aggregateTarget = getCourseTarget(course.id);
                          // Per-person breakdown hover box: available for Team View's
                          // aggregate at BOTH a specific location and "All Locations" — a
                          // personal view still shows exactly one person's own number, so it
                          // never gets a breakdown. This is display-only and independent of
                          // targetEditable (which still requires a specific location) — the
                          // hover box's own render below groups by location under "All
                          // Locations" (columnHoverBox.branchId null) since the same person
                          // can hold separate targets at different locations.
                          const targetBreakdownEnabled = isAdminOrManager;

                          // Desktop: hover shows/hides the box, unchanged. Mobile has no
                          // hover, so a tap toggles it instead — tapping the SAME cell again
                          // while its box is open closes it (isOpenForThisCell), tapping any
                          // OTHER cell (or the mobile-only backdrop below) re-opens/closes as
                          // appropriate. Never wired into the targetEditable branch further
                          // down — a tap there is already spoken for (resolving/applying an
                          // edit), so on mobile the breakdown simply isn't available while
                          // editable, same precedence desktop's hover-only-when-not-editing
                          // already implies.
                          const isOpenForThisCell = targetBreakdownEnabled &&
                            columnHoverBox?.columnKey === 'Target' && columnHoverBox?.courseId === course.id && columnHoverBox?.branchId === teamSelectedLocation;
                          const handleTargetCellTap = (e) => {
                            if (isOpenForThisCell) hideColumnHoverBox();
                            else showColumnHoverBox(e, 'Target', course.id, course.name, teamSelectedLocation);
                          };

                          if (!targetEditable) {
                            return (
                              <td key={stage.name} style={stageColMobileStyle}>
                                <div
                                  style={{ textAlign: 'center' }}
                                  onMouseEnter={(targetBreakdownEnabled && !isMobile) ? (e => showColumnHoverBox(e, 'Target', course.id, course.name, teamSelectedLocation)) : undefined}
                                  onMouseLeave={(targetBreakdownEnabled && !isMobile) ? hideColumnHoverBox : undefined}
                                  onClick={(targetBreakdownEnabled && isMobile) ? handleTargetCellTap : undefined}
                                >
                                  <div style={{ fontFamily: 'var(--mono)', fontWeight: 700, fontSize: 13, color: '#166534' }}>
                                    {aggregateTarget || '-'}
                                  </div>
                                  {editMode && appUser?.role === 'admin' && !teamSelectedLocation && (
                                    <div style={{ fontSize: 9, color: 'var(--text3)', marginTop: 2 }}>
                                      Select a location to edit
                                    </div>
                                  )}
                                </div>
                              </td>
                            );
                          }

                          // Same person-aware pattern as Team View's Inquiry edit above:
                          // candidates = who's currently assigned to this course at this
                          // location; 0 → not interactive, 1 → edits directly, 2+ → picker
                          // modal (reveal-then-edit). targetCellKey mirrors inquiryCellKey's
                          // shape, keyed by courseId (Target rows are courseId-keyed, unlike
                          // Inquiry's courseName-keyed dxb-funnel payload).
                          const targetCellKey = `${course.id}#${teamSelectedLocation}`;
                          const targetCandidates = getTargetEditCandidates(course.id, teamSelectedLocation);
                          const targetNoCandidates = targetCandidates.length === 0;
                          const targetActiveEmail = activeTargetEdit?.key === targetCellKey ? activeTargetEdit.email : null;
                          const targetCellVal = targetActiveEmail
                            ? getPersonTarget(course.id, teamSelectedLocation, targetActiveEmail)
                            : aggregateTarget;
                          const handleTargetGroupBlur = (e) => {
                            if (!e.currentTarget.contains(e.relatedTarget)) {
                              setActiveTargetEdit(prev => (prev?.key === targetCellKey ? null : prev));
                            }
                          };
                          // No mobile onClick on this branch's own wrapper at all — its
                          // buttons/input already handle taps (resolving/applying an edit),
                          // and adding a cell-level tap-to-toggle-breakdown on top would fire
                          // alongside those, or race with them, for the same tap. Desktop
                          // hover is unaffected.
                          return (
                            <td key={stage.name} style={stageColMobileStyle}>
                              <div
                                // Mobile: the fixed 64px stage column (see stageColMobileStyle
                                // above) has no room for minus/input/plus side by side at
                                // their normal sizing, so the stepper stacks vertically —
                                // input on top, both buttons in a row underneath — instead of
                                // the column expanding to fit a horizontal row. Desktop is
                                // unchanged.
                                style={isMobile
                                  ? { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }
                                  : { display: 'flex', alignItems: 'center', justifyContent: 'center' }
                                }
                                onBlur={handleTargetGroupBlur}
                                onMouseEnter={(targetBreakdownEnabled && !targetActiveEmail && !isMobile) ? (e => showColumnHoverBox(e, 'Target', course.id, course.name, teamSelectedLocation)) : undefined}
                                onMouseLeave={(targetBreakdownEnabled && !targetActiveEmail && !isMobile) ? hideColumnHoverBox : undefined}
                              >
                                {isMobile ? (
                                  <>
                                    <input
                                      className="entry-input"
                                      type="number"
                                      min="0"
                                      value={targetCellVal || ''}
                                      placeholder="0"
                                      onChange={e => applyTargetTyped(course.id, course.name, teamSelectedLocation, parseInt(e.target.value) || 0)}
                                      readOnly={targetNoCandidates}
                                      disabled={targetNoCandidates}
                                      style={{ width: 30, fontSize: 11, padding: '4px 2px', borderRadius: 4, textAlign: 'center', cursor: targetNoCandidates ? 'default' : undefined, background: targetNoCandidates ? 'var(--surface2)' : undefined }}
                                    />
                                    <div style={{ display: 'flex', gap: 2 }}>
                                      <button
                                        onClick={() => applyTargetStep(course.id, course.name, teamSelectedLocation, -1)}
                                        style={{ width: 18, height: 20, background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 4, cursor: 'pointer', fontSize: 12, color: '#166534', display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1, userSelect: 'none', flexShrink: 0, opacity: (targetCellVal === 0 || targetNoCandidates) ? 0.4 : 1, pointerEvents: (targetCellVal === 0 || targetNoCandidates) ? 'none' : 'auto' }}
                                      >−</button>
                                      <button
                                        onClick={() => applyTargetStep(course.id, course.name, teamSelectedLocation, 1)}
                                        style={{ width: 18, height: 20, background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 4, cursor: 'pointer', fontSize: 12, color: '#166534', display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1, userSelect: 'none', flexShrink: 0, opacity: targetNoCandidates ? 0.5 : 1, pointerEvents: targetNoCandidates ? 'none' : 'auto' }}
                                      >+</button>
                                    </div>
                                  </>
                                ) : (
                                  <>
                                    <button
                                      onClick={() => applyTargetStep(course.id, course.name, teamSelectedLocation, -1)}
                                      style={{ width: 24, height: 28, background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: '4px 0 0 4px', cursor: 'pointer', fontSize: 14, color: '#166534', display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1, userSelect: 'none', opacity: (targetCellVal === 0 || targetNoCandidates) ? 0.4 : 1, pointerEvents: (targetCellVal === 0 || targetNoCandidates) ? 'none' : 'auto' }}
                                      onMouseEnter={e => { e.currentTarget.style.background = 'var(--border)'; }}
                                      onMouseLeave={e => { e.currentTarget.style.background = 'var(--surface2)'; }}
                                    >−</button>
                                    <input
                                      className="entry-input"
                                      type="number"
                                      min="0"
                                      value={targetCellVal || ''}
                                      placeholder="0"
                                      onChange={e => applyTargetTyped(course.id, course.name, teamSelectedLocation, parseInt(e.target.value) || 0)}
                                      readOnly={targetNoCandidates}
                                      disabled={targetNoCandidates}
                                      style={{ width: 44, borderRadius: 0, borderLeft: 'none', borderRight: 'none', textAlign: 'center', cursor: targetNoCandidates ? 'default' : undefined, background: targetNoCandidates ? 'var(--surface2)' : undefined }}
                                    />
                                    <button
                                      onClick={() => applyTargetStep(course.id, course.name, teamSelectedLocation, 1)}
                                      style={{ width: 24, height: 28, background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: '0 4px 4px 0', cursor: 'pointer', fontSize: 14, color: '#166534', display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1, userSelect: 'none', opacity: targetNoCandidates ? 0.5 : 1, pointerEvents: targetNoCandidates ? 'none' : 'auto' }}
                                      onMouseEnter={e => { e.currentTarget.style.background = 'var(--border)'; }}
                                      onMouseLeave={e => { e.currentTarget.style.background = 'var(--surface2)'; }}
                                    >+</button>
                                  </>
                                )}
                              </div>
                              {targetNoCandidates && (
                                <div style={{ fontSize: 9, color: 'var(--text3)', marginTop: 2, textAlign: 'center' }}>
                                  No one assigned here
                                </div>
                              )}
                              {targetActiveEmail && (
                                <div style={{ fontSize: 9, color: 'var(--accent)', marginTop: 2, textAlign: 'center' }}>
                                  Editing {teamUsers.find(u => u.email === targetActiveEmail)?.name || targetActiveEmail}
                                </div>
                              )}
                            </td>
                          );
                        }

                        if (isAdminOrManager) {
                          // Same rule as Target: direct Inquiry editing requires one specific
                          // location selected, not "All Locations" — a save has to know which
                          // location's branchId to scope to (see handleInput/triggerSave).
                          if (editMode && stage.name === 'Inquiry' && !!teamSelectedLocation) {
                            // fall through to normal stepper rendering below
                          } else {
                            // Same read-only per-person breakdown as Target/Forecast/
                            // Variance above — this branch is already exclusive to
                            // isAdminOrManager (Team Entry's aggregate view), so no extra
                            // enable-gate is needed here, just the desktop-hover/mobile-tap
                            // split. Never wired into the Inquiry-edit stepper branch this
                            // falls through to above — same precedence as Target's own
                            // editable branch not getting a tap trigger, so an active edit
                            // never fights a breakdown tap for the same gesture.
                            const isOpenForThisCell = columnHoverBox?.columnKey === stage.name &&
                              columnHoverBox?.courseId === course.id && columnHoverBox?.branchId === teamSelectedLocation;
                            const handleCellTap = (e) => {
                              if (isOpenForThisCell) hideColumnHoverBox();
                              else showColumnHoverBox(e, stage.name, course.id, course.name, teamSelectedLocation);
                            };
                            return (
                              <td
                                key={stage.name}
                                style={{ ...stageColMobileStyle, textAlign: 'center' }}
                                onMouseEnter={!isMobile ? (e => showColumnHoverBox(e, stage.name, course.id, course.name, teamSelectedLocation)) : undefined}
                                onMouseLeave={!isMobile ? hideColumnHoverBox : undefined}
                                onClick={isMobile ? handleCellTap : undefined}
                              >
                                <span style={{ fontFamily: 'var(--mono)', fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>
                                  {val || '-'}
                                </span>
                                {editMode && stage.name === 'Inquiry' && !teamSelectedLocation && (
                                  <div style={{ fontSize: 9, color: 'var(--text3)', marginTop: 2 }}>
                                    Select a location to edit
                                  </div>
                                )}
                              </td>
                            );
                          }
                        }

                        // Only Team Entry's location-scoped Inquiry edit (isAdminOrManager &&
                        // editMode && teamSelectedLocation — guaranteed true here whenever
                        // isAdminOrManager is true, since the isAdminOrManager block above already
                        // returned early otherwise) may decrease Inquiry. Everywhere else reaching
                        // this shared render — a plain user's own entry, OR an admin/manager's own
                        // entry via "My User View" — is increase-only. This is keyed off
                        // isAdminOrManager (the EFFECTIVE role, derived from the possibly
                        // viewMode-overridden appUser prop), NOT realRole/editMode directly: realRole
                        // stays 'admin' even in My User View, and editMode is local state that
                        // persists across the My User View toggle (EntryPage doesn't remount when
                        // viewMode changes) — checking realRole/editMode here would incorrectly leave
                        // an admin's own Inquiry decreasable/typeable in My User View if they'd left
                        // Team Entry's Edit Mode on beforehand.
                        // When true, the minus button is omitted entirely (not just disabled) — a
                        // grayed-out button with no visible reason invites confusion for a BD rep;
                        // just showing +/value without it reads as "this number only goes up" on its own.
                        const inquiryIncreaseOnly = isInquiry && !isAdminOrManager;
                        // Reaching this shared render with isAdminOrManager true only ever
                        // happens for the Inquiry stage, in edit mode, with a specific location
                        // selected (see the gate above) — so isAdminOrManager alone identifies
                        // Team View's person-aware Inquiry edit here.
                        const isTeamInquiryEdit = isAdminOrManager;
                        const inquiryCellKey = `${course.name}#${teamSelectedLocation}`;
                        const inquiryCandidates = isTeamInquiryEdit ? getInquiryEditCandidates(course.name, teamSelectedLocation) : [];
                        const inquiryNoCandidates = isTeamInquiryEdit && inquiryCandidates.length === 0;
                        const inquiryLocked = inquiryIncreaseOnly || inquiryNoCandidates || isDisabledForViewedIntake;
                        // While THIS specific cell is the one actively being edited (see
                        // activeInquiryEdit above), show and edit that person's own real
                        // number instead of the combined aggregate; every other cell — and
                        // this one too, once the admin navigates away — keeps showing val
                        // (the aggregate), exactly like normal Team Entry viewing.
                        const inquiryActiveEmail = isTeamInquiryEdit && activeInquiryEdit?.key === inquiryCellKey ? activeInquiryEdit.email : null;
                        const cellVal = inquiryActiveEmail
                          ? (teamRawData[inquiryActiveEmail]?.payload?.[course.name]?.[teamSelectedLocation]?.['Inquiry'] || 0)
                          : val;
                        const handleMinus = () => {
                          if (isTeamInquiryEdit) applyInquiryStep(course.name, teamSelectedLocation, -1);
                          else handleInput(course.name, stage.name, val - 1);
                        };
                        const handlePlus = () => {
                          if (isTeamInquiryEdit) applyInquiryStep(course.name, teamSelectedLocation, 1);
                          else handleInput(course.name, stage.name, val + 1);
                        };
                        const handleTyped = (raw) => {
                          if (isTeamInquiryEdit) applyInquiryTyped(course.name, teamSelectedLocation, parseInt(raw) || 0);
                          else handleInput(course.name, stage.name, raw);
                        };
                        // Leaving this cell's stepper/input group entirely (not just moving
                        // focus between the minus button, input, and plus button, which are
                        // all inside this same wrapper) reverts it to aggregate view.
                        const handleGroupBlur = isTeamInquiryEdit ? (e) => {
                          if (!e.currentTarget.contains(e.relatedTarget)) {
                            setActiveInquiryEdit(prev => (prev?.key === inquiryCellKey ? null : prev));
                          }
                        } : undefined;
                        // Mobile: the fixed 64px stage column (stageColMobileStyle) has no
                        // room for minus/input/plus side by side at any size that stays
                        // usable, so the stepper stacks vertically instead — input on top,
                        // both buttons in a row underneath — mirroring the same restructure
                        // applied to the Target stepper above. Desktop keeps the original
                        // horizontal minus-input-plus row untouched.
                        const stepperInput = (
                          <input
                            className="entry-input"
                            type="number"
                            min="0"
                            value={cellVal || ''}
                            placeholder="0"
                            onChange={e => handleTyped(e.target.value)}
                            readOnly={inquiryLocked}
                            disabled={inquiryLocked}
                            style={isMobile
                              ? { width: 30, fontSize: 11, padding: '5px 2px', borderRadius: 4, textAlign: 'center', cursor: inquiryLocked ? 'default' : undefined, background: inquiryLocked ? 'var(--surface2)' : undefined }
                              : { width: 44, borderRadius: inquiryIncreaseOnly ? '4px 0 0 4px' : 0, borderLeft: inquiryIncreaseOnly ? undefined : 'none', borderRight: 'none', textAlign: 'center', cursor: inquiryLocked ? 'default' : undefined, background: inquiryLocked ? 'var(--surface2)' : undefined, opacity: inquiryIncreaseOnly ? 1 : undefined }
                            }
                          />
                        );
                        const minusButton = !inquiryIncreaseOnly && (
                          <button
                            onClick={handleMinus}
                            style={isMobile
                              ? { width: 18, height: 20, background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 4, cursor: 'pointer', fontSize: 12, color: 'var(--text2)', display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1, userSelect: 'none', flexShrink: 0, opacity: (cellVal === 0 || inactive || inquiryNoCandidates) ? 0.4 : 1, pointerEvents: (cellVal === 0 || inactive || inquiryNoCandidates) ? 'none' : 'auto' }
                              : { width: 24, height: 28, background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: '4px 0 0 4px', cursor: 'pointer', fontSize: 14, color: 'var(--text2)', display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1, userSelect: 'none', opacity: (cellVal === 0 || inactive || inquiryNoCandidates) ? 0.4 : 1, pointerEvents: (cellVal === 0 || inactive || inquiryNoCandidates) ? 'none' : 'auto' }
                            }
                            onMouseEnter={e => { e.currentTarget.style.background = 'var(--border)'; }}
                            onMouseLeave={e => { e.currentTarget.style.background = 'var(--surface2)'; }}
                          >−</button>
                        );
                        const plusButton = (
                          <button
                            onClick={handlePlus}
                            style={isMobile
                              ? { width: 18, height: 20, background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 4, cursor: 'pointer', fontSize: 12, color: 'var(--text2)', display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1, userSelect: 'none', flexShrink: 0, opacity: (inactive || inquiryNoCandidates) ? 0.5 : 1, pointerEvents: (inactive || inquiryNoCandidates) ? 'none' : 'auto' }
                              : { width: 24, height: 28, background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: '0 4px 4px 0', cursor: 'pointer', fontSize: 14, color: 'var(--text2)', display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1, userSelect: 'none', opacity: (inactive || inquiryNoCandidates) ? 0.5 : 1, pointerEvents: (inactive || inquiryNoCandidates) ? 'none' : 'auto' }
                            }
                            onMouseEnter={e => { e.currentTarget.style.background = 'var(--border)'; }}
                            onMouseLeave={e => { e.currentTarget.style.background = 'var(--surface2)'; }}
                          >+</button>
                        );
                        return (
                          <td key={stage.name} style={stageColMobileStyle}>
                            <div
                              style={isMobile
                                ? { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }
                                : { display: 'flex', alignItems: 'center', justifyContent: 'center' }
                              }
                              onBlur={handleGroupBlur}
                            >
                              {isMobile ? (
                                <>
                                  {stepperInput}
                                  <div style={{ display: 'flex', gap: 2 }}>
                                    {minusButton}
                                    {plusButton}
                                  </div>
                                </>
                              ) : (
                                <>
                                  {minusButton}
                                  {stepperInput}
                                  {plusButton}
                                </>
                              )}
                            </div>
                            {inquiryNoCandidates && (
                              <div style={{ fontSize: 9, color: 'var(--text3)', marginTop: 2, textAlign: 'center' }}>
                                No one assigned or has data here
                              </div>
                            )}
                            {inquiryActiveEmail && (
                              <div style={{ fontSize: 9, color: 'var(--accent)', marginTop: 2, textAlign: 'center' }}>
                                Editing {teamUsers.find(u => u.email === inquiryActiveEmail)?.name || inquiryActiveEmail}
                              </div>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                  })}
                  {editMode && (
                    <tr>
                      <td colSpan={visibleStages.length + 2} style={{ padding: '6px 16px' }}>
                        {addingCoursePillar === pillar ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <input
                              className="form-input"
                              style={{ width: 200, fontSize: 12, padding: '4px 8px' }}
                              value={newCourseName}
                              onChange={e => setNewCourseName(e.target.value)}
                              onKeyDown={e => {
                                if (e.key === 'Enter') handleAddCourse(pillar);
                                if (e.key === 'Escape') { setAddingCoursePillar(null); setNewCourseName(''); }
                              }}
                              autoFocus
                              placeholder="Program name..."
                            />
                            <button className="btn btn-primary btn-sm" onClick={() => handleAddCourse(pillar)}>Add</button>
                            <button className="btn btn-secondary btn-sm" onClick={() => { setAddingCoursePillar(null); setNewCourseName(''); }}>Cancel</button>
                          </div>
                        ) : (
                          <button
                            disabled={!!teamSelectedLocation}
                            title={teamSelectedLocation ? 'Switch to All Locations to add, rename, or delete programs' : undefined}
                            style={{ background: 'none', border: 'none', cursor: teamSelectedLocation ? 'not-allowed' : 'pointer', color: 'var(--text3)', fontSize: 12, fontWeight: 600, padding: '2px 0', display: 'flex', alignItems: 'center', gap: 4, fontFamily: 'var(--font)', opacity: teamSelectedLocation ? 0.4 : 1 }}
                            onMouseEnter={e => { if (!teamSelectedLocation) { e.currentTarget.style.color = 'var(--accent)'; } }}
                            onMouseLeave={e => { e.currentTarget.style.color = 'var(--text3)'; }}
                            onClick={() => { setAddingCoursePillar(pillar); setNewCourseName(''); }}
                          >+ Add Program</button>
                        )}
                      </td>
                    </tr>
                  )}
                  <tr>
                    <td style={{
                      textAlign: 'left', fontWeight: 700, fontSize: 12,
                      color: 'var(--text2)', paddingLeft: 16,
                      background: 'var(--surface2)', borderTop: '2px solid var(--border2)',
                      ...(isMobile ? { position: 'sticky', left: 0, zIndex: 1 } : {}),
                    }}>
                      Total
                    </td>
                    {visibleStages.map(stage => {
                      const totalTdBase = {
                        ...stageColMobileStyle,
                        background: 'var(--surface2)', borderTop: '2px solid var(--border2)',
                        fontFamily: 'var(--mono)', fontWeight: 700, fontSize: 12,
                        textAlign: 'center',
                      };
                      if (stage.name === 'Forecast') {
                        const activeCourses = (coursesByPillar[pillar] || []).filter(c => c.active !== false);
                        const total = activeCourses.reduce((a, c) => a + calcForecast(getCourseStageMap(c.name)), 0);
                        return <td key={stage.name} style={{ ...totalTdBase, color: 'var(--text)' }}>{total}</td>;
                      }
                      if (stage.name === 'Variance') {
                        const activeCourses = (coursesByPillar[pillar] || []).filter(c => c.active !== false);
                        const totalInquiry = activeCourses.reduce((a, c) => a + (getCourseStageMap(c.name)['Inquiry'] || 0), 0);
                        const pv = totalInquiry === 0 ? null : (() => {
                          const totalStages = activeCourses.reduce((a, c) => {
                            const d = getCourseStageMap(c.name);
                            return a + (d['Lead (Contacted)'] || 0) + (d['Lead Connected'] || 0) +
                              (d['Prospect'] || 0) + (d['Hot Prospect'] || 0) +
                              (d['Application Sent'] || 0) + (d['Application Received'] || 0) +
                              (d['Approved'] || 0) + (d['Enrolled'] || 0) + (d['Removed'] || 0);
                          }, 0);
                          return totalInquiry - totalStages;
                        })();
                        const pvColor = pv === null ? 'var(--text3)'
                          : pv < 0 ? 'var(--red)'
                          : pv > 5 ? 'var(--amber)'
                          : 'var(--green)';
                        return <td key={stage.name} style={{ ...totalTdBase, color: pvColor }}>{pv === null ? '-' : `${pv}`}</td>;
                      }
                      if (stage.name === 'Target') {
                        return <td key={stage.name} style={{ ...totalTdBase, color: '#166534' }}>{pillarTargetTotal(pillar) || '-'}</td>;
                      }
                      return (
                        <td key={stage.name} style={{ ...totalTdBase, color: 'var(--text)' }}>
                          {pillarTotal(pillar, stage.name)}
                        </td>
                      );
                    })}
                  </tr>
                </React.Fragment>
                );
              })}
              <tr>
                <td style={{
                  textAlign: 'left', fontWeight: 800, fontSize: 12,
                  color: 'white', paddingLeft: 16, background: '#0f172a',
                  ...(isMobile ? { position: 'sticky', left: 0, zIndex: 1 } : {}),
                }}>
                  Grand Total
                </td>
                {visibleStages.map(stage => {
                  const grandTdStyle = {
                    ...stageColMobileStyle,
                    background: '#0f172a',
                    fontFamily: 'var(--mono)', fontWeight: 800, fontSize: 12,
                    color: 'white', textAlign: 'center',
                  };
                  if (stage.name === 'Forecast') {
                    const total = PILLAR_LIST.reduce((a, p) =>
                      a + (coursesByPillar[p] || []).filter(c => c.active !== false)
                        .reduce((b, c) => b + calcForecast(getCourseStageMap(c.name)), 0), 0);
                    return <td key={stage.name} style={grandTdStyle}>{total}</td>;
                  }
                  if (stage.name === 'Variance') {
                    const allCourses = PILLAR_LIST.flatMap(p => (coursesByPillar[p] || []).filter(c => c.active !== false));
                    const totalInquiry = allCourses.reduce((a, c) => a + (getCourseStageMap(c.name)['Inquiry'] || 0), 0);
                    const gv = totalInquiry === 0 ? null : (() => {
                      const totalStages = allCourses.reduce((a, c) => {
                        const d = getCourseStageMap(c.name);
                        return a + (d['Lead (Contacted)'] || 0) + (d['Lead Connected'] || 0) +
                          (d['Prospect'] || 0) + (d['Hot Prospect'] || 0) +
                          (d['Application Sent'] || 0) + (d['Application Received'] || 0) +
                          (d['Approved'] || 0) + (d['Enrolled'] || 0) + (d['Removed'] || 0);
                      }, 0);
                      return totalInquiry - totalStages;
                    })();
                    return <td key={stage.name} style={grandTdStyle}>{gv === null ? '-' : `${gv}`}</td>;
                  }
                  if (stage.name === 'Target') {
                    return <td key={stage.name} style={{ ...grandTdStyle, color: '#4ade80' }}>{grandTargetTotal() || '-'}</td>;
                  }
                  return (
                    <td key={stage.name} style={grandTdStyle}>{grandTotal(stage.name)}</td>
                  );
                })}
              </tr>
            </tbody>
          </table>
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
                onClick={() => { onTeamLocationFilter(null); setLocationModalOpen(false); }}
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
                  onClick={() => { onTeamLocationFilter(b.id); setLocationModalOpen(false); }}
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
      {/* Disable program (All Locations) — intake picker, same pattern as AdminPage.jsx's
          Course Availability disable modal */}
      {disableModal && (
        <div className="modal-overlay" onClick={e => e.target === e.currentTarget && setDisableModal(null)}>
          <div className="modal">
            <div className="modal-header">
              <span className="modal-title">Disable {disableModal.courseName}</span>
              <button className="btn btn-icon btn-secondary" onClick={() => setDisableModal(null)}>✕</button>
            </div>
            <div className="modal-body">
              <div style={{ fontSize: 13, color: 'var(--text2)', marginBottom: 14 }}>
                From which intake should {disableModal.courseName} become unavailable?
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Intake</label>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {['Feb', 'Jun', 'Oct'].map(m => (
                    <button
                      key={m}
                      onClick={() => setDisableModal(d => ({ ...d, month: m }))}
                      style={{
                        padding: '4px 12px',
                        fontSize: 11,
                        fontWeight: 600,
                        fontFamily: 'var(--font)',
                        borderRadius: 100,
                        border: disableModal.month === m ? 'none' : '1px solid var(--border2)',
                        background: disableModal.month === m ? 'var(--accent)' : 'transparent',
                        color: disableModal.month === m ? '#fff' : 'var(--text2)',
                        cursor: 'pointer',
                        transition: 'all 0.15s',
                      }}
                    >
                      {m}
                    </button>
                  ))}
                  <select
                    className="form-select"
                    style={{ width: 90 }}
                    value={disableModal.year}
                    onChange={e => setDisableModal(d => ({ ...d, year: Number(e.target.value) }))}
                  >
                    {(() => {
                      const CY = new Date().getFullYear();
                      const opts = [];
                      for (let y = 2026; y <= CY + 1; y++) opts.push(y);
                      return opts.map(y => <option key={y} value={y}>{y}</option>);
                    })()}
                  </select>
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setDisableModal(null)}>Cancel</button>
              <button className="btn btn-primary" onClick={confirmDisableCourse}>Confirm</button>
            </div>
          </div>
        </div>
      )}
      {inquiryPersonModal && (
        <div className="modal-overlay" onClick={e => e.target === e.currentTarget && setInquiryPersonModal(null)}>
          <div className="modal" style={{ maxWidth: 340 }}>
            <div className="modal-header">
              <span className="modal-title">Who does this edit apply to?</span>
              <button className="btn btn-icon btn-secondary" onClick={() => setInquiryPersonModal(null)}>✕</button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ fontSize: 12, color: 'var(--text2)', marginBottom: 4 }}>
                {inquiryPersonModal.courseName} - multiple people have data at this location
              </div>
              {inquiryPersonModal.candidates.map(c => (
                <button
                  key={c.email}
                  onClick={() => { inquiryPersonModal.resolve(c.email); setInquiryPersonModal(null); }}
                  style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    width: '100%', textAlign: 'left', padding: '10px 12px', borderRadius: 8,
                    border: 'none', cursor: 'pointer', fontSize: 13, fontFamily: 'var(--font)',
                    background: 'transparent', color: 'var(--text)',
                  }}
                  onMouseEnter={e => { e.currentTarget.style.background = 'var(--accent-lt)'; }}
                  onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; }}
                >
                  {c.name}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      {targetPersonModal && (
        <div className="modal-overlay" onClick={e => e.target === e.currentTarget && setTargetPersonModal(null)}>
          <div className="modal" style={{ maxWidth: 340 }}>
            <div className="modal-header">
              <span className="modal-title">Who does this target apply to?</span>
              <button className="btn btn-icon btn-secondary" onClick={() => setTargetPersonModal(null)}>✕</button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ fontSize: 12, color: 'var(--text2)', marginBottom: 4 }}>
                {targetPersonModal.courseName} - multiple people are assigned to this course at this location
              </div>
              {targetPersonModal.candidates.map(c => (
                <button
                  key={c.email}
                  onClick={() => { targetPersonModal.resolve(c.email); setTargetPersonModal(null); }}
                  style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    width: '100%', textAlign: 'left', padding: '10px 12px', borderRadius: 8,
                    border: 'none', cursor: 'pointer', fontSize: 13, fontFamily: 'var(--font)',
                    background: 'transparent', color: 'var(--text)',
                  }}
                  onMouseEnter={e => { e.currentTarget.style.background = 'var(--accent-lt)'; }}
                  onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; }}
                >
                  {c.name}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      {columnHoverBox && (() => {
        // columnHoverBox.branchId is set to whatever teamSelectedLocation was at hover/tap
        // time (see showColumnHoverBox) — null means "All Locations" was active, which needs
        // the grouped-by-location shape since the same person can hold separate numbers at
        // different locations; a specific location keeps the original flat per-person list.
        // Generalized from a Target-only version — getColumnContributors/
        // getAllLocationsColumnContributors dispatch on columnHoverBox.columnKey to fetch
        // the right value per person (target row, raw stage value, or a per-person
        // Forecast/Variance computation), everything else below (card styling, backdrop,
        // per-contributor dot, sort-by-value) is identical for every column.
        const isAllLocations = !columnHoverBox.branchId;
        const flatContributors = isAllLocations
          ? []
          : getColumnContributors(columnHoverBox.columnKey, columnHoverBox.courseId, columnHoverBox.courseName, columnHoverBox.branchId)
              .filter(c => (c.value || 0) > 0)
              .sort((a, b) => b.value - a.value);
        const groups = isAllLocations
          ? getAllLocationsColumnContributors(columnHoverBox.columnKey, columnHoverBox.courseId, columnHoverBox.courseName)
          : [];
        const isEmpty = isAllLocations ? groups.length === 0 : flatContributors.length === 0;
        // Target keeps its own dedicated dark-green value color (matching Target's column
        // header color elsewhere in this table); every other column reuses that stage's own
        // accent color the same way its header does, via stageColorByName — Variance has no
        // single stage color of its own, so it falls back to the neutral text color rather
        // than borrowing one.
        const valueColor = columnHoverBox.columnKey === 'Target' ? '#166534'
          : columnHoverBox.columnKey === 'Variance' ? 'var(--text)'
          : stageColorByName(columnHoverBox.columnKey, stages);
        const emptyText = columnHoverBox.columnKey === 'Target' ? 'No targets set' : 'No data';
        return (
          <>
            {/* Mobile only: an invisible full-viewport backdrop, same pattern as
                ProgressionReportPage.jsx's program-picker popover backdrop — tapping
                anywhere outside the box (including re-tapping the same cell, which sits
                underneath this backdrop once it's rendered) closes it. Desktop has no
                backdrop at all; mouseleave already handles dismissal there. */}
            {isMobile && (
              <div onClick={hideColumnHoverBox} style={{ position: 'fixed', inset: 0, zIndex: 49 }} />
            )}
            {/* Same card recipe (background/border/radius/shadow) as
                ProgressionReportPage.jsx's program-picker popover, plus per-contributor
                colored dots borrowed from that file's chart legend styling.
                pointerEvents:'none' — this is a pure display box, never itself a click
                target; dismissal is via the cell's own mouseleave (desktop) or the backdrop
                above (mobile), never the box itself. */}
            <div style={{
            position: 'fixed', top: columnHoverBox.top,
            // openLeft anchors via CSS `right` instead of computing `left` from an assumed
            // card width — see the width-estimate bug documented on showColumnHoverBox above;
            // `right` positioning lets the browser snug the card's right edge to the cell's
            // right edge exactly, regardless of how wide the card actually renders.
            ...(columnHoverBox.openLeft ? { right: columnHoverBox.right } : { left: columnHoverBox.left }),
            background: 'var(--surface)', border: '1px solid var(--border2)', borderRadius: 8,
            boxShadow: '0 4px 16px rgba(0,0,0,0.12)', padding: 12, minWidth: 180, maxWidth: 260,
            zIndex: 50, pointerEvents: 'none',
          }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)', marginBottom: 6 }}>
              {columnHoverBox.courseName}
            </div>
            {isEmpty ? (
              <div style={{ fontSize: 12, color: 'var(--text3)' }}>{emptyText}</div>
            ) : isAllLocations ? (
              groups.map((group, i) => (
                <div key={group.branchId} style={{ marginTop: i === 0 ? 0 : 8 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 2 }}>
                    {group.locationName}
                  </div>
                  {group.contributors.sort((a, b) => b.value - a.value).map(c => (
                    <div key={c.email} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text2)', padding: '2px 0' }}>
                      <span style={{ width: 8, height: 8, borderRadius: 2, background: avatarColor(c.name), flexShrink: 0, display: 'inline-block' }} />
                      <span style={{ flex: 1 }}>{c.name}</span>
                      <span style={{ fontWeight: 700, color: valueColor }}>{c.value}</span>
                    </div>
                  ))}
                </div>
              ))
            ) : (
              flatContributors.map(c => (
                <div key={c.email} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text2)', padding: '2px 0' }}>
                  <span style={{ width: 8, height: 8, borderRadius: 2, background: avatarColor(c.name), flexShrink: 0, display: 'inline-block' }} />
                  <span style={{ flex: 1 }}>{c.name}</span>
                  <span style={{ fontWeight: 700, color: valueColor }}>{c.value}</span>
                </div>
              ))
            )}
            </div>
          </>
        );
      })()}
      {confirmModal && (
        <div className="modal-overlay" onClick={() => setConfirmModal(null)}>
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 380 }}>
            <div className="modal-header">
              <span className="modal-title">Confirm</span>
              <button className="btn btn-icon btn-secondary" onClick={() => setConfirmModal(null)}>✕</button>
            </div>
            <div className="modal-body">
              <p style={{ fontSize: 13, color: 'var(--text2)', margin: 0 }}>{confirmModal.message}</p>
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setConfirmModal(null)}>Cancel</button>
              <button className="btn btn-danger" onClick={() => { confirmModal.onConfirm(); setConfirmModal(null); }}>Delete</button>
            </div>
          </div>
        </div>
      )}

      {promptModal && (
        <div className="modal-overlay" onClick={() => setPromptModal(null)}>
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 380 }}>
            <div className="modal-header">
              <span className="modal-title">Add Stage</span>
              <button className="btn btn-icon btn-secondary" onClick={() => setPromptModal(null)}>✕</button>
            </div>
            <div className="modal-body">
              <label className="form-label">{promptModal.message}</label>
              <input
                className="form-input"
                value={promptInput}
                onChange={e => setPromptInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && promptInput.trim()) {
                    promptModal.onConfirm(promptInput.trim());
                    setPromptModal(null);
                    setPromptInput('');
                  }
                }}
                autoFocus
                placeholder="e.g. Negotiation"
              />
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setPromptModal(null)}>Cancel</button>
              <button className="btn btn-primary" onClick={() => {
                if (promptInput.trim()) {
                  promptModal.onConfirm(promptInput.trim());
                  setPromptModal(null);
                  setPromptInput('');
                }
              }}>Add</button>
            </div>
          </div>
        </div>
      )}

      {stageModal && (() => {
        const currentStage = stages.find(s => s.name === stageModal.name);
        return (
          <div className="modal-overlay" onClick={() => { setStageModal(null); setStageDeleteConfirm(false); }}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 400 }}>
              <div className="modal-header">
                <span className="modal-title">Edit Stage</span>
                <button className="btn btn-icon btn-secondary" onClick={() => { setStageModal(null); setStageDeleteConfirm(false); }}>✕</button>
              </div>
              {stageDeleteConfirm ? (
                <>
                  <div className="modal-body">
                    <p style={{ fontSize: 13, color: 'var(--text2)', margin: 0 }}>
                      Are you sure you want to delete &ldquo;{stageModal.name}&rdquo;? This cannot be undone.
                    </p>
                  </div>
                  <div className="modal-footer">
                    <button className="btn btn-secondary" onClick={() => setStageDeleteConfirm(false)}>Cancel</button>
                    <button className="btn btn-danger" onClick={() => {
                      deleteStage(stageModal.name)
                        .then(() => refreshStages())
                        .catch(() => {});
                      setStageModal(null);
                      setStageDeleteConfirm(false);
                    }}>Confirm Delete</button>
                  </div>
                </>
              ) : (
                <>
                  <div className="modal-body">
                    <div className="form-group">
                      <label className="form-label">Stage Name</label>
                      <input
                        className="form-input"
                        value={stageModal.nameInput}
                        onChange={e => setStageModal(s => ({ ...s, nameInput: e.target.value }))}
                        onKeyDown={e => e.key === 'Enter' && handleStageSave()}
                        autoFocus
                      />
                    </div>
                  </div>
                  <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button className="btn btn-secondary btn-sm" onClick={() => {
                        updateStage(stageModal.name, { active: !currentStage?.active })
                          .then(() => refreshStages())
                          .catch(() => {});
                        setStageModal(null);
                      }}>
                        {currentStage?.active === false ? 'Show Stage' : 'Hide Stage'}
                      </button>
                      <button className="btn btn-danger btn-sm" onClick={() => setStageDeleteConfirm(true)}>
                        Delete Stage
                      </button>
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button className="btn btn-secondary" onClick={() => setStageModal(null)}>Cancel</button>
                      <button className="btn btn-primary" onClick={handleStageSave}>Save</button>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        );
      })()}
    </>
  );
}
