// Weekly Progression Report — PDF generation (Step 2). Runs server-side in Lambda, not from
// a browser button click like ProgressionReportPage.jsx's own per-person PDF export — so
// there's no DOM/canvas available here. jsPDF ships an official Node build (package.json's
// "node" export condition, verified against the installed jspdf package) and
// jspdf-autotable is pure jsPDF vector drawing with no canvas/DOM dependency, so both work
// unmodified in this environment. The one thing ProgressionReportPage.jsx's own PDF export
// does that CANNOT be ported here is the chart image (html2canvas rasterizes a live DOM
// node — browser-only) — not needed anyway, since this report is table-only per spec.
// NOTE: unlike the frontend's browser bundle (ProgressionReportPage.jsx does
// `import jsPDF from 'jspdf'` and gets the class directly as the default export), Node's ESM
// resolver follows jspdf's package.json "node" export condition to dist/jspdf.node.min.js,
// whose DEFAULT export is a plain namespace-like object (AcroForm, GState, etc.) — the actual
// jsPDF class only exists as the NAMED export `jsPDF`. Confirmed directly (a default-imported
// value had no `.API`, so applyPlugin(jsPDF) below threw "Cannot set properties of undefined
// (setting 'autoTable')" until this was switched to the named import). Do not "simplify" this
// back to a default import to match the frontend's code — it will silently reintroduce this
// exact crash under Node even though the same line works fine in the browser build.
import { jsPDF } from 'jspdf';
import autoTable, { applyPlugin } from 'jspdf-autotable';

// Same reason ProgressionReportPage.jsx calls this: the ESM functional autoTable(doc,
// options) import does not itself attach doc.autoTableText()/doc.autoTable() the way the
// library's CJS/UMD default-import path does. See CLAUDE.md's Progression Report section.
applyPlugin(jsPDF);

// Ported from src/constants.js (STAGE_COLORS / getStageColor / stageColorByName) — kept as a
// literal copy rather than imported, since this Lambda bundle is deployed independently of
// the frontend build and has no access to src/. Keep in sync if the frontend's stage-color
// convention ever changes (see CLAUDE.md's funnel-stages note: color is a persisted
// per-stage field now, this array is only the position-based fallback for a stage with none).
const STAGE_COLORS = [
  '#0ea5e9', '#6366f1', '#8b5cf6', '#ec4899', '#f59e0b', '#ef4444', '#f97316',
  '#22c55e', '#0d9488', '#166534', '#78716c', '#b45309', '#0891b2', '#7c3aed',
  '#be123c', '#15803d', '#92400e',
];
function getStageColor(index) {
  if (index < STAGE_COLORS.length) return STAGE_COLORS[index];
  const hue = (index * 47) % 360;
  return `hsl(${hue}, 65%, 45%)`;
}
function stageColorByName(name, allStages) {
  const stage = (allStages || []).find(s => s.name === name);
  if (stage?.color) return stage.color;
  const sorted = [...(allStages || [])].sort((a, b) => a.order - b.order);
  const idx = sorted.findIndex(s => s.name === name);
  return idx === -1 ? getStageColor(0) : getStageColor(idx);
}

// Ported from ProgressionReportPage.jsx — same reasoning: an explicit RGB array is used
// rather than a raw hex string, since jspdf-autotable's Color type accepts [r,g,b] and this
// avoids relying on jsPDF's own hex-string parsing being reliable across versions.
function hexToRgb(hex) {
  if (!hex || !hex.startsWith('#')) return [0, 0, 0];
  const num = parseInt(hex.replace('#', ''), 16);
  return [(num >> 16) & 0xff, (num >> 8) & 0xff, num & 0xff];
}

// Ported from EntryPage.jsx's opaquePillarTint — an opaque blend of a pillar's accent color
// over WHITE at the same ~12.5% ratio EntryPage's own translucent pillar-row band uses
// (PILLAR_COLORS[pillar] + '20', hex alpha 0x20/0xff ≈ 0.125). Confirmed by reading
// EntryPage.jsx directly (a raw saturated PILLAR_COLORS value was used as the divider row's
// fill in an earlier version of this file, and looked nothing like Team Entry's actual soft
// tinted band — this is the real formula it uses, not a guess). A PDF table cell fill is
// always fully opaque (autotable has no translucency concept), so — same reasoning EntryPage
// itself already documents for its own opaque sticky pillar-label cell — blending over white
// up front is the correct opaque equivalent of that translucent band, not the raw color.
function opaquePillarTint(hex) {
  const [r, g, b] = hexToRgb(hex);
  const ratio = 0.125;
  const mix = (c) => Math.round(c * ratio + 255 * (1 - ratio));
  return [mix(r), mix(g), mix(b)];
}

