import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  DeleteCommand,
  ScanCommand,
} from '@aws-sdk/lib-dynamodb';

const client = new DynamoDBClient({});
const ddb    = DynamoDBDocumentClient.from(client);

const USERS_TABLE   = process.env.USERS_TABLE   || 'funnel-users';
const DATA_TABLE    = process.env.DATA_TABLE    || 'dxb-funnel';
const STAGES_TABLE  = process.env.STAGES_TABLE  || 'funnel-stages';
const COURSES_TABLE  = process.env.COURSES_TABLE  || 'funnel-courses';
const TARGETS_TABLE  = process.env.TARGETS_TABLE  || 'funnel-targets';
const BRANCHES_TABLE       = process.env.BRANCHES_TABLE       || 'funnel-branches';
const COURSE_BRANCHES_TABLE = process.env.COURSE_BRANCHES_TABLE || 'funnel-course-branches';
const SNAPSHOTS_TABLE = process.env.SNAPSHOTS_TABLE || 'funnel-snapshots';

const MAIL_SENDER        = process.env.MAIL_SENDER;
const AZURE_TENANT_ID    = process.env.AZURE_TENANT_ID;
const AZURE_CLIENT_ID    = process.env.AZURE_CLIENT_ID;
const AZURE_CLIENT_SECRET = process.env.AZURE_CLIENT_SECRET;

const headers = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'Content-Type,Authorization',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
};

const ok  = (body)         => ({ statusCode: 200,  headers, body: JSON.stringify(body) });
const err = (code, msg)    => ({ statusCode: code, headers, body: JSON.stringify({ error: msg }) });

// Intake period ordering, shared by any course/course-branch "disabled from this intake
// onward" comparison. Intakes only ever run Feb → Jun → Oct within a year (see CLAUDE.md's
// intake period convention), so year is compared first, then position within MONTH_ORDER.
const MONTH_ORDER = ['Feb', 'Jun', 'Oct'];
function isIntakeAtOrAfter(intakeA, intakeB) {
  if (intakeA.year !== intakeB.year) return intakeA.year > intakeB.year;
  return MONTH_ORDER.indexOf(intakeA.month) >= MONTH_ORDER.indexOf(intakeB.month);
}

