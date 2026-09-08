export const PILLARS = {
  Aviation: [
    'Aviation Management',
    'Airport Operations',
    'Airline Operations',
    'Aviation Safety',
    'Air Traffic Management',
    'Aviation Security',
  ],
  'Built Environment': [
    'Construction Management',
    'Project Management',
    'Quantity Surveying',
    'Facilities Management',
    'Real Estate Management',
    'Urban Planning',
  ],
  Tech: [
    'Cyber Security',
    'Data Science',
    'Artificial Intelligence',
    'Cloud Computing',
    'Software Engineering',
    'IT Management',
  ],
  Business: [
    'MBA',
    'Business Administration',
    'Human Resource Management',
    'Marketing Management',
    'Finance & Accounting',
    'Supply Chain Management',
  ],
  // No hardcoded courses yet — admins add real ones via the app (courses are never
  // hardcoded/seeded from here, see ALL_COURSES below; this array is just this file's
  // fallback-course-list convention for a pillar with none yet).
  'Social Science and Professions': [],
};

export const PILLAR_LIST = Object.keys(PILLARS);

export const ALL_COURSES = Object.values(PILLARS).flat();

export const STAGES = [
  'Inquiry',
  'Lead (Contacted)',
  'Lead Connected',
  'Prospect',
  'Hot Prospect',
  'Application Sent',
  'Application Received',
  'Enrolled',
];

export const MONTHS = ['Feb', 'Jun', 'Oct'];

// Frontend mirror of lambda/index.mjs's isIntakeAtOrAfter — same { year, month } comparison
// (year first, then position within MONTHS), used to compare a viewed intake against a
// disabledFrom value client-side without a round-trip. Keep in sync with the backend version
// if the intake period convention (Feb/Jun/Oct) ever changes.
export function isIntakeAtOrAfter(intakeA, intakeB) {
  if (intakeA.year !== intakeB.year) return intakeA.year > intakeB.year;
  return MONTHS.indexOf(intakeA.month) >= MONTHS.indexOf(intakeB.month);
}

export const PILLAR_COLORS = {
  Aviation: '#2563eb',
  'Built Environment': '#16a34a',
  Tech: '#9333ea',
  Business: '#d97706',
  // Light red (Tailwind red-500) — one step lighter than red-600 (#dc2626), which is already
  // this app's semantic --red error/negative-value color (index.css); using that exact shade
  // here would make this pillar visually read as an error state elsewhere in the UI. Same
  // 6-digit hex format and comparable saturation/vividness to the other four pillar colors
  // (all Tailwind ~500-600 tier), just a lighter red specifically to stay distinct from --red.
  'Social Science and Professions': '#ef4444',
};

export const STAGE_COLORS = [
  '#0ea5e9', // 0  Inquiry — sky blue
  '#6366f1', // 1  Lead Contacted — indigo
  '#8b5cf6', // 2  Lead Connected — violet
  '#ec4899', // 3  Prospect — pink
  '#f59e0b', // 4  Hot Prospect — amber
  '#ef4444', // 5  Application Sent — red
  '#f97316', // 6  Application Received — orange
  '#22c55e', // 7  Enrolled — green
  '#0d9488', // 8  Forecast — teal
  '#166534', // 9  Target — dark green (kept same)
  '#78716c', // 10 Removed — warm grey/stone
  '#b45309', // 11 Variance — dark amber/brown
  '#0891b2', // 12 future — dark cyan
  '#7c3aed', // 13 future — deep violet
  '#be123c', // 14 future — crimson
  '#15803d', // 15 future — forest green
  '#92400e', // 16 future — dark brown
];

export function getStageColor(index) {
  if (index < STAGE_COLORS.length) return STAGE_COLORS[index];
  const hue = (index * 47) % 360;
  return `hsl(${hue}, 65%, 45%)`;
}

// Reads a stage's own persisted color field by name. Falls back to the old
// position-based color (sorted by order) only if that stage has no color set —
// defensive only, should not normally happen once all stages are backfilled.
export function stageColorByName(name, allStages) {
  const stage = (allStages || []).find(s => s.name === name);
  if (stage?.color) return stage.color;
  const sorted = [...(allStages || [])].sort((a, b) => a.order - b.order);
  const idx = sorted.findIndex(s => s.name === name);
  return idx === -1 ? getStageColor(0) : getStageColor(idx);
}

export const STAGE_TEXT_COLORS = [
  '#fff', '#fff', '#fff', '#fff', '#fff', '#fff', '#fff', '#fff',
];

export const ADMIN_EMAILS = [
  'tech2@nexteducationgroup.com',
  'avinash@nexteducationgroup.com',
];

export const ALLOWED_TENANT_IDS = [
  'a7cf7fea-aba1-434b-bb71-a2dba8ee2cfc', // NEXT (nexteducationgroup.com)
  '68b3ba5d-fab9-4be9-af7a-d2032800fd0b', // NEXT Campus (next.lk)
];

export const ALLOWED_DOMAINS = ['nexteducationgroup.com', 'next.lk'];

// sessionStorage key App.jsx uses to persist currentPage across a refresh (not a new login
// session — sessionStorage clears on tab/browser close, and App.jsx's sign-out handler
// clears it explicitly too, so a different person signing in on the same browser never
// inherits it). Shared with TopBar.jsx's sign-out handler.
export const CURRENT_PAGE_STORAGE_KEY = 'dxb-current-page';

export const ROLES = {
  admin:   'admin',
  manager: 'manager',
  user:    'user',
};

export const ROLE_LABELS = {
  admin:   'Admin',
  manager: 'Manager',
  user:    'User',
};