const PDF_DELTA_UP_RGB      = hexToRgb('#16a34a'); // matches var(--green)
const PDF_DELTA_DOWN_RGB    = hexToRgb('#dc2626'); // matches var(--red)
// A zero-delta cell is DELIBERATELY plain (no badge, no symbol at all) — identical to Table
// 1's own plain cells — matching ProgressionReportPage.jsx's per-person PDF convention of
// omitting the delta entirely for no change. (An earlier version of this report showed a grey
// "±0" badge for the no-change case; removed per explicit feedback — only a real increase or
// decrease gets a visible marker.)

// Increase/decrease are drawn as actual VECTOR TRIANGLES (see drawDeltaTriangle below), not
// Unicode ▲/▼ text glyphs. Confirmed directly by rendering both characters through jsPDF's
// base Helvetica font (WinAnsiEncoding) and inspecting the raw PDF content stream: ▲/▼ came
// out as garbled bytes and even corrupted the surrounding text's spacing — WinAnsiEncoding
// has no glyph for either character.
// Raw cell text encodes direction with a plain ASCII sign so it stays trivially regex-parseable:
// "{value} +{n}" (increase), "{value} -{n}" (decrease). No-change values never carry a sign at
// all (see formatWithDelta), so this pattern only ever needs to match +/-. The leading "+"/"-"
// character itself is never drawn as-is — it's replaced by a drawn triangle; only the number
// after it is drawn as text.
//
// REQUIRES real whitespace (`\s+`, not `\s*`) before the sign, and a non-empty mainText
// (`.+`, not `.*`) — a genuine bug, not a hypothetical: the previous zero-length-allowed
// version matched a PLAIN negative number with no leading value at all (e.g. a bare "-19",
// Table 1's own correctly-computed Variance for Cyber Security) just as well as an actual
// "22 -19" delta string, because "-19" alone satisfies "(empty mainText)(no space)(-)(19)".
// Confirmed directly by testing the old pattern against the literal string "-19". Any plain
// value that happens to be negative — Table 1's Variance, or Table 2's own now-plain
// no-change values (see formatWithDelta) when the baseline itself is negative — must never
// match this pattern, since it never actually contains the " +N"/" -N" delta suffix this
// format always inserts a real space before.
const DELTA_PATTERN       = /\s[+-]\d+$/;
const DELTA_SPLIT_PATTERN = /^(.+)(\s+([+-])(\d+))$/;

// Small filled triangle immediately before the delta number, vertically centered on the
// CELL's own box (cell.y/cell.height — plain page-space coordinates), not on the text
// baseline from cell.getTextPos(). This distinction is load-bearing, confirmed by direct
// empirical testing (dumping the actual PDF content-stream coordinates), not assumed:
// getTextPos()'s y is a jspdf-autotable-internal value pre-adjusted specifically for
// autoTableText's own baseline math — feeding that same value into doc.triangle() (a plain
// jsPDF core drawing primitive with no concept of text baselines) put the triangle roughly
// 7-11pt away from where the text it was supposed to sit beside actually drew, i.e. floating
// on what visually read as a separate line ("stacked/overlapping" per real-PDF feedback).
// doc.triangle() and doc.text() DO agree with each other on plain page-space coordinates
// (verified directly: identical input y produced identical output y for both) — cell.y/
// cell.height are that same plain page space, so anchoring the triangle to the cell's own
// vertical center lands it within ~2pt of the actual text baseline, confirmed by comparing
// real rendered coordinates side by side. direction: 'up' | 'down'.
function drawDeltaTriangle(doc, x, cell, direction, rgb) {
  const halfWidth = 2.2;
  const height = 4.4;
  const centerY = cell.y + cell.height / 2;
  const topY = centerY - height / 2;
  const bottomY = centerY + height / 2;
  doc.setFillColor(...rgb);
  if (direction === 'up') {
    doc.triangle(x, topY, x - halfWidth, bottomY, x + halfWidth, bottomY, 'F');
  } else {
    doc.triangle(x, bottomY, x - halfWidth, topY, x + halfWidth, topY, 'F');
  }
  return halfWidth * 2; // width consumed, so the caller knows where to draw the number next
}