// ── Router ────────────────────────────────────────────────────────────────────
export const handler = async (event) => {
  const method = event.httpMethod || event.requestContext?.http?.method;
  const path   = event.path || event.rawPath;

  // EventBridge scheduled task
  if (event.task === 'sendReminders') {
    try {
      await sendReminders();
    } catch (e) {
      console.error('sendReminders failed:', e);
    }
    return { success: true };
  }

  if (event.task === 'captureSnapshots') {
    try {
      return await captureSnapshots();
    } catch (e) {
      console.error('captureSnapshots failed:', e);
      return { success: false, error: e.message };
    }
  }

  // CORS preflight
  if (method === 'OPTIONS') return { statusCode: 200, headers, body: '' };

  try {
    // ── Users ─────────────────────────────────────────────────────────────────
    if (path === '/users') {
      if (method === 'GET')  return await getUsers();
      if (method === 'POST') return await addUser(JSON.parse(event.body || '{}'));
    }

    const userMatch = path.match(/^\/users\/(.+)$/);
    if (userMatch) {
      const email = decodeURIComponent(userMatch[1]);
      if (method === 'PUT')    return await updateUser(email, JSON.parse(event.body || '{}'));
      if (method === 'DELETE') return await deleteUserRecord(email);
    }

    // ── Data ──────────────────────────────────────────────────────────────────
    // Structural rename/delete of a course's KEY across every dxb-funnel entry, independent
    // of location — a course's existence/name is global, never per-branchId, so this is
    // intentionally NOT routed through putDataEntry's per-location merge logic (there is no
    // single branchId a cross-user, cross-location key move could sensibly attach to).
    if (path === '/data/course-key') {
      if (method === 'POST') return await updateCourseKeyAcrossEntries(JSON.parse(event.body || '{}'));
    }

    // All-time (every user, every intake) course names with any real, non-zero entered data.
    if (path === '/data/courses-with-data') {
      if (method === 'GET') return await getCoursesWithData();
    }

    const teamMatch = path.match(/^\/data\/team\/(.+)$/);
    if (teamMatch) {
      const intake = decodeURIComponent(teamMatch[1]); // "2025-Jun"
      if (method === 'GET') return await getTeamData(intake);
    }

    const dataMatch = path.match(/^\/data\/(.+)$/);
    if (dataMatch) {
      const key = decodeURIComponent(dataMatch[1]); // "email#year-month"
      if (method === 'GET') return await getDataEntry(key);
      if (method === 'PUT') return await putDataEntry(key, JSON.parse(event.body || '{}'));
    }

    // ── Stages ────────────────────────────────────────────────────────────────
    if (path === '/stages') {
      if (method === 'GET')  return await getStages();
      if (method === 'POST') return await addStage(JSON.parse(event.body || '{}'));
    }

    const stageMatch = path.match(/^\/stages\/(.+)$/);
    if (stageMatch) {
      const stageName = decodeURIComponent(stageMatch[1]);
      if (method === 'PUT')    return await updateStage(stageName, JSON.parse(event.body || '{}'));
      if (method === 'DELETE') return await deleteStage(stageName);
    }

    // ── Courses ───────────────────────────────────────────────────────────────
    if (path === '/courses') {
      if (method === 'GET')  return await getCourses();
      if (method === 'POST') return await addCourse(JSON.parse(event.body || '{}'));
    }

    const courseMatch = path.match(/^\/courses\/(.+)$/);
    if (courseMatch) {
      const id = decodeURIComponent(courseMatch[1]);
      if (method === 'PUT')    return await updateCourse(id, JSON.parse(event.body || '{}'));
      if (method === 'DELETE') return await deleteCourse(id);
    }

    // ── Branches ─────────────────────────────────────────────────────────────
    if (path === '/branches') {
      if (method === 'GET')  return await getBranches();
      if (method === 'POST') return await addBranch(JSON.parse(event.body || '{}'));
    }

    const branchMatch = path.match(/^\/branches\/(.+)$/);
    if (branchMatch) {
      const id = decodeURIComponent(branchMatch[1]);
      if (method === 'PUT')    return await updateBranch(id, JSON.parse(event.body || '{}'));
      if (method === 'DELETE') return await deleteBranch(id);
    }

    // ── Course-Branches ───────────────────────────────────────────────────────
    if (path === '/course-branches') {
      const { branchId, courseId } = event.queryStringParameters || {};
      if (method === 'GET')  return await getCourseBranches({ branchId, courseId });
      if (method === 'POST') return await addCourseBranch(JSON.parse(event.body || '{}'));
    }

    const courseBranchMatch = path.match(/^\/course-branches\/(.+)$/);
    if (courseBranchMatch) {
      const pk = decodeURIComponent(courseBranchMatch[1]);
      if (method === 'PUT')    return await updateCourseBranch(pk, JSON.parse(event.body || '{}'));
      if (method === 'DELETE') return await deleteCourseBranch(pk);
    }

    // ── Targets ───────────────────────────────────────────────────────────────
    if (path === '/targets') {
      const { intake, branchId } = event.queryStringParameters || {};
      if (method === 'GET') return await getTargets(intake, branchId);
    }

    const targetMatch = path.match(/^\/targets\/(.+)$/);
    if (targetMatch) {
      const pk = decodeURIComponent(targetMatch[1]);
      if (method === 'PUT') return await setTarget(pk, JSON.parse(event.body || '{}'));
    }

    // ── Snapshots ─────────────────────────────────────────────────────────────
    if (path === '/snapshots') {
      const { email, startDate, endDate, intake } = event.queryStringParameters || {};
      if (method === 'GET') return await getSnapshots(email, startDate, endDate, intake);
    }

    // ── Settings ──────────────────────────────────────────────────────────────
    const settingsMatch = path.match(/^\/settings\/(.+)$/);
    if (settingsMatch) {
      const key = decodeURIComponent(settingsMatch[1]);
      if (method === 'GET') return await getSettingHandler(key);
      if (method === 'PUT') return await putSettingHandler(key, JSON.parse(event.body || '{}'));
    }

    return err(404, 'Not found');
  } catch (e) {
    console.error(e);
    return err(500, e.message);
  }
};

// ── Users handlers ────────────────────────────────────────────────────────────

async function getUsers() {
  const res = await ddb.send(new ScanCommand({ TableName: USERS_TABLE }));
  return ok(res.Items || []);
}

