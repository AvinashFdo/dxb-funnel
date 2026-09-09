import { useState, useEffect, useRef, useMemo } from 'react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import jsPDF from 'jspdf';
import autoTable, { applyPlugin } from 'jspdf-autotable';
import html2canvas from 'html2canvas';

// autoTable(doc, options) (the functional API, used below) does NOT itself attach
// doc.autoTableText()/doc.autoTable() — those are only registered via this side-effect
// call, which the library's own CJS/UMD default-import path runs automatically but the
// ESM functional import does not. Verified directly: without this, doc.autoTableText is
// undefined; with it, every `new jsPDF()` instance gets it. Needed below to draw a
// cell's delta text in a different color from its main value on the very same line,
// using the library's own text-positioning math instead of reimplementing it by hand.
applyPlugin(jsPDF);
import { PILLAR_LIST, PILLAR_COLORS, stageColorByName } from '../constants';
import { getUsers, getSnapshots } from '../api';
import { useIsMobile } from '../hooks/useIsMobile';

// Matches the existing CSV export convention (DashboardPage.jsx/TeamPage.jsx/EntryPage.jsx
// all do `.replace(/\s+/g, '-')` and nothing else) — extended with a stripping pass for
// characters that convention never had to handle before, like the parentheses in
// "Overall Progress (All Programs)".
function sanitizeForFilename(str) {
  return (str || '')
    .replace(/\s+/g, '-')
    .replace(/[^\w-]/g, '');
}

// jspdf-autotable's Color type accepts [r,g,b] | number | string | false — an explicit
// RGB array is used rather than handing it a raw hex string, since that relies on
// jsPDF's own internal color-string parsing being reliable across versions, which
// isn't worth gambling on when a same-page precedent already exists: matches the exact
// bit-shift hex parsing TeamPage.jsx/DashboardPage.jsx's darkenColor() already uses.
function hexToRgb(hex) {
  if (!hex || !hex.startsWith('#')) return [0, 0, 0];
  const num = parseInt(hex.replace('#', ''), 16);
  return [(num >> 16) & 0xff, (num >> 8) & 0xff, num & 0xff];
}

// Matches var(--green)/var(--red) from index.css exactly — the same convention already
// used for the on-screen delta triangles.
const PDF_DELTA_UP_RGB = hexToRgb('#16a34a');
const PDF_DELTA_DOWN_RGB = hexToRgb('#dc2626');

// This table uses the 'grid' theme, whose default body textColor is grayscale 80 (see
// jspdf-autotable's getTheme('grid').table.textColor) — reused as-is so the manually
// drawn main value matches exactly what autoTable's own default drawing would have used.
const PDF_BODY_TEXT_COLOR = 80;

// Cell text is built as "value" or "value ( +N)"/"value (-N)" — DELTA_PATTERN just
// detects a delta is present; DELTA_SPLIT_PATTERN captures the value and the
// "(sign)(delta)" portion (with its own leading space) separately so they can be drawn
// in two different colors on the same line.
const DELTA_PATTERN = /\(([+-]\d+)\)$/;
const DELTA_SPLIT_PATTERN = /^(.*?)(\s*\(([+-]\d+)\))$/;

// Variance is a diagnostic delta (inquiry minus the rest of the funnel) that can go
// negative and isn't itself a pipeline "count" the way every other stage is — plotting
// it as a line alongside real counts would put it on a misleading shared y-axis and
// invite comparing it against Target/Enrolled as if it were the same kind of quantity.
// It stays text-only in the table (as it already is everywhere else in this app) and is
// excluded from the chart's line set.
const CHART_EXCLUDED_STAGES = ['Variance'];

// The 3 smaller trend charts added above the big "Overall Progress" chart — each is the
// exact same ProgressionChart component, just scoped to its own stage subset via a
// `names` filter against chartStages (which is already sorted by stage.order), so each
// mini chart's own legend/lines stay in stage.order sequence too, not the order listed here.
const MINI_CHART_STAGE_GROUPS = [
  { title: 'Inquiry Progression', names: ['Inquiry', 'Lead (Contacted)', 'Lead Connected'] },
  { title: 'Prospect Progression', names: ['Prospect', 'Hot Prospect', 'Application Sent'] },
  { title: 'Application Progression', names: ['Application Received', 'Approved', 'Enrolled', 'Forecast', 'Removed'] },
];

// Sums one stage's per-date value across every selected course, reusing each course's
// already-built buildStageSeries() output rather than recomputing anything. A date only
// becomes a real (non-null) point if AT LEAST ONE course has actual data that day; a
// course with no data that day contributes 0 to the sum rather than forcing a gap on its
// own. Only when every selected course is null that day does the combined point go null
// too, matching "gap only where none of the selected courses have data for that date".
function combineStageSeries(dates, courseSeriesData, stageName) {
  return dates.map((_, i) => {
    let anyData = false;
    let sum = 0;
    courseSeriesData.forEach(({ seriesByStage }) => {
      const v = seriesByStage[stageName][i].value;
      if (v !== null) { anyData = true; sum += v; }
    });
    return anyData ? sum : null;
  });
}

// Table rows need { date, value, delta } per cell, same as buildStageSeries() produces
// for a single course. Reuses combineStageSeries() for the actual summing (not a second
// implementation of it) and layers the identical delta-vs-previous-actual-data-point walk
// from buildStageSeries on top of the already-summed values.
function combineStageSeriesWithDelta(dates, courseSeriesData, stageName) {
  const values = combineStageSeries(dates, courseSeriesData, stageName);
  if (stageName === 'Target') {
    return dates.map((date, i) => ({ date, value: values[i], delta: null }));
  }
  let lastActual = null;
  return dates.map((date, i) => {
    const value = values[i];
    let delta = null;
    if (value !== null && lastActual !== null) delta = value - lastActual;
    if (value !== null) lastActual = value;
    return { date, value, delta };
  });
}