const TARGET_HEADER_COLOR    = '#166534';        // matches EntryPage's Target column header + ProgressionReportPage's own PDF special-case for it
const FORECAST_HEADER_COLOR  = getStageColor(8);  // '#0d9488' teal — matches DashboardPage/TeamPage's Forecast bar color
const VARIANCE_HEADER_COLOR  = getStageColor(11); // '#b45309' dark amber/brown — per STAGE_COLORS' own reserved slot for Variance

// Ported from src/constants.js (PILLAR_LIST / PILLAR_COLORS) — same literal-copy reasoning as
// STAGE_COLORS above (no access to src/ from this Lambda bundle). Keep in sync if a pillar is
// ever added/renamed/recolored in src/constants.js.
const PILLAR_LIST = ['Aviation', 'Built Environment', 'Tech', 'Business', 'Social Science and Professions'];
const PILLAR_COLORS = {
  Aviation: '#2563eb',
  'Built Environment': '#16a34a',
  Tech: '#9333ea',
  Business: '#d97706',
  'Social Science and Professions': '#ef4444',
};
const PILLAR_FALLBACK_COLOR = '#64748b'; // slate-500 — only used for a program whose pillar isn't one of the five above (shouldn't normally happen)

// Raw stage columns in display order — these ARE real persisted funnel-stages rows, so their
// header color comes from stageColorByName(name, stages) same as every on-screen table.
// Forecast/Variance are NOT persisted rows (CALCULATED_STAGES, see CLAUDE.md's Data model
// section — display-only, never stored), so stageColorByName has nothing to look up for them;
// they use the hardcoded colors above instead, same as every other consumer of these two.
const RAW_STAGE_COLUMNS = [
  { key: 'inquiry',             name: 'Inquiry' },
  { key: 'leadContacted',       name: 'Lead (Contacted)' },
  { key: 'leadConnected',       name: 'Lead Connected' },
  { key: 'prospect',            name: 'Prospect' },
  { key: 'hotProspect',         name: 'Hot Prospect' },
  { key: 'applicationSent',     name: 'Application Sent' },
  { key: 'applicationReceived', name: 'Application Received' },
  { key: 'approved',            name: 'Approved' },
  { key: 'enrolled',            name: 'Enrolled' },
];

function formatPlain(value) {
  return value === null || value === undefined ? '-' : String(value);
}

// Ported from EntryPage.jsx's formatStageName — same midpoint-word line-break rule, just
// returning a plain '\n'-joined string instead of a JSX <br/> fragment, since jspdf-autotable
// splits header cell content on '\n' itself (same as any other multi-line cell text here).
// Applied to every stage column header so long names ("Application Received") wrap onto
// exactly two lines within a fixed column width, instead of relying on autotable's own
// word-wrap (which would wrap at an arbitrary point, not the same midpoint EntryPage uses).
function formatStageNamePdf(name) {
  if (name.length <= 10) return name;
  const words = name.split(' ');
  if (words.length === 1) return name;
  const mid = Math.ceil(words.length / 2);
  return `${words.slice(0, mid).join(' ')}\n${words.slice(mid).join(' ')}`;
}

// Appends a "+N"/"-N" badge (rendered as a green/red triangle + number — see
// drawDeltaTriangle and didDrawCell below) ONLY for an actual increase or decrease. No change
// at all (delta === 0) renders as a plain unadorned value, identical to Table 1's own plain
// cells — no arrow, no "±0", no symbol. Also plain when either side is null (Variance is null
// when that date's Inquiry was 0 — see calcVariance in lambda/index.mjs — there's no
// meaningful delta against a genuine "no data that day" gap, so it's shown plain with no
// badge, same gap-vs-zero distinction the rest of this app already preserves for
// Variance/Forecast).
function formatWithDelta(currentValue, baselineValue) {
  if (currentValue === null || currentValue === undefined) return '-';
  if (baselineValue === null || baselineValue === undefined) return String(currentValue);
  const delta = currentValue - baselineValue;
  if (delta === 0) return String(currentValue);
  return `${currentValue} ${delta > 0 ? '+' : '-'}${Math.abs(delta)}`;
}