async function addUser(body) {
  const { name, email, role = 'user', pillars = [], branchIds = [], coursesByBranch = {}, disabled = false } = body;
  if (!email || !name) return err(400, 'name and email required');
  await ddb.send(new PutCommand({
    TableName: USERS_TABLE,
    Item: { email: email.toLowerCase(), name, role, pillars, branchIds, coursesByBranch, disabled, createdAt: new Date().toISOString() },
    ConditionExpression: 'attribute_not_exists(email)',
  }));
  return ok({ success: true });
}

async function updateUser(email, body) {
  const updates = ['name', 'role', 'pillars', 'branchIds', 'coursesByBranch', 'disabled'].filter(k => k in body);
  const newEmail = body.email ? body.email.toLowerCase() : null;
  const emailChanging = newEmail && newEmail !== email.toLowerCase();
  if (updates.length === 0 && !emailChanging) return err(400, 'Nothing to update');

  const existing = await getUser(email);
  const item = {
    ...existing,
    email: emailChanging ? newEmail : email.toLowerCase(),
    ...Object.fromEntries(updates.map(k => [k, body[k]])),
  };

  await ddb.send(new PutCommand({ TableName: USERS_TABLE, Item: item }));
  if (emailChanging) {
    await ddb.send(new DeleteCommand({ TableName: USERS_TABLE, Key: { email: email.toLowerCase() } }));
  }
  return ok({ success: true });
}

async function getUser(email) {
  const res = await ddb.send(new GetCommand({
    TableName: USERS_TABLE,
    Key: { email: email.toLowerCase() },
  }));
  return res.Item || {};
}

async function deleteUserRecord(email) {
  await ddb.send(new DeleteCommand({
    TableName: USERS_TABLE,
    Key: { email: email.toLowerCase() },
  }));
  return ok({ success: true });
}

// ── Data handlers ─────────────────────────────────────────────────────────────
// Key format: "{email}#{year}-{month}"  e.g. "john@org.com#2025-Jun"
// Payload shape (Stage 5): { courseName: { branchId: { stageName: number, ... }, ... }, ... }
// — the same course run in two locations now holds fully independent stage numbers.

async function getDataEntry(key) {
  const res = await ddb.send(new GetCommand({
    TableName: DATA_TABLE,
    Key: { pk: key },
  }));
  return ok(res.Item || null);
}

// body = { branchId, payload: { courseName: { stageName: number, ... }, ... } } — payload
// here is scoped to ONE location (matches how EntryPage's personal switcher will hold only
// the active location's courses in memory). Merges into the existing record at
// payload[courseName][branchId] rather than replacing the whole item, so saving one
// location's numbers never clobbers another location's numbers for the same course (or any
// other course entirely) — this is the reason a save now needs a GetCommand first instead of
// a blind PutCommand like before.
async function putDataEntry(key, body) {
  const { branchId, payload: locationPayload } = body;
  if (!branchId) return err(400, 'branchId required');
  const [emailPart, intake] = key.split('#');

  const existing = await ddb.send(new GetCommand({ TableName: DATA_TABLE, Key: { pk: key } }));
  const mergedPayload = { ...(existing.Item?.payload || {}) };
  Object.entries(locationPayload || {}).forEach(([courseName, stageMap]) => {
    mergedPayload[courseName] = { ...(mergedPayload[courseName] || {}), [branchId]: stageMap };
  });

  await ddb.send(new PutCommand({
    TableName: DATA_TABLE,
    Item: {
      pk:        key,
      email:     emailPart,
      intake:    intake,
      payload:   mergedPayload,
      updatedAt: new Date().toISOString(),
    },
  }));
  return ok({ success: true });
}

async function getTeamData(intake) {
  // Scan all records for this intake period
  // For scale, add a GSI on 'intake' - fine for small teams with scan
  const res = await ddb.send(new ScanCommand({
    TableName:        DATA_TABLE,
    FilterExpression: '#intake = :intake',
    ExpressionAttributeNames:  { '#intake': 'intake' },
    ExpressionAttributeValues: { ':intake': intake },
  }));

  const result = {};
  (res.Items || []).forEach(item => {
    result[item.email] = {
      email:   item.email,
      payload: item.payload,
    };
  });
  return ok(result);
}

