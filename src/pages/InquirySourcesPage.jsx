import { useState, useEffect, useRef } from 'react';
import { getHubspotInquiries, getUsers, getCourses } from '../api';
import { useIsMobile } from '../hooks/useIsMobile';
import { KpiCard } from './DashboardPage';

// Manual, hand-maintained mapping from HubSpot's full course string to funnel-courses' own
// short abbreviation — the two systems' course naming has ZERO string overlap (confirmed by
// direct investigation of both real dev datasets: HubSpot uses full titles like "MSc
// Construction Project Management", funnel-courses uses abbreviations like "MSc CPM"), so
// there's no way to derive this automatically. Same "pragmatic escape hatch, one entry at a
// time" pattern as KNOWN_NAME_ALIASES above — not a general fuzzy-matching system. A HubSpot
// course with NO entry here is treated as "not currently running in the funnel app" and never
// counts toward any user's Programs total, regardless of who the rep is.
const HUBSPOT_TO_FUNNEL_COURSE = {
  'MSc Project Management': 'MSc PM',
  'MA International Relations': 'MA IR',
  'MSc Construction Project Management': 'MSc CPM',
  'MSc Digital Transformation': 'MSc DT',
  'MSc Airline & Airport Corporate Management': 'MSc AACM',
  'MSc Airline & Airport Corporate Management ': 'MSc AACM', // trailing-space variant, same program
  'MSc Business Psychology': 'MSc BP',
  'MSc Aviation Safety & Human Factors': 'MSc ASH',
  'MSc Aviation Management': 'MSc AVM',
  'MSc Quantity Surveying': 'MSc QS',
  'BSc (Hons) Airline, Airport & Aviation Management (Top up)': 'BSc AAAM12',
  'BSc (Hons) Airline, Airport & Aviation Management': 'BSc AAAM20',
  'MSc Artificial Intelligence': 'MSc AI',
  'BSc (Hons) Aircraft Engineering Management (Top up)': 'BSc AEM',
  'BSc (Hons) Cyber Security & Forensic Computing (Top up)': 'BSc CyS',
  'MBA Master of Business Administration': 'MBA',
  'BSc (Hons) International Business Management (Top up)': 'BSc IBM',
  'MSc International Banking & Finance (Advance Entry - 6 Months)': 'MSc IBF6',
  'MSc Fashion, Apparel & Luxury Management': 'MSc FAL',
  'MSc Cyber Security': 'MSc CyS',
  'MSc Digital Supply Chain Management': 'MSc DSCM',
  'BSc (Hons) Computer Science (Top up)': 'BSc CS',
  'MSc International Events, Leisure & Tourism Management': 'MSc ELT',
  'MSc Real Estate': 'MSc RE',
  'MSc Economics & Data Analytics': 'MSc EDA',
  'MSc International Accounting & Finance (Advance Entry - 6 Months)': 'MSc IAF6',
  // Deliberately NOT mapped — confirmed not currently running in the funnel app:
  // 'MSc International Banking & Finance', 'MSc Aviation Management in the Digital Age',
  // 'MSc International Accounting & Finance', 'BSc (Hons) Business Computer Systems (Top up)'
  // 'Unknown' is also never mapped — it means no course was recorded at all, not a real program.
};

// Lowercase + trim + collapse internal whitespace runs to a single space, so
// "Ahlem  Sassi " and "ahlem sassi" compare equal. Deliberately does NOT attempt anything
// beyond that — a genuine letter-transposition/spelling difference (e.g. "Abeyawardane" vs
// "Abeywardane", the real Kumudu-name variant observed between HubSpot and funnel-users) will
// NOT be caught by this and will still be flagged as unmatched by the console.warn safety net
// below. KNOWN LIMITATION, not a bug: fuzzy/typo-tolerant matching (e.g. Levenshtein distance)
// was deliberately NOT built here — real complexity for what is so far a single observed case.
// If this becomes a recurring problem in prod, revisit with fuzzy matching or a manual alias
// table at that point; don't build it preemptively.
function normalizeName(name) {
  return (name || '').toLowerCase().trim().replace(/\s+/g, ' ');
}