// Sums buildStageSummary()'s raw fields across every program, then recomputes forecast/
// variance FROM THE SUMMED raw values — matching the same pattern EntryPage.jsx's/
// DashboardPage.jsx's own pillar/grand "Total" rows already use (sum raw stages first, THEN
// derive Forecast/Variance from the summed map), rather than summing each program's
// already-rounded/already-null-able Forecast/Variance individually, which would double up
// rounding error and can't sum a null Variance meaningfully.
function sumSummaries(summaries) {
  const totals = {};
  RAW_STAGE_COLUMNS.forEach(({ key }) => {
    totals[key] = summaries.reduce((sum, s) => sum + ((s && s[key]) || 0), 0);
  });
  totals.removed = summaries.reduce((sum, s) => sum + ((s && s.removed) || 0), 0);
  totals.forecast = Math.round(
    (totals.enrolled || 0) +
    (0.95 * (totals.applicationReceived || 0)) +
    (0.75 * (totals.applicationSent || 0)) +
    (0.50 * (totals.hotProspect || 0)) +
    (totals.approved || 0)
  );
  totals.variance = (totals.inquiry || 0) === 0 ? null : (totals.inquiry -
    (totals.leadContacted + totals.leadConnected + totals.prospect + totals.hotProspect +
     totals.applicationSent + totals.applicationReceived + totals.approved + totals.enrolled + totals.removed));
  return totals;
}

// Tail order — Forecast, Target, Removed, Variance — matches Team Entry's own real stage.order
// (see CLAUDE.md's Deployment status: funnel-stages was backfilled with order 0-12 as
// ...Enrolled(8), Forecast(9), Target(10), Removed(11), Variance(12)). Removed was previously
// missing from this PDF entirely (a real bug — buildStageSummary in lambda/index.mjs already
// summed and returned it, but this file's column list never included it), and the old tail
// order here (Forecast, Variance, Target) didn't match Team Entry's real order either — both
// fixed together, since correctly positioning Removed required correcting the tail order too.
function buildRow(label, summary, currentTarget, hasDelta, baselineSummary) {
  const row = [label];
  RAW_STAGE_COLUMNS.forEach(({ key }) => {
    row.push(hasDelta ? formatWithDelta(summary[key], baselineSummary[key]) : formatPlain(summary[key]));
  });
  row.push(hasDelta ? formatWithDelta(summary.forecast, baselineSummary.forecast) : formatPlain(summary.forecast));
  row.push(formatPlain(currentTarget)); // Target never carries a delta — same current value in both tables
  row.push(hasDelta ? formatWithDelta(summary.removed, baselineSummary.removed) : formatPlain(summary.removed));
  row.push(hasDelta ? formatWithDelta(summary.variance, baselineSummary.variance) : formatPlain(summary.variance));
  return row;
}

// Column index -> header color, for didParseCell below. Index 0 is the new "Pillar" column,
// index 1 is "Program" (neither gets an override, keeping the default dark-navy header set in
// headStyles). Indices 2+ line up 1:1 with [...RAW_STAGE_COLUMNS, Forecast, Target, Removed,
// Variance] — the same order buildRow() pushes in, just shifted right by 2 (Pillar + Program)
// instead of the previous 1 (Program only). Removed is a real persisted funnel-stages row (like
// RAW_STAGE_COLUMNS' own entries), so its header color comes from stageColorByName too, not a
// hardcoded constant like Forecast/Target/Variance (which have no funnel-stages row of their
// own equivalent in the calculated-Forecast/Variance sense — Target does have a real row, but
// TARGET_HEADER_COLOR predates this and already matches EntryPage's own Target header color).
const STAGE_COLUMN_START = 2;
const FORECAST_COLUMN_INDEX = STAGE_COLUMN_START + RAW_STAGE_COLUMNS.length;
const TARGET_COLUMN_INDEX   = FORECAST_COLUMN_INDEX + 1; // never gets delta coloring/blanking
const REMOVED_COLUMN_INDEX  = FORECAST_COLUMN_INDEX + 2;
const VARIANCE_COLUMN_INDEX = FORECAST_COLUMN_INDEX + 3;
function headerColorForColumnIndex(colIndex, stages) {
  if (colIndex >= STAGE_COLUMN_START && colIndex < STAGE_COLUMN_START + RAW_STAGE_COLUMNS.length) {
    return stageColorByName(RAW_STAGE_COLUMNS[colIndex - STAGE_COLUMN_START].name, stages);
  }
  if (colIndex === FORECAST_COLUMN_INDEX) return FORECAST_HEADER_COLOR;
  if (colIndex === TARGET_COLUMN_INDEX) return TARGET_HEADER_COLOR;
  if (colIndex === REMOVED_COLUMN_INDEX) return stageColorByName('Removed', stages);
  if (colIndex === VARIANCE_COLUMN_INDEX) return VARIANCE_HEADER_COLOR;
  return null;
}