// body = { oldName, newName }. newName omitted/falsy → delete the key entirely. Renames or
// removes a course's KEY across every dxb-funnel entry that has one, preserving whatever is
// under it as-is (the full { branchId: { stageName: value } } structure, for every location
// at once) — this is a structural key move/removal, not a stage-value write, so it
// deliberately does not go through putDataEntry at all. Only ever called from Team View's
// "All Locations" edit mode (see EntryPage.jsx), since a course's name/existence isn't a
// per-location concept.
async function updateCourseKeyAcrossEntries(body) {
  const { oldName, newName } = body;
  if (!oldName) return err(400, 'oldName required');

  const res = await ddb.send(new ScanCommand({ TableName: DATA_TABLE }));
  const items = (res.Items || []).filter(item =>
    item.payload && Object.prototype.hasOwnProperty.call(item.payload, oldName)
  );

  await Promise.all(items.map(item => {
    const payload = { ...item.payload };
    const value = payload[oldName];
    delete payload[oldName];
    if (newName) payload[newName] = value;
    return ddb.send(new PutCommand({ TableName: DATA_TABLE, Item: { ...item, payload } }));
  }));

  return ok({ success: true, updated: items.length });
}

// Which course+location pairs have ever had at least one real, non-zero entered value, across
// every user and every intake — a permanent, all-time check (not scoped to any one intake),
// used by Team View to keep a now-disabled course's row visible if it was genuinely used at
// some point in the past AT THAT SPECIFIC LOCATION (a course used only in Dubai must not count
// as "ever had data" while South Africa is being viewed — that was the original, un-scoped
// version's bug: it returned course names with no location info at all, so a course active
// only in Dubai still showed as having "ever had data" everywhere).
// Returns "courseName#branchId" pair strings — course NAME (not id) because dxb-funnel's
// payload is keyed by name, and branchId comes directly from the payload's own nested
// { branchId: { stageName: value } } shape, so no separate courseId/courseName lookup is
// needed here (unlike allCourseBranchActive in EntryPage.jsx, which has to cross-reference
// funnel-course-branches' courseId-keyed rows against the courses table). The frontend derives
// "has data at ANY location" (used for "All Locations") by checking this same pair set against
// every known branchId, rather than the backend returning a second, redundant plain-name set.
// Full unfiltered scan, same pattern as updateCourseKeyAcrossEntries above: this is a
// low-frequency, admin-facing check (course lists don't change constantly), not a hot path, so
// a scan is fine at this scale rather than adding an index for it.
async function getCoursesWithData() {
  const res = await ddb.send(new ScanCommand({ TableName: DATA_TABLE }));
  const pairs = new Set();
  (res.Items || []).forEach(item => {
    Object.entries(item.payload || {}).forEach(([course, byBranch]) => {
      if (!byBranch || typeof byBranch !== 'object') return;
      Object.entries(byBranch).forEach(([branchId, stageMap]) => {
        const hasReal = stageMap && typeof stageMap === 'object' &&
          Object.values(stageMap).some(v => (v || 0) !== 0);
        if (hasReal) pairs.add(`${course}#${branchId}`);
      });
    });
  });
  return ok([...pairs]);
}

// ── Stages handlers ───────────────────────────────────────────────────────────

const DEFAULT_STAGES = [
  { name: 'Inquiry',              order: 0, color: '#3b82f6' },
  { name: 'Lead (Contacted)',     order: 1, color: '#6366f1' },
  { name: 'Lead Connected',       order: 2, color: '#8b5cf6' },
  { name: 'Prospect',             order: 3, color: '#ec4899' },
  { name: 'Hot Prospect',         order: 4, color: '#f59e0b' },
  { name: 'Application Sent',     order: 5, color: '#ef4444' },
  { name: 'Application Received', order: 6, color: '#f97316' },
  { name: 'Enrolled',             order: 7, color: '#22c55e' },
];

async function seedStages() {
  const now = new Date().toISOString();
  await Promise.all(DEFAULT_STAGES.map(s =>
    ddb.send(new PutCommand({
      TableName: STAGES_TABLE,
      Item: { ...s, active: true, createdAt: now },
    }))
  ));
}

async function getStages() {
  const res   = await ddb.send(new ScanCommand({ TableName: STAGES_TABLE }));
  const items = res.Items || [];
  if (items.length === 0) {
    await seedStages();
    return ok(DEFAULT_STAGES.map(s => ({ ...s, active: true })));
  }
  return ok(items.sort((a, b) => a.order - b.order));
}