// Reshapes a stage->series map (or a plain stage->values array, for the combined case)
// into the [{ date, StageA: v, StageB: v, ... }] shape Recharts expects — pure
// restructuring of data already computed by buildStageSeries/combineStageSeries, no
// independent recalculation.
function toChartData(dates, valuesByStage) {
  return dates.map((date, i) => {
    const row = { date };
    Object.keys(valuesByStage).forEach(name => { row[name] = valuesByStage[name][i]; });
    return row;
  });
}

function ProgressionChart({ title, data, chartStages, stages, containerRef, isMobile, legendBelow = false }) {
  const [hiddenStages, setHiddenStages] = useState(() => new Set());

  const toggleStage = (name) => {
    setHiddenStages(prev => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name); else next.add(name);
      return next;
    });
  };

  // legendBelow forces the below-chart layout unconditionally (used by the 3 mini
  // charts, which never show a side legend at any width) — isMobile alone still forces
  // it too, so the original mobile-only behavior (the big chart's own, unaffected by
  // this prop) is preserved: legendBelow=false + isMobile=true still goes below.
  const showLegendBelow = legendBelow || isMobile;

  // A plain <Legend payload={...}> does NOT preserve the order given to it here —
  // verified in an isolated test harness that Recharts 3.10.1 re-sorts the legend
  // alphabetically (Application Received, Application Sent, Approved, Enrolled,
  // Forecast, Hot Prospect, Inquiry, ...) regardless of the payload/child order passed
  // in. A fully custom content renderer is what actually bypasses that and renders
  // chartStages (already sorted by stage.order) in the order given — confirmed by
  // re-running the same harness with this approach and reading the resulting DOM order.
  // The legend moves below the chart (a horizontal wrapping row) instead of beside it
  // (a vertical column) whenever showLegendBelow is true — see the container layout
  // below — so the <ul>/<li> layout direction and spacing follow that flag too. Only
  // layout/position changes here; chartStages is still rendered in the same stage.order
  // sequence either way (the whole point of this custom renderer over Recharts' own
  // <Legend>, per the comment above).
  const renderLegend = () => (
    <ul style={showLegendBelow
      ? { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '4px 14px' }
      : { listStyle: 'none', margin: 0, padding: 0 }
    }>
      {chartStages.map(s => {
        const color = s.name === 'Target' ? '#166534' : stageColorByName(s.name, stages);
        const isHidden = hiddenStages.has(s.name);
        return (
          <li
            key={s.name}
            onClick={() => toggleStage(s.name)}
            style={{
              display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer',
              padding: '3px 0', fontSize: 11,
              color: isHidden ? 'var(--text3)' : 'var(--text2)',
              textDecoration: isHidden ? 'line-through' : 'none',
            }}
          >
            <span style={{ width: 10, height: 10, borderRadius: 2, background: color, flexShrink: 0, opacity: isHidden ? 0.4 : 1, display: 'inline-block' }} />
            {s.name}
          </li>
        );
      })}
    </ul>
  );

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="card-header"><span className="card-title">{title}</span></div>
      <div className="card-body">
        {/* Legend lives OUTSIDE the LineChart entirely as a plain flex sibling, rather
            than as a Recharts-positioned sub-component reserved for via a large chart
            margin — the previous approach (margin.right: 150 + <Legend align="right">)
            left the plot+legend pair looking cramped on the left with dead space beyond
            them. A flex row with the chart at flex:1 and the legend as a fixed-width
            column immediately beside it fills the full card width predictably. */}
        <div ref={containerRef} style={{
          display: 'flex', flexDirection: showLegendBelow ? 'column' : 'row',
          gap: 16, alignItems: 'stretch', background: 'var(--surface)',
        }}>
          <div style={showLegendBelow
            // flex:1 (flex-basis:0 flex-grow:1) sizes this div along the CONTAINER's main
            // axis — width in the row layout below, but height once the container switches
            // to flexDirection:'column' (mobile, or a mini chart with legendBelow forced).
            // The container itself has no explicit height (auto, sized by its children), so
            // flex-grow has nothing real to grow into and flex-basis:0 collapses this div to
            // 0 height, hiding the chart entirely — the explicit height:420 alongside it does
            // NOT override flex-basis on the main axis. Confirmed directly by reading this
            // exact style object rather than assumed. Dropping flex:1 here (in favor of
            // width:100% + a fixed flexShrink:0, since column-mode default flex-shrink:1
            // could otherwise still squash it if a sibling ever demanded more room) keeps
            // height:420 as the real source of truth for this div's size in column mode,
            // independent of the legend now stacked below it.
            ? { width: '100%', height: 420, flexShrink: 0 }
            : { flex: 1, minWidth: 0, height: 420 }
          }>
            {/* initialDimension: verified in a test harness that ResponsiveContainer's
                ResizeObserver-based measurement can stall well past its normal first-fire
                delay when nested inside a flex item (unlike a plain block child) — this
                gives it an immediate fallback size so the chart isn't blank while waiting,
                and it still adopts the real measured width once that measurement lands. */}
            <ResponsiveContainer initialDimension={{ width: 520, height: 420 }}>
              {/* Left space before the plot area = margin.left + YAxis's own reserved
                  width (60 by default, even with the "Count" label sitting insideLeft
                  rather than adding to it) — on mobile's already-narrow card width, that
                  fixed ~80px was a proportionally large, mostly-empty gap. Tightened both
                  independently on mobile only; desktop keeps the original values. */}
              <LineChart data={data} margin={{ top: 8, right: 20, left: isMobile ? 0 : 20, bottom: 20 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis
                  dataKey="date"
                  tick={{ fontSize: 10, fill: 'var(--text3)' }}
                  minTickGap={24}
                  label={{ value: 'Date', position: 'insideBottom', offset: -5, fill: 'var(--text3)', fontSize: 11 }}
                />
                <YAxis
                  width={isMobile ? 36 : 60}
                  tick={{ fontSize: 10, fill: 'var(--text3)' }}
                  allowDecimals={false}
                  label={{ value: 'Count', angle: -90, position: 'insideLeft', fill: 'var(--text3)', fontSize: 11 }}
                />
                <Tooltip contentStyle={{ fontSize: 12, borderRadius: 8 }} />
                {chartStages.map(s => (
                  <Line
                    key={s.name}
                    type="monotone"
                    dataKey={s.name}
                    stroke={s.name === 'Target' ? '#166534' : stageColorByName(s.name, stages)}
                    strokeWidth={2}
                    dot={{ r: 2 }}
                    hide={hiddenStages.has(s.name)}
                    // Recharts' own default for connectNulls is false — a null point already
                    // breaks the line into separate segments rather than drawing through it
                    // as a false zero. Set explicitly so that intent isn't left implicit.
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
          <div style={showLegendBelow
            ? { width: '100%', flexShrink: 0, display: 'flex', alignItems: 'center' }
            : { width: 160, flexShrink: 0, display: 'flex', alignItems: 'center' }
          }>
            {renderLegend()}
          </div>
        </div>
      </div>
    </div>
  );
}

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

// Since the multi-location redesign, a snapshot's payload is nested per-location
// ({ courseName: { branchId: { stageName: value } } }) — copied as-is from dxb-funnel at
// capture time (see CLAUDE.md). This page shows one selected user's OWN progression;
// branchId null/omitted ("All Locations") sums across every location the user holds data
// for that day, consistent with "Overall Progress" already summing across every COURSE
// the user is assigned to; a specific branchId scopes to just that one location's numbers
// for the day, unsummed with any other location. Returns undefined (not {}) when the
// course (or, with a specific branchId, that location's own entry) was never touched that
// day — preserving the same "true gap" distinction the old flat-payload code got from
// `payload[courseName] === undefined`; collapsing straight to {} here instead would
// wrongly turn an untouched day into a touched-with-all-zeros one (e.g. Forecast/Variance
// flipping from a gap to a real 0).
function getCourseStageMap(payload, courseName, branchId) {
  const byBranch = payload?.[courseName];
  if (byBranch === undefined) return undefined;
  if (branchId) return byBranch[branchId];
  const merged = {};
  Object.values(byBranch).forEach(stageMap => {
    Object.entries(stageMap || {}).forEach(([stage, val]) => {
      merged[stage] = (merged[stage] || 0) + (val || 0);
    });
  });
  return merged;
}

// Builds one stage's value/delta across every date in range. Target is a constant
// (courses have no historical/dated target — only the current funnel-targets value),
// so it never participates in delta comparisons. For every other column, a date with
// no snapshot, or a snapshot where this course was never touched (at the given location,
// when one is selected), is treated as a true gap: delta lookback skips straight past it
// to the last date that had a real value.
function buildStageSeries(dates, snapshotsByDate, courseName, stageName, targetValue, branchId) {
  if (stageName === 'Target') {
    return dates.map(date => ({ date, value: targetValue, delta: null }));
  }
  let lastActual = null;
  return dates.map(date => {
    const snapshot = snapshotsByDate.get(date);
    const courseData = getCourseStageMap(snapshot?.payload, courseName, branchId);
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

// Single table renderer shared by the 1-course case and the combined (2+/Overall
// Progress) case — the only difference between them is which seriesByStage map is
// passed in (a single course's buildStageSeries output, or the combined
// combineStageSeriesWithDelta output); the rows/columns/delta rendering are identical.
function renderProgressionTable(heading, dates, visibleStages, stages, seriesByStage) {
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="card-header"><span className="card-title">{heading}</span></div>
      <div className="card-body" style={{ padding: 0 }}>
        <div className="entry-table-wrap" style={{ border: 'none', borderRadius: 0, boxShadow: 'none', maxHeight: 'none' }}>
          <table className="entry-table">
            <thead>
              <tr>
                {/* Same left+z-index footgun as EntryPage.jsx's own Program th: every other
                    th in this row already gets position:sticky+top:0+z-index:3 from the
                    .entry-table th class rule (vertical stickiness), so adding left:0 here
                    without an explicit higher z-index would tie with those stage th's on
                    horizontal scroll and let a later (rightward) one paint on top of this
                    one once scrolled underneath — zIndex:4 breaks that tie, same value used
                    for the same reason in EntryPage.jsx. */}
                <th style={{ position: 'sticky', left: 0, background: 'var(--surface2)', zIndex: 4, boxShadow: '2px 0 4px rgba(0,0,0,0.08)' }}>Date</th>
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
                  <td style={{ position: 'sticky', left: 0, background: 'var(--surface)', zIndex: 1, boxShadow: '2px 0 4px rgba(0,0,0,0.06)' }}>{date}</td>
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
}

export default function ProgressionReportPage({ appUser, courses, stages, targets, branches, intake }) {
  const isMobile = useIsMobile();
  const isAdminOrManager = appUser?.role === 'admin' || appUser?.role === 'manager';
  const { month: intakeMonth, year: intakeYear } = intake;
  // Matches the exact format captureSnapshots() stores in snapshot.intake
  // (lambda/index.mjs: `${year}-${intakeMonth}`, e.g. "2026-Oct") — this is what the
  // GET /snapshots intake filter is compared against, not the "Oct 2026" display format.
  const intakeParam = `${intakeYear}-${intakeMonth}`;

  const [reps, setReps] = useState([]);
  const [selectedEmail, setSelectedEmail] = useState(null);
  // null = untouched (placeholder state), [] = Overall Progress (all assigned courses),
  // [id] = exactly one specific course — this is a single-select; never more than one id.
  const [selectedCourseIds, setSelectedCourseIds] = useState(null);
  const [courseDropdownOpen, setCourseDropdownOpen] = useState(false);
  // Computed when the dropdown opens (button's real screen position) — the popover
  // renders position:fixed using this rather than position:absolute anchored to the
  // button, since .main-content (index.css) has overflow-y:auto with no bounded height
  // of its own, so an absolutely-positioned descendant that grows past its shrink-to-fit
  // content box gets silently clipped there regardless of the popover's own maxHeight.
  // Verified directly in an isolated test harness: the popover's own maxHeight/overflowY
  // were already working correctly (content sized to 380px, well under maxHeight:480) —
  // the ancestor was cutting it off before that ever became the limiting factor.
  // position:fixed escapes that ancestor's clipping/scroll context entirely.
  const [popoverPos, setPopoverPos] = useState(null);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  // null = "All Locations" (sum across every location the selected user holds data for);
  // a branchId = scope to just that one location. Only ever relevant/shown when the
  // SELECTED USER (not the viewing admin) has 2+ locations — see selectedUserLocations
  // below and the reset effect that clears this back to null whenever the user changes.
  const [selectedLocationId, setSelectedLocationId] = useState(null);
  const [locationModalOpen, setLocationModalOpen] = useState(false);
  const [snapshots, setSnapshots] = useState(null);
  const [loading, setLoading] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const requestIdRef = useRef(0);
  const chartRef = useRef(null);
  // One ref per MINI_CHART_STAGE_GROUPS entry (fixed at 3, so 3 individual useRef calls
  // rather than a dynamically-sized array of refs) — each captured separately for the PDF
  // export (see handleExportPdf) rather than folded into chartRef's single capture.
  const miniChartRef1 = useRef(null);
  const miniChartRef2 = useRef(null);
  const miniChartRef3 = useRef(null);
  // Zipped with MINI_CHART_STAGE_GROUPS by index below (both fixed at 3 entries) — lets
  // the render map and the PDF export loop over the same ref set without repeating
  // 3 near-identical branches by hand in either place.
  const miniChartRefs = [miniChartRef1, miniChartRef2, miniChartRef3];
  const courseButtonRef = useRef(null);

  useEffect(() => {
    // Any active user of any role — matches captureSnapshots()' filter (the real
    // gate is "has entry data for this intake", not "is a BD rep role"). ALSO excludes
    // anyone with no course assignment at all (Object.values(coursesByBranch).flat().length
    // === 0) — in practice an admin/manager who was never assigned to any program/location.
    // This is a distinct check from the recent TeamPage Member Summary fix: that one was
    // about missing DATA/TARGET for someone with a real assignment; this is about there
    // being no assignment to report on in the first place, so there's nothing this page
    // could ever meaningfully show for them regardless of data/target state.
    getUsers()
      .then(res => setReps((res || []).filter(u =>
        !u.disabled && Object.values(u.coursesByBranch || {}).flat().length > 0
      )))
      .catch(() => setReps([]));
  }, []);

  const selectedUserRecord = selectedEmail ? reps.find(r => r.email === selectedEmail) : null;
  // Always the selected person's OWN assigned courses — this page shows one specific
  // person's individual pipeline history, not the current viewer's own entry access, so
  // there is no "admin/manager sees everything" branch here (unlike EntryPage.jsx's own
  // isAdminOrManager ? null : courses scoping, which governs the CURRENT VIEWER's entry
  // grid permissions, not whose data is being looked at). This matches "My User View":
  // an admin/manager is scoped to just their own assigned courses when acting as a rep,
  // and the selected person here is always treated that way, regardless of their role.
  // Since the multi-location redesign, a user's assignment lives in coursesByBranch (keyed
  // by branchId), not the old flat `courses` array — the program list is always the union
  // across every location the selected person is assigned to (matching TeamPage.jsx's
  // getUserCourseIds with no location argument), regardless of the location switcher
  // below: which programs exist for this person doesn't change based on which location's
  // NUMBERS you're currently viewing.
  // Memoized so the reset-on-stale-selection effect below gets a referentially stable
  // array across renders instead of a fresh literal every time.
  const selectedUserCourseIds = useMemo(
    () => Object.values(selectedUserRecord?.coursesByBranch || {}).flat(),
    [selectedUserRecord]
  );

  // The selected user's OWN locations, resolved against the branches list — this is
  // ABOUT THE SUBJECT of the report, not the viewing admin's own branchIds, same
  // "whose data is this" distinction selectedUserCourseIds already makes above. The
  // location switcher below only ever appears once this is 2+; with 0 or 1, there's
  // nothing meaningful to switch between and behavior stays exactly as it already
  // works (sum across their one location, or nothing to sum if they have none).
  const selectedUserLocations = useMemo(() => {
    const ids = selectedUserRecord?.branchIds || [];
    return ids.map(id => (branches || []).find(b => b.id === id)).filter(Boolean);
  }, [selectedUserRecord, branches]);

  // Switching users changes their whole location set, so a location picked for the
  // previous user (which may not even exist for the new one) must never silently carry
  // over — always reset to "All Locations" the moment the selected user changes.
  useEffect(() => {
    setSelectedLocationId(null);
    setLocationModalOpen(false);
  }, [selectedEmail]);

  const coursesByPillar = PILLAR_LIST.reduce((acc, pillar) => {
    acc[pillar] = (courses || [])
      .filter(c => c.pillar === pillar && c.active !== false)
      .filter(c => selectedUserCourseIds.includes(c.id))
      .sort((a, b) => a.order - b.order);
    return acc;
  }, {});

  // If the selected user changes (or is cleared) and the previously-picked specific
  // course isn't in their list anymore, drop back to the untouched placeholder state
  // rather than silently keeping a stale selection that no longer applies to them.
  // "Overall Progress" ([] sentinel) isn't tied to any one course id, so it never goes
  // stale this way — it just recomputes against whichever courses the new user has.
  useEffect(() => {
    if (
      selectedCourseIds && selectedCourseIds.length === 1 &&
      !selectedUserCourseIds.includes(selectedCourseIds[0])
    ) {
      setSelectedCourseIds(null);
    }
  }, [selectedEmail, selectedUserCourseIds, selectedCourseIds]);

  const filtersReady = !!selectedEmail && selectedCourseIds !== null && !!startDate && !!endDate;

  useEffect(() => {
    if (!filtersReady) { setSnapshots(null); return; }
    setLoading(true);
    const requestId = ++requestIdRef.current;
    getSnapshots({ email: selectedEmail, startDate, endDate, intake: intakeParam })
      .then(res => {
        if (requestId !== requestIdRef.current) return; // superseded by a newer fetch
        setSnapshots(res || []);
      })
      .catch(() => { if (requestId === requestIdRef.current) setSnapshots([]); })
      .finally(() => { if (requestId === requestIdRef.current) setLoading(false); });
  }, [filtersReady, selectedEmail, startDate, endDate, intakeParam]);

  // Single-select: picking a course always replaces whatever was selected before
  // (a specific course or Overall Progress) — there is no "add to selection" case.
  const selectCourse = (courseId) => setSelectedCourseIds([courseId]);
  const selectOverallProgress = () => setSelectedCourseIds([]);

  const toggleCourseDropdown = () => {
    if (!selectedEmail) return; // can't pick a program before picking a user
    setCourseDropdownOpen(open => {
      const next = !open;
      if (next && courseButtonRef.current) {
        const rect = courseButtonRef.current.getBoundingClientRect();
        setPopoverPos({ top: rect.bottom + 4, left: rect.left });
      }
      return next;
    });
  };

  const courseLabel = selectedCourseIds === null
    ? 'Select Program(s)…'
    : selectedCourseIds.length === 0
      ? 'Overall Progress'
      : ((courses || []).find(c => c.id === selectedCourseIds[0])?.name || '1 Program');

  const selectedRepName = selectedEmail
    ? (selectedUserRecord?.name || selectedEmail)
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
    // "Overall Progress" sums across every course the selected user is assigned to
    // (per CLAUDE.md) — same selectedUserCourseIds scoping as the dropdown itself, not
    // every active course in the whole app.
    const active = (courses || []).filter(c => c.active !== false)
      .filter(c => selectedUserCourseIds.includes(c.id));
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

  const chartStages = visibleStages.filter(s => !CHART_EXCLUDED_STAGES.includes(s.name));

  // Computed once per course and reused by both the table and the chart(s) below —
  // buildStageSeries() is the single source of truth for a course's per-date values.
  const courseSeriesData = selectedCourseObjects.map(course => {
    const targetValue = getCourseTarget(course.id);
    const seriesByStage = Object.fromEntries(
      visibleStages.map(s => [s.name, buildStageSeries(dates, snapshotsByDate, course.name, s.name, targetValue, selectedLocationId)])
    );
    return { course, seriesByStage };
  });

  // Selection is now strictly single-course OR Overall Progress (the [] sentinel) —
  // manual multi-select no longer exists, so this is the only branch there is: exactly
  // one specific course renders the plain single-course view; Overall Progress renders
  // combined across every course the rep is assigned to.
  const isSingleCourseSelection = selectedCourseIds !== null && selectedCourseIds.length === 1;

  // Combined seriesByStage reuses combineStageSeriesWithDelta() (itself built on top of
  // combineStageSeries(), the same summing logic the chart already used) — one call site
  // for every stage, shared by both the combined table and the combined chart below.
  const combinedSeriesByStage = !isSingleCourseSelection
    ? Object.fromEntries(visibleStages.map(s => [s.name, combineStageSeriesWithDelta(dates, courseSeriesData, s.name)]))
    : null;

  const displaySeriesByStage = isSingleCourseSelection
    ? courseSeriesData[0]?.seriesByStage
    : combinedSeriesByStage;

  // A specific location picked via the switcher below (only ever shown/relevant for a
  // 2+-location user — see selectedUserLocations) — null means "All Locations".
  const selectedLocationName = selectedLocationId
    ? (branches || []).find(b => b.id === selectedLocationId)?.name || null
    : null;

  const displayHeading = (isSingleCourseSelection
    ? (courseSeriesData[0]?.course.name || '')
    : 'Overall Progress (All Programs)') + (selectedLocationName ? ` - ${selectedLocationName}` : '');

  // branchIds (array) replaced the old singular branchId — a person can now be assigned
  // to more than one location, so the PDF cover line lists every one they're assigned to
  // (comma-separated) rather than assuming exactly one — UNLESS a specific location has
  // been picked via the switcher, in which case it shows just that one, matching the
  // on-screen heading above.
  const selectedUserLocationName = selectedLocationName || (() => {
    const names = (selectedUserRecord?.branchIds || [])
      .map(id => (branches || []).find(b => b.id === id)?.name)
      .filter(Boolean);
    return names.length > 0 ? names.join(', ') : null;
  })();

  // Same gating as the on-screen table/chart (this only ever gets called once that
  // content is already rendered), so no separate readiness check is needed here.
  const handleExportPdf = async () => {
    setExportingPdf(true);
    try {
      const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
      const pageWidth = doc.internal.pageSize.getWidth();
      const marginX = 40;
      let y = 44;

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(18);
      doc.text('Progression Report', marginX, y);
      y += 26;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(11);
      const coverLines = [
        `User: ${selectedRepName || '-'}`,
        `Location: ${selectedUserLocationName || '-'}`,
        `Intake: ${intakeMonth} ${intakeYear}`,
        `Program: ${displayHeading}`,
        `Date Range: ${startDate} to ${endDate}`,
      ];
      coverLines.forEach(line => { doc.text(line, marginX, y); y += 16; });
      y += 10;

      // Same displaySeriesByStage already driving the on-screen table/chart — no
      // independent recomputation of values or deltas for the PDF.
      const head = [['Date', ...visibleStages.map(s => s.name)]];
      const body = dates.map((date, i) => [
        date,
        ...visibleStages.map(s => {
          const { value, delta } = displaySeriesByStage[s.name][i];
          const valueText = value === null ? '-' : String(value);
          const deltaText = (delta !== null && delta !== 0) ? ` (${delta > 0 ? '+' : ''}${delta})` : '';
          return `${valueText}${deltaText}`;
        }),
      ]);

      autoTable(doc, {
        startY: y,
        head,
        body,
        theme: 'grid',
        styles: { fontSize: 7, cellPadding: 3, overflow: 'linebreak' },
        headStyles: { fillColor: [15, 23, 42], textColor: 255, fontStyle: 'bold' },
        margin: { left: marginX, right: marginX },
        // Default pageBreak: 'auto' already paginates rows across pages on its own —
        // nothing to configure here, just don't override it into 'avoid'/truncation.
        didParseCell: (data) => {
          // Column 0 is "Date"; columns 1..N map 1:1 to visibleStages, same order as
          // the on-screen table's header row.
          if (data.column.index === 0) return;
          const stage = visibleStages[data.column.index - 1];
          if (!stage) return;

          if (data.section === 'head') {
            // Same stage.color/stageColorByName() source already driving the on-screen
            // header backgrounds and chart line colors — white text on top, exactly
            // matching the on-screen convention (color: '#fff' over the stage color).
            const hex = stage.name === 'Target' ? '#166534' : stageColorByName(stage.name, stages);
            data.cell.styles.fillColor = hexToRgb(hex);
            data.cell.styles.textColor = 255;
            return;
          }

          if (data.section === 'body') {
            // didParseCell can only set one textColor for a cell's whole text — it can't
            // partially color a string. Blank the auto-drawn text out here (the rect/
            // border still draw normally) and do the actual two-color drawing ourselves
            // in didDrawCell below, once the cell's real geometry (x/y/width) is final.
            const cellText = String(data.cell.raw ?? '');
            if (DELTA_PATTERN.test(cellText)) {
              data.cell.text = [''];
            }
          }
        },
        didDrawCell: (data) => {
          if (data.column.index === 0 || data.section !== 'body') return;
          const cellText = String(data.cell.raw ?? '');
          const match = cellText.match(DELTA_SPLIT_PATTERN);
          if (!match) return; // no delta on this cell — default drawing already handled it

          const mainText = match[1];
          const deltaText = match[2]; // includes its own leading space, e.g. " (+2)"
          const deltaValue = parseInt(match[3], 10);
          const cell = data.cell;
          const pos = cell.getTextPos();

          // Main value: same default color the cell would have used anyway (this
          // theme's body textColor), left exactly where autoTable would have put it.
          doc.setFontSize(cell.styles.fontSize);
          doc.setTextColor(PDF_BODY_TEXT_COLOR);
          doc.autoTableText(mainText, pos.x, pos.y, { halign: cell.styles.halign, valign: cell.styles.valign });

          // Delta: immediately after the main value on the same line/baseline, colored
          // green for an increase or red for a decrease — matching the on-screen convention.
          const mainWidth = doc.getTextWidth(mainText);
          doc.setTextColor(...(deltaValue > 0 ? PDF_DELTA_UP_RGB : PDF_DELTA_DOWN_RGB));
          doc.autoTableText(deltaText, pos.x + mainWidth, pos.y, { halign: 'left', valign: cell.styles.valign });
          doc.setTextColor(PDF_BODY_TEXT_COLOR);
        },
      });

      let afterTableY = (doc.lastAutoTable?.finalY || y) + 24;
      const pageHeight = doc.internal.pageSize.getHeight();

      // The 3 mini charts are captured SEPARATELY from the big chart (4 html2canvas
      // calls total, not 1) rather than wrapping all 4 in one shared container ref for a
      // single capture. A single combined capture would match the on-screen layout
      // automatically, but its height would be the sum of the mini row's height AND the
      // big chart's height together (roughly 1.1x a full landscape page on real desktop
      // dimensions, by rough estimate) — too tall to ever fit on ONE page, even a fresh
      // one, and this file's existing pagination check only moves an image to a new page
      // when it doesn't fit the CURRENT page; it doesn't split one oversized image across
      // multiple pages. Capturing each chart separately keeps every individual image at a
      // safe, already-proven-to-fit height (matching the single big chart's own existing
      // behavior), while placing the 3 mini images side-by-side with explicit x-offsets
      // (mirroring their on-screen `repeat(3, 1fr)` grid) still reproduces the exact
      // 3-across-then-full-width arrangement the requirement calls for — just via layout
      // math here instead of relying on the DOM to do it in one shot.
      const miniCanvases = (
        await Promise.all(miniChartRefs.map(ref =>
          ref.current ? html2canvas(ref.current, { scale: 2, backgroundColor: '#ffffff' }) : null
        ))
      ).filter(Boolean);

      if (miniCanvases.length > 0) {
        const miniGap = 12; // pt — mirrors the on-screen grid's gap:16 (px), scaled for the page
        const colWidth = (pageWidth - marginX * 2 - miniGap * (miniCanvases.length - 1)) / miniCanvases.length;
        const rowHeight = Math.max(...miniCanvases.map(c => (c.height / c.width) * colWidth));

        // Same single-image "does it fit the current page; if not, start a fresh one"
        // check the big chart below already uses — reused as-is for this row, not a new
        // pagination mechanism.
        if (afterTableY + rowHeight > pageHeight - 30) {
          doc.addPage();
          afterTableY = 40;
        }
        miniCanvases.forEach((canvas, i) => {
          const imgHeight = (canvas.height / canvas.width) * colWidth;
          const x = marginX + i * (colWidth + miniGap);
          doc.addImage(canvas.toDataURL('image/png'), 'PNG', x, afterTableY, colWidth, imgHeight);
        });
        afterTableY += rowHeight + 20;
      }

      if (chartRef.current) {
        // Recharts has no built-in image-export API — html2canvas rasterizing the
        // chart's own DOM node (SVG + the custom legend list beside it) is the
        // standard approach for turning a live Recharts chart into a PDF-embeddable
        // image, short of hand-rebuilding the plot as static jsPDF vector drawing.
        const canvas = await html2canvas(chartRef.current, { scale: 2, backgroundColor: '#ffffff' });
        const imgData = canvas.toDataURL('image/png');
        const imgWidth = pageWidth - marginX * 2;
        const imgHeight = (canvas.height / canvas.width) * imgWidth;
        if (afterTableY + imgHeight > pageHeight - 30) {
          doc.addPage();
          afterTableY = 40;
        }
        doc.addImage(imgData, 'PNG', marginX, afterTableY, imgWidth, imgHeight);
      }

      const filename = `Progression_${sanitizeForFilename(selectedRepName)}_${sanitizeForFilename(displayHeading)}_${endDate}.pdf`;
      doc.save(filename);
    } finally {
      setExportingPdf(false);
    }
  };

  if (!isAdminOrManager) return null;

  return (
    <>
      <div className="page-header">
        <div style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', alignItems: isMobile ? 'flex-start' : 'center', justifyContent: 'space-between', gap: isMobile ? 8 : 0 }}>
          <div>
            <div className="page-title">Progression</div>
            <div className="page-subtitle">Track a user&apos;s pipeline numbers over a date range</div>
          </div>
        </div>
      </div>

      <div className="page-body" style={{ padding: isMobile ? '16px' : '28px 32px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 10, marginBottom: 22 }}>
          <div>
            <label className="form-label">User</label>
            <select
              value={selectedEmail || ''}
              onChange={e => setSelectedEmail(e.target.value || null)}
              style={filterControlStyle}
            >
              <option value="">Select a user…</option>
              {reps.map(r => (
                <option key={r.email} value={r.email}>{r.name || r.email}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="form-label">Program</label>
            <div style={{ position: 'relative' }}>
              <button
                ref={courseButtonRef}
                type="button"
                onClick={toggleCourseDropdown}
                disabled={!selectedEmail}
                style={{
                  ...filterControlStyle, display: 'flex', alignItems: 'center', gap: 8, minWidth: 200,
                  opacity: selectedEmail ? 1 : 0.5,
                  cursor: selectedEmail ? 'pointer' : 'not-allowed',
                }}
              >
                <span style={{ flex: 1, textAlign: 'left', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {selectedEmail ? courseLabel : 'Select a user first'}
                </span>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                  <path d="M6 9l6 6 6-6"/>
                </svg>
              </button>

              {courseDropdownOpen && selectedEmail && popoverPos && (
                <>
                  <div onClick={() => setCourseDropdownOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 49 }} />
                  {/* position:fixed (viewport-relative), computed from the button's real
                      on-screen position above — NOT position:absolute anchored to the
                      button, since .main-content's overflow-y:auto has no bounded height
                      of its own and silently clips an absolutely-positioned descendant
                      that grows past its shrink-to-fit content box, regardless of this
                      element's own maxHeight. See popoverPos state comment for how this
                      was confirmed. */}
                  <div style={{
                    position: 'fixed', top: popoverPos.top, left: popoverPos.left,
                    background: 'var(--surface)', border: '1px solid var(--border2)', borderRadius: 8,
                    boxShadow: '0 4px 16px rgba(0,0,0,0.12)', padding: 12, minWidth: 260, maxHeight: 480,
                    overflowY: 'auto', zIndex: 50,
                  }}>
                    {/* Real radio inputs (shared name) — this is a single-select, not a
                        multi-select, so native mutual exclusivity replaces the old
                        manual-uncheck-everything-else checkbox logic entirely. */}
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 12, fontWeight: 600, color: 'var(--text)', marginBottom: 8 }}>
                      <input
                        type="radio"
                        name="progression-program"
                        checked={selectedCourseIds !== null && selectedCourseIds.length === 0}
                        onChange={selectOverallProgress}
                      />
                      Overall Progress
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
                              type="radio"
                              name="progression-program"
                              checked={selectedCourseIds !== null && selectedCourseIds.length === 1 && selectedCourseIds[0] === c.id}
                              onChange={() => selectCourse(c.id)}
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
          </div>

          {selectedUserLocations.length >= 2 && (
            <div>
              <label className="form-label">Location</label>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setLocationModalOpen(true)}
                style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 160, justifyContent: 'space-between' }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/>
                    <circle cx="12" cy="10" r="3"/>
                  </svg>
                  {selectedLocationName || 'All Locations'}
                </span>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M6 9l6 6 6-6"/>
                </svg>
              </button>
            </div>
          )}

          <div>
            <label className="form-label">Start Date</label>
            <input
              type="date"
              value={startDate}
              onChange={e => setStartDate(e.target.value)}
              style={filterControlStyle}
            />
          </div>

          <div>
            {/* Invisible label keeps "to" aligned with the date inputs beside it rather
                than the labels above them, without hardcoding a pixel offset. */}
            <label className="form-label" style={{ visibility: 'hidden' }}>&nbsp;</label>
            <span style={{ display: 'inline-block', fontSize: 12, color: 'var(--text3)', padding: '5px 0' }}>to</span>
          </div>

          <div>
            <label className="form-label">End Date</label>
            <input
              type="date"
              value={endDate}
              onChange={e => setEndDate(e.target.value)}
              style={filterControlStyle}
            />
          </div>

          {(selectedEmail || selectedCourseIds !== null || startDate || endDate) && (
            <div>
              {/* Invisible label keeps the button aligned with the controls beside it,
                  same trick as the "to" separator above. */}
              <label className="form-label" style={{ visibility: 'hidden' }}>&nbsp;</label>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setSelectedEmail(null);
                  setSelectedCourseIds(null);
                  setStartDate('');
                  setEndDate('');
                }}
                style={{ whiteSpace: 'nowrap' }}
              >
                Clear filters
              </button>
            </div>
          )}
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
                  onClick={() => { setSelectedLocationId(null); setLocationModalOpen(false); }}
                  style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    width: '100%', textAlign: 'left', padding: '10px 12px', borderRadius: 8,
                    border: 'none', cursor: 'pointer', fontSize: 13, fontFamily: 'var(--font)',
                    background: !selectedLocationId ? 'var(--accent-lt)' : 'transparent',
                    color: !selectedLocationId ? 'var(--accent)' : 'var(--text)',
                    fontWeight: !selectedLocationId ? 700 : 400,
                  }}
                >
                  All Locations
                  {!selectedLocationId && (
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12"/>
                    </svg>
                  )}
                </button>
                {selectedUserLocations.map(b => (
                  <button
                    key={b.id}
                    onClick={() => { setSelectedLocationId(b.id); setLocationModalOpen(false); }}
                    style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      width: '100%', textAlign: 'left', padding: '10px 12px', borderRadius: 8,
                      border: 'none', cursor: 'pointer', fontSize: 13, fontFamily: 'var(--font)',
                      background: selectedLocationId === b.id ? 'var(--accent-lt)' : 'transparent',
                      color: selectedLocationId === b.id ? 'var(--accent)' : 'var(--text)',
                      fontWeight: selectedLocationId === b.id ? 700 : 400,
                    }}
                  >
                    {b.name}
                    {selectedLocationId === b.id && (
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

        {!filtersReady ? (
          <div className="empty-state">
            <div className="empty-state-text">
              Select a user, a program, and a date range to view their progression.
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
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text2)' }}>
                {selectedRepName} · {intakeMonth} {intakeYear} intake · {startDate} to {endDate}
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={handleExportPdf}
                disabled={exportingPdf}
                style={{ display: 'flex', alignItems: 'center', gap: 6 }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
                  stroke="currentColor" strokeWidth="2" strokeLinecap="round"
                  strokeLinejoin="round">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                  <polyline points="7 10 12 15 17 10"/>
                  <line x1="12" y1="15" x2="12" y2="3"/>
                </svg>
                {exportingPdf ? 'Exporting…' : 'Export PDF'}
              </button>
            </div>
            {renderProgressionTable(displayHeading, dates, visibleStages, stages, displaySeriesByStage)}

            {/* 3-across row of mini charts, each with legendBelow forced (so no side
                legend eats into their width — that freed width is what lets 3 fit
                comfortably side by side on desktop), same isMobile-driven
                grid-to-single-column convention DashboardPage.jsx's own two-col charts
                grid already uses, just with 3 columns instead of 2. The big "Trend"
                chart is a separate, unaffected full-width element below — it keeps its
                own isMobile-only legend-below behavior (legendBelow left at its default
                false), unrelated to this grid. */}
            <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'repeat(3, 1fr)', gap: 16 }}>
              {MINI_CHART_STAGE_GROUPS.map((group, i) => {
                const miniStages = chartStages.filter(s => group.names.includes(s.name));
                return (
                  <ProgressionChart
                    key={group.title}
                    title={group.title}
                    data={toChartData(dates, Object.fromEntries(
                      miniStages.map(s => [s.name, displaySeriesByStage[s.name].map(p => p.value)])
                    ))}
                    chartStages={miniStages}
                    stages={stages}
                    containerRef={miniChartRefs[i]}
                    isMobile={isMobile}
                    legendBelow
                  />
                );
              })}
            </div>

            <ProgressionChart
              title={`${displayHeading} - Trend`}
              data={toChartData(dates, Object.fromEntries(
                chartStages.map(s => [s.name, displaySeriesByStage[s.name].map(p => p.value)])
              ))}
              chartStages={chartStages}
              stages={stages}
              containerRef={chartRef}
              isMobile={isMobile}
            />
          </div>
        )}
      </div>
    </>
  );
}