// Groups programs by pillar (PILLAR_LIST order — Aviation, Built Environment, Tech, Business,
// Social Science and Professions, same order src/constants.js's PILLAR_LIST/Object.keys(PILLARS)
// produces), sorting WITHIN each pillar by course.order — the exact same convention
// EntryPage.jsx's own coursesByPillar uses (`.sort((a, b) => a.order - b.order)`), not an
// independently invented sort. A program whose pillar doesn't match any of the five (shouldn't
// normally happen) is grouped under a trailing "Other" heading rather than silently dropped.
function groupProgramsByPillar(programs) {
  const byPillar = new Map(PILLAR_LIST.map(p => [p, []]));
  const other = [];
  programs.forEach(p => {
    if (byPillar.has(p.pillar)) byPillar.get(p.pillar).push(p);
    else other.push(p);
  });
  const sortByOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0);
  byPillar.forEach(list => list.sort(sortByOrder));
  other.sort(sortByOrder);
  const groups = PILLAR_LIST
    .map(pillar => ({ pillar, programs: byPillar.get(pillar) }))
    .filter(g => g.programs.length > 0);
  if (other.length > 0) groups.push({ pillar: 'Other', programs: other });
  return groups;
}

// Builds the rowSpan CellDef for a pillar group's leading (leftmost) column — replaces the
// old full-width colSpanned divider row entirely. jspdf-autotable 5.0.8 (the version pinned
// in lambda/package.json — confirmed via its own dist/index.d.ts, which declares `rowSpan` on
// both `Cell` and `CellDef`, and via the README's own documented usage,
// `{ content: 'Text', colSpan: 2, rowSpan: 2, styles: {...} }`) supports rowSpan natively at
// the core rendering layer (parseSection's rowSpansLeftForColumn bookkeeping, confirmed by
// reading the compiled source directly) — not merely an HTML-table-parsing convenience — so
// this uses real rowSpan rather than the manual "blank on repeat rows + hand-drawn text at a
// tracked y-midpoint" fallback: it's the more robust option given the feature is genuinely
// present, and `valign: 'middle'` below is handled by the same layer (it accumulates
// `contentHeight` across the whole span before positioning text), so the pillar name is
// vertically centered across its group's full row height for free, with no manual midpoint
// math needed.
// Same soft-tint convention the old divider row used (ported from EntryPage.jsx's sticky
// pillar-cell tint — PILLAR_COLORS[pillar] at ~12.5% opacity, opaque-blended over white for a
// PDF fill) — just confined to this one narrow column now instead of a full-width band, and
// the pillar's own saturated color is still what the text itself is drawn in.
// NOTE: a rotated-text variant of this column (top-to-bottom, like a spine label) was tried
// and reverted per explicit feedback ("that is bad") — a real generated test PDF showed a
// single-course group with a long pillar name ("Social Science and Professions") forcing that
// one row to ~98pt tall (vs. a normal ~15pt) to keep the rotated label legible, which read as
// visually broken rather than an acceptable trade-off. Horizontal, wrapped, vertically-centered
// text (this version) doesn't have that failure mode — do not reintroduce rotation without a
// different way to bound a long name's footprint (e.g. a hard truncation/ellipsis rule) that's
// been visually verified against this exact edge case first.
function buildPillarCell(pillarName, rowSpan) {
  const color = PILLAR_COLORS[pillarName] || PILLAR_FALLBACK_COLOR;
  return {
    content: pillarName,
    rowSpan,
    styles: {
      fillColor: opaquePillarTint(color),
      textColor: hexToRgb(color),
      fontStyle: 'bold',
      halign: 'center',
      valign: 'middle',
      fontSize: 7,
    },
  };
}