// Pragmatic escape hatch for a SPECIFIC, already-confirmed spelling mismatch between HubSpot
// and funnel-users — NOT general fuzzy/typo-tolerant matching. Keys and values are already in
// normalizeName's output format (lowercase, trimmed, single-spaced). funnel-users' real,
// confirmed name (verified directly against the prod database) is "Kumudu Abeyawardane" —
// HubSpot's Owners API previously showed the OTHER spelling, "Kumudu Abeywardane", for at
// least some of her contacts, which is why this alias exists at all. The alias MUST resolve
// TOWARD the real funnel-users spelling, not away from it — an earlier version of this had the
// direction backwards (mapped 'kumudu abeyawardane' -> 'kumudu abeywardane'), which normalized
// every one of her contacts AWAY from the one spelling that actually matches
// activeUserNameSet, making her show 0 rows in the By User table. Confirmed via direct HubSpot
// investigation, not a bug in the rep-resolution/BD-vs-owner logic. If more spelling variants
// are discovered in prod later, add them here the same way, one at a time — do not build
// Levenshtein/fuzzy matching for this.
const KNOWN_NAME_ALIASES = {
  'kumudu abeywardane': 'kumudu abeyawardane',
};

// Normalizes, then resolves through KNOWN_NAME_ALIASES if a match exists — this is the
// canonical form used both to GROUP HubSpot rows by rep (so "Kumudu Abeyawardane" and "Kumudu
// Abeywardane" land in the SAME row, not two separate ones) and to check against
// activeUserNameSet below.
function resolveNormalizedName(name) {
  const normalized = normalizeName(name);
  return KNOWN_NAME_ALIASES[normalized] || normalized;
}

// Shown deliberately DESPITE a known remaining bug (missing users) — per explicit request for
// a 2026-09-18 CEO demo, not because that bug is fixed. The other known issue at the time this
// flag was introduced, column alignment, IS fixed (see the th/td className="center" fix at the
// table itself) — only the missing-users issue remains open.
const SHOW_BY_USER_TABLE = true;

// Same values ProgressionReportPage.jsx's own module-level filterControlStyle uses for its
// Start Date/End Date <input type="date"> pair — reused here so this page's date filter matches
// that existing convention rather than inventing new date-input styling.
const DATE_FILTER_CONTROL_STYLE = {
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

// Fixed per-source colors, keyed by the actual socialSource VALUE — not assigned by sorted
// array position (see sourceBreakdown's render below). Position-based assignment was
// misleading: the same color could mean "LinkedIn" on one program's filtered view and
// "Unknown" on another's, since sort order shifts per-view while a color must stay tied to
// what it represents. A source not in this map gets its own reserve color instead of a
// single shared gray — see EXTRA_SOURCE_COLORS/hashToReserveColor below.
const SOURCE_COLORS = {
  LinkedIn: '#0A66C2',
  Facebook: '#1877F2',
  WhatsApp: '#25D366',
  Jotform: '#FF6100',
  'Landing Page - Website': '#6366f1',
  'Landing Page - Referral': '#8b5cf6',
  'Transferred from Colombo': '#0d9488',
  Events: '#f59e0b',
  Keystone: '#ec4899',
  Meritto: '#a855f7',
  Unknown: '#78716c',
};
// Reserve colors for a socialSource NOT in SOURCE_COLORS, so multiple unmapped/new sources
// stay visually distinguishable from EACH OTHER rather than sharing one gray. Chosen to be
// visually distinct from every SOURCE_COLORS value above and from each other (red/cyan/
// olive/brown/fuchsia/gold — no hue overlap with the blues/greens/violets/amber/pink/teal
// already in use). Every string hashes to a valid index here (see hashToReserveColor below),
// so there's no separate "ran out of reserve colors" fallback color needed.
const EXTRA_SOURCE_COLORS = ['#dc2626', '#0891b2', '#65a30d', '#92400e', '#c026d3', '#ca8a04'];
// Pure function of the source name alone — deterministically maps ANY string to one index in
// EXTRA_SOURCE_COLORS, so the SAME unmapped source name gets the SAME reserve color
// EVERYWHERE on this page, on every render, regardless of which program filter is active or
// what other sources happen to appear alongside it in a given view — unlike an earlier
// version of this logic, which assigned reserve colors by alphabetical position among just
// the CURRENT filtered view's own unmapped names, so the same source could get a different
// color depending on which program was selected. Simple sum-of-char-codes hash, modulo
// EXTRA_SOURCE_COLORS.length. Two different unmapped names COULD hash to the same reserve
// color — an accepted tradeoff, not a bug: global per-source consistency matters more here
// than guaranteeing zero collisions among whatever unmapped sources happen to co-appear.
function hashToReserveColor(name) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash += name.charCodeAt(i);
  return EXTRA_SOURCE_COLORS[hash % EXTRA_SOURCE_COLORS.length];
}