async function addStage(body) {
  const { name, order, color } = body;
  if (!name || order === undefined) return err(400, 'name and order required');
  const item = { name, order, active: true, createdAt: new Date().toISOString() };
  if (color !== undefined) item.color = color;
  await ddb.send(new PutCommand({
    TableName: STAGES_TABLE,
    Item: item,
    ConditionExpression: 'attribute_not_exists(#n)',
    ExpressionAttributeNames: { '#n': 'name' },
  }));
  return ok({ success: true });
}

async function getStage(name) {
  const res = await ddb.send(new GetCommand({
    TableName: STAGES_TABLE,
    Key: { name },
  }));
  return res.Item || {};
}

async function updateStage(name, body) {
  if (body.newName) {
    const existing = await getStage(name);
    const newItem  = { ...existing, ...body, name: body.newName };
    delete newItem.newName;
    await ddb.send(new PutCommand({ TableName: STAGES_TABLE, Item: newItem }));
    await ddb.send(new DeleteCommand({ TableName: STAGES_TABLE, Key: { name } }));
  } else {
    const existing = await getStage(name);
    const allowed  = ['order', 'active', 'color'];
    const updates  = Object.fromEntries(
      allowed.filter(k => k in body).map(k => [k, body[k]])
    );
    await ddb.send(new PutCommand({
      TableName: STAGES_TABLE,
      Item: { ...existing, ...updates },
    }));
  }
  return ok({ success: true });
}

async function deleteStage(name) {
  await ddb.send(new DeleteCommand({
    TableName: STAGES_TABLE,
    Key: { name },
  }));
  return ok({ success: true });
}

// ── Courses handlers ──────────────────────────────────────────────────────────
//
// active vs disabledFrom (also applies to funnel-course-branches below): `active` is a plain
// boolean, "is this disabled at all, ever" — every existing frontend check (coursesByPillar's
// row filter, Course Availability's checkbox, etc.) reads this today and none of that code is
// being touched in this step. `disabledFrom: { year, month } | null` is the new intake-scoped
// source of truth — null means never disabled; a value means disabled from that intake onward
// (compare against a viewed intake with isIntakeAtOrAfter). `active` is kept as-is rather than
// replaced outright because every existing caller depends on it and this step is deliberately
// schema + backend support only — no frontend intake-picker UI yet, so nothing actually sets
// disabledFrom yet either. Once that UI exists, it should set BOTH fields together (active:
// false alongside a real disabledFrom value) so old and new logic agree; that reconciliation
// is out of scope here since there's nothing yet to reconcile against.

async function getCourses() {
  const res   = await ddb.send(new ScanCommand({ TableName: COURSES_TABLE }));
  const items = res.Items || [];
  const pillarOrder = ['Aviation', 'Built Environment', 'Tech', 'Business'];
  items.sort((a, b) => {
    const pi = pillarOrder.indexOf(a.pillar) - pillarOrder.indexOf(b.pillar);
    return pi !== 0 ? pi : a.order - b.order;
  });
  return ok(items);
}

async function addCourse(body) {
  const { name, pillar } = body;
  if (!name || !pillar) return err(400, 'name and pillar required');
  const existing = await ddb.send(new ScanCommand({
    TableName: COURSES_TABLE,
    FilterExpression: '#p = :p',
    ExpressionAttributeNames:  { '#p': 'pillar' },
    ExpressionAttributeValues: { ':p': pillar },
  }));
  const order = (existing.Items || []).length;
  await ddb.send(new PutCommand({
    TableName: COURSES_TABLE,
    Item: { id: crypto.randomUUID(), name, pillar, order, active: true, createdAt: new Date().toISOString() },
  }));
  return ok({ success: true });
}

async function getCourse(id) {
  const res = await ddb.send(new GetCommand({ TableName: COURSES_TABLE, Key: { id } }));
  return res.Item || {};
}

// disabledFrom: { year, month } | null — intake-scoped disabling; the real source of truth
// for "is this course disabled as of a given intake" once callers start setting it (compare
// with isIntakeAtOrAfter above). `active` is accepted independently alongside it, unchanged
// from before — this endpoint does not derive one from the other. See the note above
// addCourse's default for why: no caller sets disabledFrom yet (the intake-picker UI is a
// separate follow-up), so there's nothing to reconcile against right now; keeping the two
// fields independent here avoids guessing at a derivation the frontend hasn't been built for.
async function updateCourse(id, body) {
  const existing = await getCourse(id);
  const allowed  = ['name', 'pillar', 'order', 'active', 'disabledFrom'];
  const updates  = Object.fromEntries(allowed.filter(k => k in body).map(k => [k, body[k]]));
  await ddb.send(new PutCommand({ TableName: COURSES_TABLE, Item: { ...existing, ...updates } }));
  return ok({ success: true });
}