// Builds one table's full body: every pillar group's program rows, back to back, with NO
// separate divider row consuming its own vertical slot — group identity now lives in the
// rowSpanned Pillar cell prepended to just the FIRST row of each group (per rowSpan's own
// row-array contract: every OTHER row in that span must NOT include an entry for that column
// at all, matching plain HTML rowspan semantics — confirmed directly against
// jspdf-autotable's parseSection source, which reads `rawRow[column.index - ...
// skippedRowForRowSpans]` and expects the array to simply be one shorter on a spanned row).
// Also returns groupEndRowIndices (a Set of body-array row indices, one per pillar group's
// LAST row) so drawComparisonTable can draw a thin separating rule under just those rows
// instead of a full divider row — datasetKey/baselineKey pick 'friday' or 'thursday' off each
// program object; hasDelta controls whether buildRow formats plain values or value+delta.
function buildGroupedBody(programs, datasetKey, hasDelta, baselineKey) {
  const groups = groupProgramsByPillar(programs);
  const rows = [];
  const groupEndRowIndices = new Set();
  groups.forEach(({ pillar, programs: groupPrograms }) => {
    groupPrograms.forEach((p, i) => {
      const row = buildRow(p.courseName, p[datasetKey], p.currentTarget, hasDelta, hasDelta ? p[baselineKey] : null);
      if (i === 0) row.unshift(buildPillarCell(pillar, groupPrograms.length));
      rows.push(row);
    });
    groupEndRowIndices.add(rows.length - 1);
  });
  return { rows, groupEndRowIndices };
}

// hasDelta = false for Table 1 (Last Friday): a REAL bug was found here (not a preview-data
// artifact) — this function used to run the SAME regex-based delta-detection on both tables
// regardless of whether that table's cells could ever legitimately contain one. A plain,
// correctly-computed Friday-only value like Variance = -19 (Cyber Security: 30 inquiry minus
// 49 across the other stages) matches the OLD DELTA_PATTERN/DELTA_SPLIT_PATTERN just as well
// as a genuine "22 -19" delta string does, because the old pattern allowed an EMPTY mainText
// and zero-length whitespace before the sign — confirmed directly by running the regex against
// the literal string "-19" and getting a match (mainText='', sign='-', magnitude='19'). That's
// exactly what produced the reported "▼19" in Table 1's Variance column: a plain baseline
// number, never touched by formatWithDelta, misread as a delta by the shared drawing logic.
// Fixed on two independent layers: (1) hasDelta now gates the ENTIRE delta-detection/redraw
// path off structurally for Table 1 — it can NEVER apply delta styling to any cell, regardless
// of what the regex would or wouldn't match, matching the actual guarantee this table needs.
// (2) DELTA_PATTERN/DELTA_SPLIT_PATTERN themselves are also tightened (see their own comments)
// to require real whitespace before the sign, which additionally fixes the same latent
// ambiguity for Table 2's own now-plain no-change values (see formatWithDelta) whenever one
// happens to be a negative number — belt-and-suspenders, not redundant, since either fix alone
// leaves a real gap the other closes.
// Every stage column (Inquiry..Enrolled, Forecast, Target, Removed, Variance) shares this one
// fixed width, matching Team Entry's own convention of a uniform stage-column width — before
// this, autotable's default content-based sizing produced visibly uneven column widths (some
// stretched wide for a longer header, some cramped). A long header ("Application Received")
// wraps to 2 lines within this fixed width via formatStageNamePdf's midpoint-word break rather
// than autotable's own arbitrary word-wrap. Pillar keeps its own narrower fixed width; Program
// is left as the sole 'auto' column so it absorbs whatever width remains.
const STAGE_COLUMN_WIDTH = 46;
const LAST_STAGE_COLUMN_INDEX = VARIANCE_COLUMN_INDEX;
function buildColumnStyles() {
  const styles = { 0: { cellWidth: 65 } };
  for (let i = STAGE_COLUMN_START; i <= LAST_STAGE_COLUMN_INDEX; i++) {
    styles[i] = { cellWidth: STAGE_COLUMN_WIDTH };
  }
  return styles;
}