// Groups a set of items into { socialSource, count, pct } rows, sorted by count descending.
// Used by the "By Source" section (scoped to filteredData, the CURRENT program selection).
// Each item is now ONE HubSpot contact (see the new per-contact item shape) — `count` here is
// how many items landed in each group, not a sum of a `count` field, since that field no longer
// exists on the raw data.
function computeSourceBreakdown(items) {
  const totals = new Map();
  items.forEach(item => {
    const key = item.socialSource || 'Unknown';
    totals.set(key, (totals.get(key) || 0) + 1);
  });
  const totalCount = items.length;
  return [...totals.entries()]
    .map(([socialSource, count]) => ({
      socialSource,
      count,
      pct: totalCount > 0 ? (count / totalCount) * 100 : 0,
    }))
    .sort((a, b) => b.count - a.count);
}

// Layer 2: adds a Program filter dropdown (header-right, matching DashboardPage.jsx's own
// header-level filter placement) + the "By Source" bar breakdown, on top of Layer 1's fetch +
// KPI cards. The dropdown reuses TeamPage.jsx's own Member/Pillar/Program <select> styling and
// its "All Programs" wording exactly (an earlier version of this page used a wrapping row of
// pill-style chips instead — replaced, ~31 courses took up too much vertical space). Bar
// breakdown reuses DashboardPage.jsx's FunnelChart CSS classes (.funnel-chart/.funnel-row/
// .funnel-label/.funnel-bar-track/.funnel-bar-fill/.funnel-count, see index.css) verbatim
// rather than new bar CSS; bar color comes from the fixed SOURCE_COLORS map above, keyed by
// value, never by sort position.
export default function InquirySourcesPage({ appUser }) {
  const isAdminOrManager = appUser?.role === 'admin' || appUser?.role === 'manager';
  const isMobile = useIsMobile();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [selectedCourse, setSelectedCourse] = useState(null); // null = "All Programs"
  const [activeUsers, setActiveUsers] = useState(null); // null = not loaded yet
  const [courses, setCourses] = useState(null); // null = not loaded yet; funnel-courses, for id -> name resolution
  // Both '' by default = no date restriction, matching this page's existing "no filter" default
  // (selectedCourse === null). Filters by the CONTACT'S CREATION DATE (HubSpot's `date` field),
  // via GET /hubspot-inquiries' already-built/verified from/to query params.
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  // Users/courses are fetched once on mount only — neither depends on the date range.
  useEffect(() => {
    if (!isAdminOrManager) return;
    // Non-disabled users only — a disabled account (past employee) should not have its old
    // HubSpot contacts showing up as a currently-matchable rep in the By User table below.
    getUsers()
      .then(res => setActiveUsers((res || []).filter(u => !u.disabled)))
      .catch(() => setActiveUsers([])); // fail safe to "no matches" rather than leaving null forever
    getCourses()
      .then(res => setCourses(res || []))
      .catch(() => setCourses([])); // fail safe to "no courses known" rather than leaving null forever
  }, [isAdminOrManager]);

  // COMMITTED (not debounced) — a 500ms debounce on onChange was tried first and confirmed
  // insufficient: real evidence (Network tab) showed clicking the calendar popup's month
  // navigation arrows fires an immediate, un-debounced `change` event PER CLICK (a browser
  // date-input UA quirk — the popup can fire `change` on navigation before a day is actually
  // committed), producing one real fetch per arrow click regardless of the timer. onBlur is a
  // simpler, more reliable signal: the fetch-triggering state only updates when the user
  // actually leaves the field (click/tab away), never while they're still interacting with it
  // (typing digits, clicking arrows, browsing months) — see the input's onBlur handlers below.
  const [committedFromDate, setCommittedFromDate] = useState('');
  const [committedToDate, setCommittedToDate] = useState('');

  // The HubSpot inquiries fetch itself DOES depend on the COMMITTED from/to dates (see above) —
  // this is a SERVER-SIDE refetch (unlike the Program dropdown, which filters client-side from
  // already-fetched `data`), so a date-range change replaces `data` itself. Everything
  // downstream — KPI cards, By Source, By User — already derives from `data`/`filteredData`, so
  // this refetch alone is enough to make all three sections reflect the date-restricted set
  // consistently, with no separate date-filtering logic needed anywhere else on this page.
  const requestIdRef = useRef(0);
  useEffect(() => {
    if (!isAdminOrManager) return;
    setLoading(true);
    const requestId = ++requestIdRef.current;
    getHubspotInquiries({ from: committedFromDate, to: committedToDate })
      .then(res => {
        if (requestId !== requestIdRef.current) return; // superseded by a newer date-range change
        setData(res || []);
        setLoading(false);
      })
      .catch(() => {
        if (requestId !== requestIdRef.current) return;
        setError('Failed to load inquiry sources data');
        setLoading(false);
      });
  }, [isAdminOrManager, committedFromDate, committedToDate]);

  if (!isAdminOrManager) return null;

  // Changing the Program dropdown filters the page's whole view (KPI cards included, not
  // just the breakdown sections below) — so this is computed once, up front, and everything
  // else reads from filteredData rather than the raw fetched data.
  const filteredData = selectedCourse
    ? (data || []).filter(item => item.course === selectedCourse)
    : (data || []);

  // Each item in filteredData is now ONE HubSpot contact — no more pre-aggregated `count`
  // field to sum, so a total here is simply how many items there are (.length), never a
  // reduce-and-sum over a `count` property that no longer exists on the raw data.
  const totalContacts = filteredData.length;
  const knownContacts = filteredData.filter(item => item.socialSource !== 'Unknown').length;
  const sourceKnownPct = totalContacts > 0 ? Math.round((knownContacts / totalContacts) * 100) : 0;
  const unattributedPct = totalContacts > 0 ? 100 - sourceKnownPct : 0;

  // Same threshold SHAPE as this app's own Conversion Rate color-coding (<30% red, 30-70%
  // amber, >70% green — see CLAUDE.md's "Conversion Rate" section) — reused here since
  // "Source Known %" is the same kind of "how good is this metric" percentage, not a new
  // color convention invented for this page.
  const sourceKnownColor = totalContacts === 0
    ? 'var(--text3)'
    : sourceKnownPct > 70 ? 'var(--green)' : sourceKnownPct >= 30 ? 'var(--amber)' : 'var(--red)';

  // Program dropdown options: computed from the FULL dataset (never filteredData — the
  // option list itself must not shrink/reorder just because a program is currently
  // selected), sorted by count descending, each with its own total shown in the label.
  // One item = one contact, so a course's total is a count of matching items, not a sum.
  const courseTotals = (() => {
    const totals = new Map();
    (data || []).forEach(item => {
      totals.set(item.course, (totals.get(item.course) || 0) + 1);
    });
    return [...totals.entries()]
      .map(([course, count]) => ({ course, count }))
      .sort((a, b) => b.count - a.count);
  })();

  // By Source: grouped from filteredData (the CURRENT course selection), so this always
  // reflects whichever course chip is active. "Unknown" is never excluded — it's a real,
  // meaningful row (unattributed source), not a value to hide.
  const sourceBreakdown = computeSourceBreakdown(filteredData);

  // By User: ALWAYS the full dataset, deliberately ignoring selectedCourse/filteredData —
  // this section exists to compare ACROSS users, so it must never itself be narrowed by the
  // program filter above it. One row per rep, sorted by contact count descending. Top Source
  // reuses computeSourceBreakdown scoped to just that user's own rows (its [0] entry is the
  // single highest-count source, since the helper already sorts by count descending).
  // Programs counts only the CURRENTLY ASSIGNED funnel programs this user's contacts actually
  // touch (via HUBSPOT_TO_FUNNEL_COURSE + assignedCoursesByUser below) — not a raw distinct
  // count of every HubSpot course their contacts happen to span.
  //
  // Filtered to only reps whose resolved (normalized + alias-resolved) name matches a current,
  // non-disabled funnel-users name — a HubSpot `rep` value with no match (a past employee,
  // "Marketing", "Unknown", etc.) is excluded from the table entirely rather than shown as a
  // dead/unactionable row. See normalizeName's/KNOWN_NAME_ALIASES' own comments above for what
  // this matching does and does NOT catch. activeUsers === null means the user fetch hasn't
  // resolved yet — treat as "no matches yet" rather than showing every rep unfiltered for one
  // render, then having rows disappear once the real user list arrives.
  const activeUserNameSet = new Set((activeUsers || []).map(u => normalizeName(u.name)));

  // Canonical key -> the REAL, authoritative funnel-users name (original casing/spelling) —
  // used below to pick byUserRows' displayName off the real user record rather than off
  // whichever raw HubSpot rep string happened to be encountered first. See byUserRows' own
  // comment for why this matters (an alias-matched name showing an arbitrary HubSpot spelling
  // instead of the real one, e.g. Kumudu's).
  const activeUserNameToRealName = new Map((activeUsers || []).map(u => [normalizeName(u.name), u.name]));

  // Resolves each active user's coursesByBranch (branchId -> array of course-ID UUIDs) into a
  // flat Set of funnel-courses NAMES (abbreviations, e.g. "MSc PM") assigned to them across
  // every branch — a user is "assigned" to a course if they hold it at ANY location, mirroring
  // how the By User table itself has no location filter of its own. Keyed by resolveNormalizedName
  // (same canonical key byUserRows groups on below), so lookups line up directly.
  const courseIdToName = new Map((courses || []).map(c => [c.id, c.name]));
  const assignedCoursesByUser = new Map(
    (activeUsers || []).map(u => {
      const names = new Set();
      Object.values(u.coursesByBranch || {}).forEach(ids => {
        ids.forEach(id => {
          const name = courseIdToName.get(id);
          if (name) names.add(name);
        });
      });
      return [resolveNormalizedName(u.name), names];
    })
  );

  const byUserRows = (() => {
    // Grouped by resolveNormalizedName (not the raw rep string) — this is what makes "Kumudu
    // Abeyawardane" and "Kumudu Abeywardane" combine into ONE row instead of two, since both
    // resolve to the same canonical key via KNOWN_NAME_ALIASES. `displayName` here is stored as
    // whichever raw rep spelling was seen FIRST for that key — kept ONLY as a fallback label for
    // the safety-net warning below (so an unmatched rep's warning shows the actual raw HubSpot
    // string that failed to match, which is useful for debugging). It is NOT what actually gets
    // shown in the table — see the final .map() below, which looks up the real funnel-users name
    // via activeUserNameToRealName instead. Using the first-seen raw string as the real display
    // name was a real bug: for an alias-matched rep (e.g. Kumudu), it showed whichever spelling
    // HubSpot happened to record first, not necessarily her actual funnel-users name.
    const byRep = new Map();
    (data || []).forEach(item => {
      const key = resolveNormalizedName(item.rep || 'Unknown');
      if (!byRep.has(key)) byRep.set(key, { displayName: item.rep || 'Unknown', items: [] });
      byRep.get(key).items.push(item);
    });

    // SAFETY NET: log any HubSpot rep name that doesn't match a current active user, so a real
    // employee excluded by a spelling difference neither normalizeName nor KNOWN_NAME_ALIASES
    // caught can be spotted by checking the console, rather than silently vanishing from the
    // table with no trace. The one previously-observed "Kumudu" transposition case is now
    // handled by KNOWN_NAME_ALIASES above and will NOT appear here anymore — any warning that
    // does show up going forward represents a genuinely new/unexplained mismatch, not that
    // already-known one. Runs once per render, over every rep seen in the full dataset —
    // deliberately not deduped across renders, since this is a dev-console spot-check aid, not
    // user-facing.
    if (activeUsers !== null) {
      [...byRep.entries()].forEach(([key, { displayName }]) => {
        if (!activeUserNameSet.has(key)) {
          console.warn(`[InquirySourcesPage] HubSpot rep "${displayName}" — no matching active user found`);
        }
      });
    }

    return [...byRep.entries()]
      .filter(([key]) => activeUserNameSet.has(key))
      .map(([key, { displayName, items }]) => {
        // One item = one contact — a rep's contact count is just how many items grouped
        // under them, not a sum of a `count` field that no longer exists on the raw data.
        const count = items.length;
        const topSource = computeSourceBreakdown(items)[0] || null;
        // Programs: only HubSpot courses that (a) have a HUBSPOT_TO_FUNNEL_COURSE mapping AND
        // (b) resolve to a course this specific user is currently assigned to — a mapped course
        // this user's contacts touch but isn't assigned to doesn't count, and an unmapped
        // HubSpot course never counts for anyone (see HUBSPOT_TO_FUNNEL_COURSE's own comment).
        const assignedCourses = assignedCoursesByUser.get(key) || new Set();
        const matchedFunnelCourses = new Set(
          items
            .map(item => HUBSPOT_TO_FUNNEL_COURSE[item.course])
            .filter(funnelName => funnelName && assignedCourses.has(funnelName))
        );
        const programs = matchedFunnelCourses.size;
        // Real, authoritative name from funnel-users (via activeUserNameToRealName), not the
        // arbitrary first-seen raw HubSpot spelling stored in `displayName` above — every row
        // here already passed the activeUserNameSet filter, so this lookup always hits.
        const realName = activeUserNameToRealName.get(key) || displayName;
        return { rep: realName, count, topSource, programs };
      })
      .sort((a, b) => b.count - a.count);
  })();

  return (
    <>
      {/* Header layout — title/subtitle left, filter control right — copied from
          DashboardPage.jsx's own page-header pattern (its location-switcher button sits in
          exactly this same right-aligned position), rather than a new header layout. */}
      <div className="page-header">
        <div style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', alignItems: isMobile ? 'flex-start' : 'center', justifyContent: 'space-between', gap: isMobile ? 10 : 0 }}>
          <div>
            <div className="page-title">Inquiry Sources</div>
            <div className="page-subtitle">HubSpot-derived breakdown of Inquiry Sources</div>
          </div>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8 }}>
            {/* "All Programs" — matches TeamPage.jsx's own Program filter dropdown wording
                exactly (CLAUDE.md: user-facing text says "program", internal names stay
                "course" — selectedCourse/courseTotals/filteredData are left as-is). */}
            <select
              value={selectedCourse || ''}
              onChange={e => setSelectedCourse(e.target.value || null)}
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
                width: 220,
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
              }}
            >
              <option value="">All Programs</option>
              {courseTotals.map(({ course, count }) => (
                <option key={course} value={course}>{course} ({count})</option>
              ))}
            </select>

            {/* Date-range filter — moved here (page-header, alongside the Program dropdown)
                so it lives in a part of the tree that is STRUCTURALLY separate from the
                loading/error conditional below (that conditional only ever affects
                .page-body's children, never .page-header's) — these <input> elements now
                NEVER unmount/remount regardless of loading state, permanently, not just in
                practice. onBlur/Clear logic is untouched, moved verbatim. */}
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 10 }}>
              <div>
                <label className="form-label">From</label>
                <input
                  type="date"
                  value={fromDate}
                  onChange={e => setFromDate(e.target.value)}
                  onBlur={() => setCommittedFromDate(fromDate)}
                  style={DATE_FILTER_CONTROL_STYLE}
                />
              </div>

              <div>
                <label className="form-label" style={{ visibility: 'hidden' }}>&nbsp;</label>
                <span style={{ display: 'inline-block', fontSize: 12, color: 'var(--text3)', padding: '5px 0' }}>to</span>
              </div>

              <div>
                <label className="form-label">To</label>
                <input
                  type="date"
                  value={toDate}
                  onChange={e => setToDate(e.target.value)}
                  onBlur={() => setCommittedToDate(toDate)}
                  style={DATE_FILTER_CONTROL_STYLE}
                />
              </div>

              {(fromDate || toDate) && (
                <div>
                  <label className="form-label" style={{ visibility: 'hidden' }}>&nbsp;</label>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setFromDate('');
                      setToDate('');
                      setCommittedFromDate('');
                      setCommittedToDate('');
                    }}
                    style={{ whiteSpace: 'nowrap' }}
                  >
                    Clear
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="page-body">
        {loading ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 200 }}>
            <div style={{ color: 'var(--text3)', fontSize: 13 }}>
              <span className="spin">⟳</span> Loading inquiry sources data…
            </div>
          </div>
        ) : error ? (
          <div style={{
            background: '#FEF2F2', border: '1px solid #FECACA',
            borderRadius: 8, padding: '10px 14px',
            fontSize: 13, color: '#DC2626',
          }}>
            {error}
          </div>
        ) : (
          <>
            {/* KPI cards */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 14, maxWidth: 600, marginBottom: 22 }}>
              <KpiCard
                icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>}
                value={totalContacts}
                label="Contacts"
                color="var(--accent)"
              />
              <KpiCard
                icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 9.01"/></svg>}
                value={`${sourceKnownPct}%`}
                label="Source Known"
                subtitle={`${unattributedPct}% unattributed`}
                color={sourceKnownColor}
              />
            </div>

            {/* By Source */}
            <div className="card" style={{ minWidth: 0 }}>
              <div className="card-header"><span className="card-title">By Source</span></div>
              <div className="card-body">
                <div className="funnel-chart">
                  {/* Larger text, inline-overridden and scoped to just this page's usage (same
                      approach as before — .funnel-label/.funnel-count are shared with
                      DashboardPage.jsx's/TeamPage.jsx's own FunnelChart, so editing index.css
                      directly would resize those too):
                      - label: 11px -> 14px, AND width 140px -> 190px. The width bump is required,
                        not cosmetic — measured via canvas.measureText() with the real DM Sans
                        font at 14px, "Transferred from Colombo" (the longest real source name)
                        is ~171px wide; 190px gives a real margin so it never truncates/wraps.
                      - count: 12px -> 16px (stays the largest/boldest, same relationship as
                        before), AND width 36px -> 44px — measured a 4-digit count ("1204", a
                        real value seen earlier this session) at bold 16px DM Mono as ~35px wide,
                        right at the old column's edge; 44px gives real margin.
                      - percentage: 11px -> 14px, width left at 44px (short strings like "45.0%"
                        fit comfortably at this size, no measured risk).
                      - bar track: no explicit width of its own (flex:1 already shrinks it to
                        whatever's left), given a minWidth floor via inline override so it can't
                        disappear entirely on a narrow screen while still visibly shrinking to
                        make room for the larger text columns, per instruction. */}
                  {sourceBreakdown.map(({ socialSource, count, pct }) => (
                    <div key={socialSource} className="funnel-row">
                      <div className="funnel-label" style={{ fontSize: 14, width: 190 }}>{socialSource}</div>
                      <div className="funnel-bar-track" style={{ minWidth: 60 }}>
                        <div className="funnel-bar-fill" style={{ width: `${pct}%`, background: SOURCE_COLORS[socialSource] || hashToReserveColor(socialSource) }} />
                      </div>
                      <div className="funnel-count" style={{ fontSize: 16, width: 44 }}>{count}</div>
                      <div style={{ fontSize: 14, color: 'var(--text3)', width: 44, textAlign: 'right', fontFamily: 'var(--mono)' }}>
                        {pct.toFixed(1)}%
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 8 }}>
              &quot;Unknown&quot; means HubSpot has no source recorded for that contact - this is the same figure shown as &quot;unattributed&quot; in the Source Known card above.
            </div>

            {/* TEMPORARILY HIDDEN — By User has known bugs (missing users, column alignment)
                being investigated in dev, see 2026-09-18. Logic is intact, only the render is
                disabled via SHOW_BY_USER_TABLE (module-level, defaults false) — byUserRows/
                activeUsers/courses/assignedCoursesByUser above are all still computed and
                untouched. Flip SHOW_BY_USER_TABLE back to true to re-enable; no logic needs to
                be redone. (A plain JSX comment around this block was tried first and rejected —
                it leaves byUserRows referenced nowhere in real code, which oxlint correctly
                flags as a new unused-variable warning; this flag keeps byUserRows genuinely used
                by live JSX, just conditionally not rendered.) */}
            {SHOW_BY_USER_TABLE && (
              <div className="card" style={{ marginTop: 16, minWidth: 0 }}>
                <div className="card-header"><span className="card-title">By User</span></div>
                <div className="card-body" style={{ padding: '12px 0 0', overflowX: 'auto' }}>
                  {/* Column alignment fix: a bare <th> defaults to text-align:center (browser
                      UA stylesheet) while a bare <td> defaults to text-align:left — neither is
                      overridden by .summary-table's own CSS (index.css), so header labels were
                      rendering centered while the data beneath them rendered left-aligned, in
                      every column. Fixed the same way DashboardPage.jsx's own Program Summary
                      table (the pattern this table was modeled on) already handles it:
                      className="center" on every non-first th/td pair, explicit
                      style={{ textAlign: 'left' }} on the first column's <th> to match its <td>
                      (which was already left by default). No sticky-column styling added — this
                      table has only 4 narrow columns and was never reported as needing
                      horizontal scroll; sticky-column code doesn't exist anywhere for
                      .summary-table in index.css and wasn't the cause here. */}
                  <table className="summary-table summary-table-scroll">
                    <thead>
                      <tr>
                        <th style={{ textAlign: 'left' }}>User</th>
                        <th className="center">Contacts</th>
                        <th className="center">Top Source (%)</th>
                        <th className="center">Programs</th>
                      </tr>
                    </thead>
                    <tbody>
                      {byUserRows.map(({ rep, count, topSource, programs }) => (
                        <tr key={rep}>
                          <td>{rep}</td>
                          <td className="center">{count}</td>
                          <td className="center">{topSource ? `${topSource.socialSource} (${topSource.pct.toFixed(0)}%)` : '-'}</td>
                          <td className="center">{programs}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}