async function deleteCourse(id) {
  await ddb.send(new DeleteCommand({ TableName: COURSES_TABLE, Key: { id } }));
  return ok({ success: true });
}

// ── Branches handlers ─────────────────────────────────────────────────────────

async function getBranches() {
  const res   = await ddb.send(new ScanCommand({ TableName: BRANCHES_TABLE }));
  const items = res.Items || [];
  items.sort((a, b) => a.order - b.order);
  return ok(items);
}

async function addBranch(body) {
  const { name, order = 0 } = body;
  if (!name) return err(400, 'name required');
  await ddb.send(new PutCommand({
    TableName: BRANCHES_TABLE,
    Item: { id: crypto.randomUUID(), name, order, active: true, createdAt: new Date().toISOString() },
  }));
  return ok({ success: true });
}

async function getBranch(id) {
  const res = await ddb.send(new GetCommand({ TableName: BRANCHES_TABLE, Key: { id } }));
  return res.Item || {};
}

async function updateBranch(id, body) {
  const existing = await getBranch(id);
  const allowed  = ['name', 'order', 'active'];
  const updates  = Object.fromEntries(allowed.filter(k => k in body).map(k => [k, body[k]]));
  await ddb.send(new PutCommand({ TableName: BRANCHES_TABLE, Item: { ...existing, ...updates } }));
  return ok({ success: true });
}

async function deleteBranch(id) {
  await ddb.send(new DeleteCommand({ TableName: BRANCHES_TABLE, Key: { id } }));
  return ok({ success: true });
}

// ── Course-Branches handlers ──────────────────────────────────────────────────

async function getCourseBranches({ branchId, courseId } = {}) {
  const res   = await ddb.send(new ScanCommand({ TableName: COURSE_BRANCHES_TABLE }));
  let items   = res.Items || [];
  if (branchId)  items = items.filter(i => i.branchId === branchId);
  if (courseId)  items = items.filter(i => i.courseId === courseId);
  return ok(items);
}

async function addCourseBranch(body) {
  const { courseId, branchId } = body;
  if (!courseId || !branchId) return err(400, 'courseId and branchId required');
  const pk = `${courseId}#${branchId}`;
  const existing = await ddb.send(new GetCommand({ TableName: COURSE_BRANCHES_TABLE, Key: { pk } }));
  if (existing.Item) {
    // Idempotent: re-activate if it already exists
    await ddb.send(new PutCommand({
      TableName: COURSE_BRANCHES_TABLE,
      Item: { ...existing.Item, active: true },
    }));
  } else {
    await ddb.send(new PutCommand({
      TableName: COURSE_BRANCHES_TABLE,
      Item: { pk, courseId, branchId, active: true, createdAt: new Date().toISOString() },
    }));
  }
  return ok({ success: true });
}

// disabledFrom here is scoped to this specific course+location pair only — see the
// active-vs-disabledFrom note above the Courses handlers section for the full reasoning
// (same rule applies here: active is untouched, disabledFrom is the new intake-scoped field,
// no derivation between them yet since no caller sets disabledFrom until the intake-picker UI exists).
async function updateCourseBranch(pk, body) {
  const res = await ddb.send(new GetCommand({ TableName: COURSE_BRANCHES_TABLE, Key: { pk } }));
  const existing = res.Item || {};
  const allowed  = ['active', 'disabledFrom'];
  const updates  = Object.fromEntries(allowed.filter(k => k in body).map(k => [k, body[k]]));
  await ddb.send(new PutCommand({ TableName: COURSE_BRANCHES_TABLE, Item: { ...existing, ...updates } }));
  return ok({ success: true });
}

async function deleteCourseBranch(pk) {
  await ddb.send(new DeleteCommand({ TableName: COURSE_BRANCHES_TABLE, Key: { pk } }));
  return ok({ success: true });
}

// ── Targets handlers ──────────────────────────────────────────────────────────