function drawComparisonTable(doc, { startY, marginX, head, body, foot, stages, hasDelta, groupEndRowIndices }) {
  autoTable(doc, {
    startY,
    head,
    body,
    foot,
    theme: 'grid',
    styles: { fontSize: 7, cellPadding: 3, overflow: 'linebreak' },
    headStyles: { fillColor: [15, 23, 42], textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [226, 232, 240], textColor: [15, 23, 42], fontStyle: 'bold' },
    margin: { left: marginX, right: marginX },
    columnStyles: buildColumnStyles(), // narrow fixed Pillar column + uniform fixed stage-column width — Program column left auto
    didParseCell: (data) => {
      // Column 0 (Pillar) and 1 (Program/"Total" label) — no header color override, no delta.
      if (data.column.index === 0 || data.column.index === 1) return;
      if (data.section === 'head') {
        const hex = headerColorForColumnIndex(data.column.index, stages);
        if (!hex) return;
        data.cell.styles.fillColor = hexToRgb(hex);
        data.cell.styles.textColor = 255;
        return;
      }
      // Thin separating rule under a pillar group's LAST body row, replacing the old
      // full-width divider row — every other row keeps the theme's normal thin grid
      // line (0.1pt, set by the 'grid' theme itself) unchanged; only this row's bottom
      // border is thickened, and on every column so the line runs the full table width.
      if (data.section === 'body' && groupEndRowIndices?.has(data.row.index)) {
        data.cell.styles.lineWidth = { top: 0.1, right: 0.1, bottom: 1.1, left: 0.1 };
      }
      if (!hasDelta) return; // Table 1: never even attempt delta detection, regardless of cell content
      if (data.column.index === TARGET_COLUMN_INDEX) return; // Target: plain value, never a delta badge
      if (data.section === 'body' || data.section === 'foot') {
        // Can't partially color one cell's text via styles — blank the auto-drawn text
        // here (border/fill still draw normally) and hand-draw the two-color text in
        // didDrawCell below, once the cell's real geometry is final. Same split as
        // ProgressionReportPage.jsx's own pattern (see CLAUDE.md's Progression Report
        // section), generalized here to also cover the 'foot' (Total row) section.
        const cellText = String(data.cell.raw ?? '');
        if (DELTA_PATTERN.test(cellText)) data.cell.text = [''];
      }
    },
    didDrawCell: (data) => {
      if (!hasDelta) return; // Table 1: never draws a delta, full stop
      if (data.column.index === 0 || data.column.index === 1 || data.column.index === TARGET_COLUMN_INDEX) return;
      if (data.section !== 'body' && data.section !== 'foot') return;
      const cellText = String(data.cell.raw ?? '');
      const match = cellText.match(DELTA_SPLIT_PATTERN);
      if (!match) return; // no delta badge on this cell — default drawing already handled it

      const mainText = match[1];
      const sign     = match[3]; // '+' | '-'
      const magnitude = match[4]; // digits only, no sign
      const cell = data.cell;
      const pos = cell.getTextPos();

      // Generalized from ProgressionReportPage.jsx's hardcoded body-only text color: reads
      // the cell's own resolved style so this works correctly for BOTH the body rows (theme
      // default grey) and the Total row (explicit dark navy via footStyles above).
      const setResolvedTextColor = () => {
        const tc = cell.styles.textColor;
        if (Array.isArray(tc)) doc.setTextColor(...tc);
        else doc.setTextColor(tc);
      };

      doc.setFontSize(cell.styles.fontSize);
      setResolvedTextColor();
      doc.autoTableText(mainText, pos.x, pos.y, { halign: cell.styles.halign, valign: cell.styles.valign });

      const gap = 3;
      let cursorX = pos.x + doc.getTextWidth(mainText) + gap;

      // Every remaining match at this point is a real increase or decrease — a no-change
      // value never reaches here at all (formatWithDelta returns a plain, undecorated string
      // for delta === 0, which DELTA_SPLIT_PATTERN simply doesn't match, so this cell's text
      // was never blanked by didParseCell in the first place).
      const rgb = sign === '+' ? PDF_DELTA_UP_RGB : PDF_DELTA_DOWN_RGB;
      const triangleWidth = drawDeltaTriangle(doc, cursorX + 2.2, cell, sign === '+' ? 'up' : 'down', rgb);
      cursorX += triangleWidth + gap;
      doc.setTextColor(...rgb);
      doc.autoTableText(magnitude, cursorX, pos.y, { halign: 'left', valign: cell.styles.valign });
      setResolvedTextColor();
    },
  });
  return doc.lastAutoTable.finalY;
}

