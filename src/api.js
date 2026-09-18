import axios from 'axios';
import { API_URL } from './auth/authConfig';

const api = axios.create({ baseURL: API_URL });

// ── Users ────────────────────────────────────────────────────────────────────

export const getUsers = () =>
  api.get('/users').then(r => r.data);

export const addUser = (user) =>
  api.post('/users', user).then(r => r.data);

export const updateUser = (email, updates) =>
  api.put(`/users/${encodeURIComponent(email)}`, updates).then(r => r.data);

export const deleteUser = (email) =>
  api.delete(`/users/${encodeURIComponent(email)}`).then(r => r.data);

// ── Enrolment Data ───────────────────────────────────────────────────────────

// key format: "{email}#{year}-{month}"  e.g. "john@org.com#2025-Jun"
export const getData = (email, year, month) =>
  api.get(`/data/${encodeURIComponent(`${email}#${year}-${month}`)}`).then(r => r.data);

// branchId provided (personal per-location saves, and Team View's own direct Inquiry edit) →
// body is { branchId, payload }, matching putDataEntry's Stage 5 contract (merges into
// payload[courseName][branchId] server-side). branchId omitted → body is the raw payload,
// unchanged from before Stage 5 — NOTE: the backend now requires branchId on every write, so
// this no-branchId form will 400 if anything still calls it that way (course structural
// actions no longer do — see updateCourseKeyInEntries below).
export const saveData = (email, year, month, payload, branchId = null) =>
  api.put(`/data/${encodeURIComponent(`${email}#${year}-${month}`)}`, branchId ? { branchId, payload } : payload).then(r => r.data);

// Structural rename/delete of a course's KEY across every dxb-funnel entry, independent of
// location — newName omitted deletes the key entirely, provided renames it. Deliberately
// bypasses saveData/putDataEntry entirely (see updateCourseKeyAcrossEntries in lambda/index.mjs
// for why): a course's name/existence is global, not per-branchId, so there's no single
// branchId a cross-user, cross-location key move could sensibly attach to.
export const updateCourseKeyInEntries = ({ oldName, newName }) =>
  api.post('/data/course-key', { oldName, newName }).then(r => r.data);

export const getTeamData = (year, month) =>
  api.get(`/data/team/${year}-${month}`).then(r => r.data);

// All-time (every user, every intake) "courseName#branchId" pairs with any real, non-zero
// entered data — used to keep a now-disabled course's row visible in Team View if it was ever
// genuinely used AT THE SPECIFIC LOCATION currently being viewed (or at any location, for
// "All Locations"), regardless of which intake is currently being viewed.
export const getCoursesWithData = () =>
  api.get('/data/courses-with-data').then(r => r.data);

// ── Stages ───────────────────────────────────────────────────────────────────

export const getStages = () =>
  api.get('/stages').then(r => r.data);

export const addStage = (stage) =>
  api.post('/stages', stage).then(r => r.data);

export const updateStage = (name, updates) =>
  api.put(`/stages/${encodeURIComponent(name)}`, updates).then(r => r.data);

export const deleteStage = (name) =>
  api.delete(`/stages/${encodeURIComponent(name)}`).then(r => r.data);

// ── Courses ──────────────────────────────────────────────────────────────────

export const getCourses = () =>
  api.get('/courses').then(r => r.data);

export const addCourse = (course) =>
  api.post('/courses', course).then(r => r.data);

export const updateCourse = (id, updates) =>
  api.put(`/courses/${encodeURIComponent(id)}`, updates).then(r => r.data);

export const deleteCourse = (id) =>
  api.delete(`/courses/${encodeURIComponent(id)}`).then(r => r.data);

// ── Branches ─────────────────────────────────────────────────────────────────

export const getBranches = () =>
  api.get('/branches').then(r => r.data);

export const addBranch = (branch) =>
  api.post('/branches', branch).then(r => r.data);

export const updateBranch = (id, updates) =>
  api.put(`/branches/${encodeURIComponent(id)}`, updates).then(r => r.data);

export const deleteBranch = (id) =>
  api.delete(`/branches/${encodeURIComponent(id)}`).then(r => r.data);

// ── Course-Branches ──────────────────────────────────────────────────────────

export const getCourseBranches = ({ branchId } = {}) =>
  api.get(`/course-branches${branchId ? `?branchId=${encodeURIComponent(branchId)}` : ''}`).then(r => r.data);

// active: true + rowExists: false → idempotent create (POST) — a brand-new course+location
// assignment, never had a disabledFrom to clear. active: true + rowExists: true (re-enabling a
// previously-disabled row) → PUT, explicitly clearing disabledFrom back to null alongside
// active: true — safe as a direct PUT since the row is guaranteed to already exist (POST would
// also work here, but PUT is used so disabledFrom can be cleared in the same call; using PUT
// when rowExists is false would instead write a malformed row missing pk/courseId/branchId,
// per addCourseBranch/updateCourseBranch's differing item-construction in lambda/index.mjs —
// hence branching on rowExists rather than always using one or the other).
// active: false → PUT, active:false plus whatever disabledFrom intake was selected (see
// AdminPage.jsx's disable-intake-picker modal — disabling always carries a real disabledFrom).
export const setCourseBranch = ({ courseId, branchId, active, disabledFrom = null, rowExists = false }) =>
  (active && !rowExists)
    ? api.post('/course-branches', { courseId, branchId }).then(r => r.data)
    : api.put(`/course-branches/${encodeURIComponent(`${courseId}#${branchId}`)}`, { active, disabledFrom }).then(r => r.data);

// ── Targets ──────────────────────────────────────────────────────────────────

// Returns the flat, unaggregated array of { courseId, branchId, email, target } rows for the
// intake — targets are now per course+location+person, so callers aggregate/look up as needed.
export const getTargets = (year, month) =>
  api.get(`/targets?intake=${year}-${month}`).then(r => r.data);

// pk is always the 4-segment courseId#branchId#email#year-month form now — targets are
// per course+location+person+intake, no legacy 2/3-segment form. encodeURIComponent is
// required here (unlike the old form) since the pk itself now always contains an email,
// which needs its own '@'/'.' encoded alongside the '#' separators.
export const setTarget = (courseId, branchId, email, year, month, target) =>
  api.put(`/targets/${encodeURIComponent(`${courseId}#${branchId}#${email}#${year}-${month}`)}`, { target }).then(r => r.data);

// ── Settings ─────────────────────────────────────────────────────────────────

export const getSetting = (key) =>
  api.get(`/settings/${encodeURIComponent(key)}`).then(r => r.data);

export const putSetting = (key, value) =>
  api.put(`/settings/${encodeURIComponent(key)}`, { value }).then(r => r.data);

// ── Snapshots ────────────────────────────────────────────────────────────────

export const getSnapshots = ({ email, startDate, endDate, intake } = {}) => {
  const params = [];
  if (email)     params.push(`email=${encodeURIComponent(email)}`);
  if (startDate) params.push(`startDate=${encodeURIComponent(startDate)}`);
  if (endDate)   params.push(`endDate=${encodeURIComponent(endDate)}`);
  if (intake)    params.push(`intake=${encodeURIComponent(intake)}`);
  return api.get(`/snapshots${params.length ? `?${params.join('&')}` : ''}`).then(r => r.data);
};

// ── HubSpot Inquiries (DEV ONLY) ─────────────────────────────────────────────

// All three params optional — omitting all of them (the InquirySourcesPage KPI-card layer's
// current usage) returns the full dataset, unfiltered; date-range/course filtering happens at
// VIEW time via these params, not at sync time. Same optional-params-object shape as
// getSnapshots above.
export const getHubspotInquiries = ({ from, to, course } = {}) => {
  const params = [];
  if (from)   params.push(`from=${encodeURIComponent(from)}`);
  if (to)     params.push(`to=${encodeURIComponent(to)}`);
  if (course) params.push(`course=${encodeURIComponent(course)}`);
  return api.get(`/hubspot-inquiries${params.length ? `?${params.join('&')}` : ''}`).then(r => r.data);
};

// ── Weekly Progression Report ───────────────────────────────────────────────

// Manual-trigger for AdminPage's "Send Now" button — calls the same
// sendWeeklyComparisonReport() the eventual EventBridge schedule will call, via the
// dev-testing-tooling endpoint built in Step 4. Sends a REAL email immediately, no
// preview/confirmation step (that decision was made earlier in this feature).
export const sendWeeklyReport = () =>
  api.post('/admin/send-weekly-report').then(r => r.data);