// pk is always the 4-segment form now: courseId#branchId#email#year-month — a target is
// per course+location+person+intake. No legacy 2/3-segment format is supported; the table
// is cleared manually before this ships, so there's no old data to parse around.
async function getTargets(intake, branchId) {
  if (!intake) return err(400, 'intake query parameter required');
  const res = await ddb.send(new ScanCommand({
    TableName: TARGETS_TABLE,
    FilterExpression: '#intake = :intake',
    ExpressionAttributeNames:  { '#intake': 'intake' },
    ExpressionAttributeValues: { ':intake': intake },
  }));
  let items = (res.Items || []).map(item => {
    const [courseId, itemBranchId, email] = item.pk.split('#');
    return { ...item, courseId, branchId: itemBranchId, email };
  });
  if (branchId) items = items.filter(i => i.branchId === branchId);
  return ok(items);
}

async function setTarget(pk, body) {
  const [courseId, branchId, email, intake] = pk.split('#');
  await ddb.send(new PutCommand({
    TableName: TARGETS_TABLE,
    Item: {
      pk,
      courseId,
      branchId,
      email,
      intake,
      target:    body.target || 0,
      updatedAt: new Date().toISOString(),
    },
  }));
  return ok({ success: true });
}

// ── Settings handlers ─────────────────────────────────────────────────────────

async function getSetting(key) {
  const res = await ddb.send(new GetCommand({
    TableName: DATA_TABLE,
    Key: { pk: `settings#${key}` },
  }));
  return res.Item || null;
}

async function getSettingHandler(key) {
  const item = await getSetting(key);
  return ok(item);
}

async function putSettingHandler(key, body) {
  await ddb.send(new PutCommand({
    TableName: DATA_TABLE,
    Item: {
      pk: `settings#${key}`,
      value: body.value,
      updatedAt: new Date().toISOString(),
    },
  }));
  return ok({ success: true });
}

// ── Snapshots handlers ────────────────────────────────────────────────────────
// Key format: "{email}#{date}"  e.g. "john@org.com#2026-07-24"

async function getSnapshots(email, startDate, endDate, intake) {
  if (!email) return err(400, 'email query parameter required');
  const res = await ddb.send(new ScanCommand({
    TableName: SNAPSHOTS_TABLE,
    FilterExpression: '#email = :email',
    ExpressionAttributeNames:  { '#email': 'email' },
    ExpressionAttributeValues: { ':email': email },
  }));
  let items = res.Items || [];
  if (startDate) items = items.filter(i => i.date >= startDate);
  if (endDate)   items = items.filter(i => i.date <= endDate);
  if (intake)    items = items.filter(i => i.intake === intake); // omitted → no intake filtering, unchanged behavior
  items.sort((a, b) => a.date.localeCompare(b.date));
  return ok(items);
}

// ── Reminder emails ───────────────────────────────────────────────────────────

async function getGraphToken() {
  const res = await fetch(
    `https://login.microsoftonline.com/${AZURE_TENANT_ID}/oauth2/v2.0/token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type:    'client_credentials',
        client_id:     AZURE_CLIENT_ID,
        client_secret: AZURE_CLIENT_SECRET,
        scope:         'https://graph.microsoft.com/.default',
      }),
    }
  );
  const data = await res.json();
  return data.access_token;
}

async function sendEmail(token, to, name, intakeLabel) {
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 520px;
      margin: 0 auto; padding: 24px;">
      <div style="background: #0f172a; padding: 20px 24px;
        border-radius: 8px 8px 0 0;">
        <h1 style="color: white; font-size: 18px; margin: 0;">
          DXB Enrolment Funnel
        </h1>
        <p style="color: rgba(255,255,255,0.5); font-size: 12px; margin: 4px 0 0;">
          NEXT Education Group
        </p>
      </div>
      <div style="border: 1px solid #e2e8f0; border-top: none;
        padding: 24px; border-radius: 0 0 8px 8px;">
        <p style="color: #0f172a; font-size: 15px;">Hi ${name},</p>
        <p style="color: #475569; font-size: 14px; line-height: 1.6;">
          This is a reminder to update your enrolment funnel data
          for the <strong>${intakeLabel}</strong> intake.
        </p>
        <p style="color: #475569; font-size: 14px; line-height: 1.6;">
          If your numbers haven't changed today, please log in and
          click <strong>"Confirm Daily Update"</strong> to acknowledge
          you have checked the system.
        </p>
        <a href="https://funnel.nexteducationgroup.com"
          style="display: inline-block; margin-top: 16px;
          padding: 12px 24px; background: #2563eb; color: white;
          text-decoration: none; border-radius: 8px; font-size: 14px;
          font-weight: 600;">
          Open DXB Funnel
        </a>
        <p style="color: #94a3b8; font-size: 12px; margin-top: 24px;">
          This is an automated reminder. Please do not reply to this email.
        </p>
      </div>
    </div>
  `;
  await fetch(
    `https://graph.microsoft.com/v1.0/users/${MAIL_SENDER}/sendMail`,
    {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: {
          subject: `Reminder: Update your DXB Funnel - ${intakeLabel}`,
          body: { contentType: 'HTML', content: html },
          from: { emailAddress: { address: MAIL_SENDER, name: 'DXB Funnel' } },
          toRecipients: [{ emailAddress: { address: to, name } }],
        },
        saveToSentItems: false,
      }),
    }
  );
}