// data = the exact shape computeWeeklyComparisonData() in lambda/index.mjs returns:
// { branchId, fridayDate, thursdayDate, programs: [{ courseId, courseName, pillar, order,
// friday, thursday, currentTarget }], intakeMonth, intakeYear }. pillar/order come straight off
// the same COURSES_TABLE scan that function already does (see its own comment) — used here to
// group/sort programs exactly like EntryPage.jsx's coursesByPillar, without this file needing
// its own courses fetch. intakeMonth/intakeYear likewise reuse that function's own
// settings#current-intake lookup (already needed there for Target aggregation) rather than a
// second fetch here — used only for the header's "Location · Month Year" label. branchName is
// looked up separately by the caller (funnel-branches, not part of that data shape). stages =
// the raw funnel-stages items (from getStagesRaw() in index.mjs) used for header colors, same
// source every on-screen table already reads via stageColorByName.
// Returns a Buffer (no filesystem write, no email — Step 3 attaches this to an email).
export function generateWeeklyComparisonPdf({ fridayDate, thursdayDate, programs, intakeMonth, intakeYear }, branchName, stages) {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const marginX = 40;
  let y = 40;

  // Compacted header: title + location on ONE row (location right-aligned), and the
  // "Comparing: ..." line removed entirely — both tables already state their own date in
  // their own heading ("Last Friday — {date}" / "This Thursday — {date}"), so it was pure
  // redundancy. This was a real layout bug, not cosmetic: the old 4-line header (title +
  // Location line + Comparing line + spacing) pushed Table 1 across a page break for a
  // location with a full course list across all 5 pillars, producing an awkward mid-table
  // header repeat — confirmed by generating a 24-program/4-pillar test PDF (see below) before
  // this fix, and re-confirmed it fits on one page after.
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.text('Weekly Funnel Comparison Report', marginX, y);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(11);
  // "Dubai · Oct 2026" — intake appended only when known (computeWeeklyComparisonData reuses
  // its own settings#current-intake lookup for this, see that function's own comment; falls
  // back to just the location alone if the setting somehow isn't set, rather than a dangling
  // "·" with nothing after it).
  const locationLabel = (intakeMonth && intakeYear)
    ? `${branchName || '-'} · ${intakeMonth} ${intakeYear}`
    : (branchName || '-');
  doc.text(locationLabel, pageWidth - marginX, y, { align: 'right' });
  y += 22;

  const stageHeaderNames = [...RAW_STAGE_COLUMNS.map(c => c.name), 'Forecast', 'Target', 'Removed', 'Variance'];
  const head = [['Pillar', 'Program', ...stageHeaderNames.map(formatStageNamePdf)]];

  const fridaySummaries   = programs.map(p => p.friday);
  const thursdaySummaries = programs.map(p => p.thursday);
  const fridayTotals   = sumSummaries(fridaySummaries);
  const thursdayTotals = sumSummaries(thursdaySummaries);
  const targetTotal = programs.reduce((sum, p) => sum + (p.currentTarget || 0), 0);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text(`Last Friday — ${fridayDate}`, marginX, y);
  y += 8;

  const { rows: fridayBody, groupEndRowIndices: fridayGroupEnds } = buildGroupedBody(programs, 'friday', false, null);
  // Leading '' fills the Pillar column's slot for the Total row — the foot section has no
  // active rowSpan of its own to inherit (parseSection tracks rowSpansLeftForColumn
  // independently per section), so this row needs an explicit 14th/15th... i.e. every column's
  // own cell, same as any other row with no rowSpan in play.
  const fridayFoot = [['', ...buildRow('Total', fridayTotals, targetTotal, false, null)]];
  y = drawComparisonTable(doc, { startY: y + 6, marginX, head, body: fridayBody, foot: fridayFoot, stages, hasDelta: false, groupEndRowIndices: fridayGroupEnds }) + 24;

  // Table 2 always starts on its own page — two 13-column landscape tables plus headings
  // rarely both fit legibly on one A4 landscape page once there's more than a handful of
  // programs, and a fixed page break keeps this predictable rather than depending on
  // exactly how many program rows Table 1 happened to have.
  doc.addPage();
  y = 44;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text(`This Thursday — ${thursdayDate}`, marginX, y);
  y += 10;

  const { rows: thursdayBody, groupEndRowIndices: thursdayGroupEnds } = buildGroupedBody(programs, 'thursday', true, 'friday');
  const thursdayFoot = [['', ...buildRow('Total', thursdayTotals, targetTotal, true, fridayTotals)]];
  drawComparisonTable(doc, { startY: y + 8, marginX, head, body: thursdayBody, foot: thursdayFoot, stages, hasDelta: true, groupEndRowIndices: thursdayGroupEnds });

  return Buffer.from(doc.output('arraybuffer'));
}