async function sendReminders() {
  try {
    const reminderSetting = await getSetting('email-reminders');
    const remindersEnabled = reminderSetting === null
      ? true
      : reminderSetting.value !== false;

    if (!remindersEnabled) {
      console.log('Email reminders are disabled - skipping');
      return;
    }

    const intakeSetting = await getSetting('current-intake');
    if (!intakeSetting?.value?.month || !intakeSetting?.value?.year) {
      console.log('No current-intake setting found - skipping reminders');
      return { success: true, skipped: true };
    }
    const intakeMonth = intakeSetting.value.month;
    const year = intakeSetting.value.year;
    const intakeLabel = `${intakeMonth} ${year}`;
    const todayStr = new Date().toISOString().slice(0, 10); // YYYY-MM-DD

    const usersRes = await ddb.send(new ScanCommand({ TableName: USERS_TABLE }));
    const users = (usersRes.Items || []).filter(u => u.role !== 'admin' && u.role !== 'manager' && !u.disabled);

    const token = await getGraphToken();

    let sent = 0;
    for (const user of users) {
      const pk = `${user.email}#${year}-${intakeMonth}`;
      const dataRes = await ddb.send(new GetCommand({
        TableName: DATA_TABLE,
        Key: { pk },
      }));
      const updatedAt = dataRes.Item?.updatedAt || null;
      const updatedToday = updatedAt && updatedAt.slice(0, 10) === todayStr;

      if (!updatedToday) {
        await sendEmail(token, user.email, user.name, intakeLabel);
        sent++;
        console.log(`Reminder sent to ${user.email}`);
      } else {
        console.log(`${user.email} already updated today - skipping`);
      }
    }

    return ok({ success: true, sent, total: users.length });
  } catch (e) {
    console.error('sendReminders error:', e);
    return err(500, e.message);
  }
}

// ── Snapshot capture ──────────────────────────────────────────────────────────

async function captureSnapshots() {
  const intakeSetting = await getSetting('current-intake');
  if (!intakeSetting?.value?.month || !intakeSetting?.value?.year) {
    console.log('No current-intake setting found - skipping snapshot capture');
    return { success: true, skipped: true };
  }
  const intakeMonth = intakeSetting.value.month;
  const year = intakeSetting.value.year;
  const intake = `${year}-${intakeMonth}`;
  const todayStr = new Date().toISOString().slice(0, 10); // YYYY-MM-DD

  const usersRes = await ddb.send(new ScanCommand({ TableName: USERS_TABLE }));
  // Any active user of any role is eligible — the real filter is "has entry data for
  // this intake" (checked per-user below via the dxb-funnel read), not "is a BD rep".
  const users = (usersRes.Items || []).filter(u => !u.disabled);

  let captured = 0;
  for (const user of users) {
    const dataRes = await ddb.send(new GetCommand({
      TableName: DATA_TABLE,
      Key: { pk: `${user.email}#${intake}` },
    }));
    const payload = dataRes.Item?.payload;
    if (!payload) {
      console.log(`${user.email} has no entry for ${intake} - skipping snapshot`);
      continue;
    }

    await ddb.send(new PutCommand({
      TableName: SNAPSHOTS_TABLE,
      Item: {
        pk:        `${user.email}#${todayStr}`,
        email:     user.email,
        date:      todayStr,
        intake,
        payload,
        createdAt: new Date().toISOString(),
      },
    }));
    captured++;
    console.log(`Snapshot captured for ${user.email}`);
  }

  return { success: true, captured, total: users.length };
}
