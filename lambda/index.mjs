import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  DeleteCommand,
  ScanCommand,
} from '@aws-sdk/lib-dynamodb';
import { generateWeeklyComparisonPdf } from './weeklyReportPdf.mjs';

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
// DEV ONLY for now (see syncHubspotInquiries below) — follows the same no-suffix/PROD-shaped
// fallback convention as every other *_TABLE constant above (CLAUDE.md flags this exact
// mistake as a real bug caught once already for BRANCHES_TABLE/COURSE_BRANCHES_TABLE/
// SNAPSHOTS_TABLE — never hardcode a "-dev" suffix into a fallback default).
const HUBSPOT_INQUIRIES_TABLE = process.env.HUBSPOT_INQUIRIES_TABLE || 'funnel-hubspot-inquiries';

const MAIL_SENDER        = process.env.MAIL_SENDER;
const AZURE_TENANT_ID    = process.env.AZURE_TENANT_ID;
const AZURE_CLIENT_ID    = process.env.AZURE_CLIENT_ID;
const AZURE_CLIENT_SECRET = process.env.AZURE_CLIENT_SECRET;
const HUBSPOT_ACCESS_TOKEN = process.env.HUBSPOT_ACCESS_TOKEN;

// TEMPORARY test recipient for the Weekly Progression Report (Step 3) — swap in the real
// Chairman/CEO/BD Manager addresses once the report's actual output has been confirmed
// correct against real dev data. Deliberately a small literal array here (not an env var)
// per this step's own design choice, so it's trivially easy to find and edit without a
// Lambda console/env-var change — see CLAUDE.md flag/TODO this before Step 4 (the
// EventBridge schedule) ships anywhere near production.
const WEEKLY_REPORT_RECIPIENTS = ['tech2@nexteducationgroup.com', 'kumudu@nexteducationgroup.com'];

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

  if (event.task === 'sendWeeklyReport') {
    try {
      return await sendWeeklyComparisonReport();
    } catch (e) {
      console.error('sendWeeklyComparisonReport failed:', e);
      return { success: false, error: e.message };
    }
  }

  // DEV ONLY (see syncHubspotInquiries's own comment) — no EventBridge schedule created for
  // this yet; callable only via a manual { task: "syncHubspotInquiries" } invocation.
  if (event.task === 'syncHubspotInquiries') {
    try {
      return await syncHubspotInquiries();
    } catch (e) {
      console.error('syncHubspotInquiries failed:', e);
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

    // ── HubSpot Inquiries (DEV ONLY) ──────────────────────────────────────────────
    if (path === '/hubspot-inquiries') {
      const { from, to, course } = event.queryStringParameters || {};
      if (method === 'GET') return await getHubspotInquiries(from, to, course);
    }

    // ── Admin tooling ─────────────────────────────────────────────────────────────
    // Manual trigger for sendWeeklyComparisonReport(), called by AdminPage's "Send Now"
    // button. Sends to WEEKLY_REPORT_RECIPIENTS (see that constant's own comment near the
    // top of this file). DELIBERATELY left with NO auth/role check — a final decision made
    // this session, not a "temporary" gap to close later. Reasoning: only admins are meant
    // to trigger this (via the AdminPage button); actually misusing the raw endpoint
    // directly would require someone to (a) know the API Gateway URL and (b) have enough
    // technical knowledge to construct a manual HTTP request to it — neither is realistic
    // given the current user base (a small team, ~15 people, none with that level of
    // technical capability or motivation). This is a deliberate, assessed risk decision —
    // reassess it if the user base grows or changes in technical sophistication, or if this
    // app is ever deployed for a different organization with a different risk profile. See
    // CLAUDE.md's "KNOWN, DELIBERATE LIMITATION — no backend authorization at all" note for
    // the broader context this decision sits within.
    if (path === '/admin/send-weekly-report') {
      if (method === 'POST') return ok(await sendWeeklyComparisonReport());
    }

    // ── Reports ───────────────────────────────────────────────────────────────
    // ?format=pdf returns the actual PDF (Content-Type: application/pdf, base64-encoded body
    // + isBase64Encoded: true — the standard API Gateway REST API convention for a binary
    // Lambda-proxy response; this is the FIRST binary response this Lambda has ever returned,
    // so there's no prior in-repo precedent to match — this follows AWS's own documented
    // pattern for REST APIs directly). IMPORTANT: the API Gateway resource for this Lambda
    // must have "Binary Media Types" configured to include application/pdf (or */*) for
    // isBase64Encoded to actually take effect — that's a console/infra setting, not something
    // this code can set itself; without it API Gateway will send the base64 TEXT as the body
    // instead of decoding it back to binary. Omitting ?format=pdf (or any other value)
    // preserves the existing JSON response, unchanged from Step 1.
    if (path === '/reports/weekly-comparison') {
      const { branchId, format } = event.queryStringParameters || {};
      if (method === 'GET') {
        if (!branchId) return err(400, 'branchId query parameter required');
        const data = await computeWeeklyComparisonData(branchId);
        if (format === 'pdf') {
          const branch = await getBranch(branchId);
          const stages = await getStagesRaw();
          const pdfBuffer = generateWeeklyComparisonPdf(data, branch.name || branchId, stages);
          return {
            statusCode: 200,
            headers: {
              ...headers,
              'Content-Type': 'application/pdf',
              'Content-Disposition': `attachment; filename="Weekly-Funnel-Comparison_${data.fridayDate}_to_${data.thursdayDate}.pdf"`,
            },
            isBase64Encoded: true,
            body: pdfBuffer.toString('base64'),
          };
        }
        return ok(data);
      }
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

// Raw (non-HTTP-wrapped) stage list — extracted so getWeeklyComparisonData's PDF path (see
// the /reports/weekly-comparison route) can reuse the exact same seed/sort logic getStages()
// already had, for the stage colors generateWeeklyComparisonPdf needs, without going through
// an ok()-wrapped API response.
async function getStagesRaw() {
  const res   = await ddb.send(new ScanCommand({ TableName: STAGES_TABLE }));
  const items = res.Items || [];
  if (items.length === 0) {
    await seedStages();
    return DEFAULT_STAGES.map(s => ({ ...s, active: true }));
  }
  return items.sort((a, b) => a.order - b.order);
}

async function getStages() {
  return ok(await getStagesRaw());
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

// ── HubSpot Inquiries handlers (DEV ONLY — see syncHubspotInquiries's own header comment) ──
// One item per HubSpot CONTACT (not pre-aggregated counter rows anymore — see
// syncHubspotInquiries's own header comment for why): { pk: "contact#<hubspotContactId>",
// hubspotContactId, course, socialSource, rep, date, lastModifiedAt, syncedAt }. This handler
// filters against course/date — both unchanged top-level field names from the old shape, so
// the from/to/course filter logic below needed no changes when the item shape moved to
// per-contact; pk itself is never parsed here either way. No sort key and no GSI exist on this
// table, so date-range/course filtering can't be done via a Query — same Scan-then-filter shape
// as getSnapshots/getTargets above. All three params are OPTIONAL (deliberately — date-range
// filtering happens at VIEW time, not sync time, so "no filter, return everything" must be a
// normal, supported case, not just narrow ranges) — so, unlike getSnapshots' required `email`,
// there's no FilterExpression condition here at all; from/to/course are applied in-memory after
// an unconditional Scan, matching getSnapshots' own optional startDate/endDate/intake filters
// exactly. Returns raw per-contact items, unaggregated — grouping/aggregation (by source, by
// rep, etc.) is the frontend's job, same as before; this endpoint does not aggregate server-side.
async function getHubspotInquiries(from, to, course) {
  const res = await ddb.send(new ScanCommand({ TableName: HUBSPOT_INQUIRIES_TABLE }));
  let items = res.Items || [];
  if (from)   items = items.filter(i => i.date >= from);
  if (to)     items = items.filter(i => i.date <= to);
  if (course) items = items.filter(i => i.course === course);
  items.sort((a, b) => a.date.localeCompare(b.date));
  return ok(items);
}

// ── Weekly comparison report ──────────────────────────────────────────────────
// Step 1 of the Weekly Progression Report feature (Friday funnel meeting):
// aggregation only — no PDF/email/schedule yet. Structurally different from
// ProgressionReportPage's per-person daily report (see CLAUDE.md's "Progression Report"
// section): this aggregates ACROSS ALL USERS, per program, scoped to ONE branchId, comparing
// exactly two snapshot dates (last Friday vs. this Thursday).

// calcForecast/calcVariance ported verbatim from EntryPage.jsx (see CLAUDE.md's Data model
// section) — no Forecast/Variance calculation existed anywhere in this Lambda file before
// this, so this is a straight port, not a new formula. Keep in sync with EntryPage.jsx's
// copies (and the other client-side copies documented in CLAUDE.md) if the formula ever
// changes — there is no shared module between frontend and Lambda.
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

// "This Thursday" = the most recent Thursday at or before today (today itself if today IS
// Thursday); "last Friday" = 6 days before that (a Friday-to-Thursday span is always 6 days).
// Uses the exact same UTC-calendar-date convention as captureSnapshots
// (new Date().toISOString().slice(0,10)) so these dates line up with the pk (email#date)
// captureSnapshots actually wrote, regardless of the Lambda's or any viewer's local timezone.
function getWeeklyComparisonDates() {
  const todayStr = new Date().toISOString().slice(0, 10);
  const today = new Date(`${todayStr}T00:00:00Z`);
  const dayOfWeek = today.getUTCDay(); // Sun=0, Mon=1, ... Thu=4, Fri=5, Sat=6
  const daysSinceThursday = (dayOfWeek - 4 + 7) % 7;
  const thisThursday = new Date(today);
  thisThursday.setUTCDate(thisThursday.getUTCDate() - daysSinceThursday);
  const lastFriday = new Date(thisThursday);
  lastFriday.setUTCDate(lastFriday.getUTCDate() - 6);
  return {
    thursdayDate: thisThursday.toISOString().slice(0, 10),
    fridayDate: lastFriday.toISOString().slice(0, 10),
  };
}

// Sums every snapshot item for the given date into { courseName: { stageName: summedValue } },
// scoped to ONE branchId — mirrors the nested-payload-unwrapping pattern already established
// in ProgressionReportPage.jsx's/TeamPage.jsx's own getCourseStageMap helpers (see CLAUDE.md),
// adapted here to sum ACROSS every user's snapshot for the date rather than reading one
// person's data. No role filter — every active user's snapshot for that date counts, same
// inclusive convention captureSnapshots itself uses (see CLAUDE.md's Lambda snapshot capture
// section) rather than the reminder-email's role==='user'-only filter.
function aggregateSnapshotsForDate(snapshotItems, date, branchId) {
  const agg = {};
  snapshotItems.filter(item => item.date === date).forEach(item => {
    Object.entries(item.payload || {}).forEach(([courseName, byBranch]) => {
      const stageMap = byBranch?.[branchId];
      if (!stageMap) return;
      const acc = agg[courseName] || {};
      Object.entries(stageMap).forEach(([stageName, value]) => {
        acc[stageName] = (acc[stageName] || 0) + (value || 0);
      });
      agg[courseName] = acc;
    });
  });
  return agg;
}

// Raw summed stage values for one program on one date, plus the same Forecast/Variance
// calculations the frontend already shows for this data (see calcForecast/calcVariance above).
function buildStageSummary(stageMap) {
  const s = stageMap || {};
  return {
    inquiry:             s['Inquiry'] || 0,
    leadContacted:       s['Lead (Contacted)'] || 0,
    leadConnected:       s['Lead Connected'] || 0,
    prospect:            s['Prospect'] || 0,
    hotProspect:         s['Hot Prospect'] || 0,
    applicationSent:     s['Application Sent'] || 0,
    applicationReceived: s['Application Received'] || 0,
    approved:            s['Approved'] || 0,
    enrolled:            s['Enrolled'] || 0,
    removed:             s['Removed'] || 0,
    forecast: calcForecast(s),
    variance: calcVariance(s),
  };
}

// Aggregates two funnel-snapshots dates (last Friday, this Thursday) across ALL users, per
// program, scoped to ONE branchId — for the Weekly Progression Report's Friday funnel
// meeting comparison. currentTarget is deliberately labeled "current" (not per-date) since
// funnel-targets has no historical snapshot of its own — see CLAUDE.md's "Per-person,
// per-location targets" section for why a target has no per-date history to compare against.
// Renamed from getWeeklyComparisonData (Step 1) to computeWeeklyComparisonData: this now
// returns the plain data object (no `ok()` HTTP wrapper) so the router (see the
// /reports/weekly-comparison handler below) can reuse the same computed data for either the
// JSON response or, when ?format=pdf is passed, feeding generateWeeklyComparisonPdf — both
// paths need the raw object, only one of them wraps it in JSON. branchId presence is now
// validated once in the router before either path runs, rather than duplicated here.
async function computeWeeklyComparisonData(branchId) {
  const { fridayDate, thursdayDate } = getWeeklyComparisonDates();

  // Single scan covering both dates at once — same low-frequency/no-index tradeoff already
  // made elsewhere in this file (getCoursesWithData, updateCourseKeyAcrossEntries) rather than
  // adding a GSI for what's a once-a-week, admin-facing read.
  const snapshotsRes = await ddb.send(new ScanCommand({
    TableName: SNAPSHOTS_TABLE,
    FilterExpression: '#date IN (:friday, :thursday)',
    ExpressionAttributeNames:  { '#date': 'date' },
    ExpressionAttributeValues: { ':friday': fridayDate, ':thursday': thursdayDate },
  }));
  const snapshotItems = snapshotsRes.Items || [];

  const fridayAgg   = aggregateSnapshotsForDate(snapshotItems, fridayDate, branchId);
  const thursdayAgg = aggregateSnapshotsForDate(snapshotItems, thursdayDate, branchId);

  // Current target per courseId, summed across every contributor currently targeted at this
  // branchId for the CURRENT intake — same aggregation as EntryPage's Team Entry Target
  // column aggregate (getCourseTargetAggregate), just without the localTargets optimistic
  // overlay since this runs server-side against real rows only.
  const targetsByCourseId = {};
  const intakeSetting = await getSetting('current-intake');
  if (intakeSetting?.value?.month && intakeSetting?.value?.year) {
    const intake = `${intakeSetting.value.year}-${intakeSetting.value.month}`;
    const targetsRes = await ddb.send(new ScanCommand({
      TableName: TARGETS_TABLE,
      FilterExpression: '#intake = :intake',
      ExpressionAttributeNames:  { '#intake': 'intake' },
      ExpressionAttributeValues: { ':intake': intake },
    }));
    (targetsRes.Items || []).forEach(item => {
      const [courseId, itemBranchId] = item.pk.split('#');
      if (itemBranchId !== branchId) return;
      targetsByCourseId[courseId] = (targetsByCourseId[courseId] || 0) + (item.target || 0);
    });
  }

  // courseName<->courseId bridge — snapshot payloads are keyed by course NAME (same as
  // dxb-funnel, see getCoursesWithData above), while funnel-targets/funnel-course-branches
  // rows are keyed by courseId.
  const coursesRes = await ddb.send(new ScanCommand({ TableName: COURSES_TABLE }));
  const courses = coursesRes.Items || [];
  const idByName = {};
  const nameById = {};
  const courseByName = {};
  courses.forEach(c => { idByName[c.name] = c.id; nameById[c.id] = c.name; courseByName[c.name] = c; });

  // ROOT set for `programs` is every course AVAILABLE at this branchId (funnel-course-branches
  // — the same source of truth EntryPage.jsx's own course-availability checks use, see
  // CLAUDE.md's Multi-location redesign section), NOT "whichever courses happen to have
  // snapshot data or a target". A course available here with zero data on both dates must
  // still render as a row with 0s (same app-wide convention: a course row is never hidden just
  // because nobody entered data for it that period) — confirmed via a real example: Kenya had
  // 24 courses available via course-branches but this used to only return the 10 that happened
  // to have seeded snapshot data, silently dropping the other 14. Kept deliberately simple per
  // this pass: just "active at this location" (course-branches' own `active` flag) — no
  // disabledFrom-aware chronology like EntryPage.jsx's allCourseBranchActive applies to its
  // "All Locations" sum; that's a bigger design question not yet decided for this report.
  const courseBranchesRes = await ddb.send(new ScanCommand({ TableName: COURSE_BRANCHES_TABLE }));
  const availableCourseIds = new Set(
    (courseBranchesRes.Items || [])
      .filter(cb => cb.branchId === branchId && cb.active !== false)
      .map(cb => cb.courseId)
  );

  const courseNames = new Set();
  availableCourseIds.forEach(courseId => {
    const name = nameById[courseId];
    if (name) courseNames.add(name);
  });
  // Defensive union, not the primary source: a course with real snapshot data or a target but
  // (for whatever reason) no current course-branches row here still shows rather than
  // vanishing — mirrors this app's existing everHadData precedent in spirit.
  Object.keys(fridayAgg).forEach(name => courseNames.add(name));
  Object.keys(thursdayAgg).forEach(name => courseNames.add(name));
  Object.keys(targetsByCourseId).forEach(courseId => {
    const name = nameById[courseId];
    if (name) courseNames.add(name);
  });

  // pillar/order come straight from the same COURSES_TABLE scan already done above (no second
  // fetch, no duplicated lookup logic) — added so generateWeeklyComparisonPdf can group/sort
  // programs by pillar the same way EntryPage.jsx's coursesByPillar does, without needing its
  // own independent courses fetch.
  const programs = [...courseNames].sort().map(courseName => {
    const courseId = idByName[courseName] || courseName;
    const courseRecord = courseByName[courseName];
    return {
      courseId,
      courseName,
      pillar: courseRecord?.pillar ?? null,
      order:  courseRecord?.order ?? 0,
      friday:   buildStageSummary(fridayAgg[courseName]),
      thursday: buildStageSummary(thursdayAgg[courseName]),
      currentTarget: targetsByCourseId[courseId] || 0,
    };
  });

  // intakeMonth/intakeYear reuse the SAME settings#current-intake lookup already done above
  // for the target aggregation — no second fetch, no duplicated logic. Included here so
  // generateWeeklyComparisonPdf's header can show the intake alongside the location without
  // needing its own fetch or an extra parameter threaded through from the caller.
  return {
    branchId, fridayDate, thursdayDate, programs,
    intakeMonth: intakeSetting?.value?.month ?? null,
    intakeYear: intakeSetting?.value?.year ?? null,
  };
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
    // Managers stay fully excluded regardless of assignment (unchanged). Admins are now
    // included too, but only if they have a real course assignment somewhere in
    // coursesByBranch — same "has real assignment" shape already used for manager
    // eligibility elsewhere (e.g. EntryPage.jsx's Confirm Daily Update gate:
    // Object.values(appUser?.coursesByBranch || {}).flat().length > 0) — reused here
    // rather than a new/different assignment check.
    const users = (usersRes.Items || []).filter(u => {
      if (u.disabled || u.role === 'manager') return false;
      if (u.role === 'admin') return Object.values(u.coursesByBranch || {}).flat().length > 0;
      return true;
    });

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

// ── Weekly comparison report email (Step 3) ───────────────────────────────────
// Reuses the exact same Microsoft Graph client-credentials infra as sendReminders above
// (getGraphToken(), same MAIL_SENDER/AZURE_* env vars) — no new auth path. Builds ONE PDF per
// active branch (via computeWeeklyComparisonData + generateWeeklyComparisonPdf, Steps 1-2)
// and sends them all as attachments on a SINGLE email, rather than one email per location.
//
// Attachment size: Microsoft Graph's sendMail JSON-body attachment approach
// (#microsoft.graph.fileAttachment + base64 contentBytes, used here) is documented as safe
// up to roughly 3MB per attachment / ~4MB total request size before you must switch to a
// separate large-file upload session (createUploadSession) instead. This report is table-only
// — no chart image, no logo — and every PDF generated during Step 2's testing came out at
// ~25-35KB raw (~35-47KB once base64-encoded, +33% overhead). Even with several times more
// programs per location than tested, or 10+ branches, this stays two orders of magnitude
// under that 3MB/4MB ceiling — there is no realistic near-term risk here. Re-check this
// comment's assumption if this report ever grows to include embedded images/charts (it
// doesn't today) or the number of branches/programs grows dramatically.
async function sendWeeklyComparisonReport() {
  const branchesRes = await ddb.send(new ScanCommand({ TableName: BRANCHES_TABLE }));
  const branches = (branchesRes.Items || []).filter(b => b.active !== false);
  if (branches.length === 0) {
    console.log('No active branches - skipping weekly comparison report');
    return { success: true, skipped: true, reason: 'no active branches' };
  }

  const stages = await getStagesRaw();

  let fridayDate, thursdayDate;
  const attachments = [];
  for (const branch of branches) {
    const data = await computeWeeklyComparisonData(branch.id);
    fridayDate = data.fridayDate;
    thursdayDate = data.thursdayDate;
    const pdfBuffer = generateWeeklyComparisonPdf(data, branch.name, stages);
    attachments.push({
      '@odata.type': '#microsoft.graph.fileAttachment',
      name: `Weekly-Report-${(branch.name || branch.id).replace(/\s+/g, '-')}-${data.thursdayDate}.pdf`,
      contentType: 'application/pdf',
      contentBytes: pdfBuffer.toString('base64'),
    });
    console.log(`Weekly report PDF built for ${branch.name} (${pdfBuffer.length} bytes)`);
  }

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
        <p style="color: #0f172a; font-size: 15px;">Hi,</p>
        <p style="color: #475569; font-size: 14px; line-height: 1.6;">
          Attached is the Weekly Funnel Comparison Report, comparing
          <strong>${fridayDate}</strong> (last Friday) to
          <strong>${thursdayDate}</strong> (this Thursday) — one PDF per location.
        </p>
        <p style="color: #94a3b8; font-size: 12px; margin-top: 24px;">
          This is an automated report. Please do not reply to this email.
        </p>
      </div>
    </div>
  `;

  const token = await getGraphToken();
  const res = await fetch(
    `https://graph.microsoft.com/v1.0/users/${MAIL_SENDER}/sendMail`,
    {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: {
          subject: `Weekly Funnel Comparison Report - ${fridayDate} vs ${thursdayDate}`,
          body: { contentType: 'HTML', content: html },
          from: { emailAddress: { address: MAIL_SENDER, name: 'DXB Funnel' } },
          toRecipients: WEEKLY_REPORT_RECIPIENTS.map(address => ({ emailAddress: { address } })),
          attachments,
        },
        saveToSentItems: false,
      }),
    }
  );
  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    console.error('Graph sendMail failed:', res.status, bodyText);
    return { success: false, status: res.status, error: bodyText };
  }

  return { success: true, branches: branches.length, attachments: attachments.length, recipients: WEEKLY_REPORT_RECIPIENTS };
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

// ── HubSpot inquiry sync (DEV ONLY — see CLAUDE.md before ever pointing this at prod) ────
// Syncs HubSpot contact data into HUBSPOT_INQUIRIES_TABLE for the new "Inquiry Sources"
// dashboard view (by course/source/rep). Returns a plain { success, ... } object, same
// convention as captureSnapshots/sendWeeklyComparisonReport above (no ok()/err() HTTP
// wrapper — this isn't an HTTP endpoint handler). Unlike captureSnapshots (which lets
// errors propagate to the router's own try/catch), this wraps its ENTIRE body in try/catch
// itself: it isn't wired into the router yet (called directly for manual testing per this
// step's own scope), and it makes external HTTP calls to HubSpot's API that can fail for
// reasons entirely outside AWS/this Lambda's control, so it needs to be safe to call on its
// own without an external try/catch to lean on.
//
// Watermark-based incremental sync: settings#hubspot-last-sync (dxb-funnel-dev table, same
// getSetting()/pk: settings#<key> convention as current-intake/email-reminders above) stores
// the raw ISO lastmodifieddate string of the most recently processed HubSpot contact (NOT
// createdate anymore — see below for why). Missing/null means "process everything" (first
// run). HubSpot's lastmodifieddate is a datetime-typed property — the CRM Search API's GT
// filter needs it as epoch milliseconds, not the ISO string itself, so the stored watermark is
// converted only at filter-build time; the STORED value stays the original ISO string, for
// readability if inspected directly via GET /settings/hubspot-last-sync.
//
// Watermark field changed from createdate to lastmodifieddate (this session): a
// createdate-based watermark can NEVER pick up a contact whose fields were edited after
// creation (e.g. an empty social_source filled in later) — the contact simply falls before the
// watermark forever, even though its data changed. Combined with one-row-per-contact storage
// below (a clean PutCommand overwrite, not an ADD count :inc), re-processing an
// already-synced contact is now safe and correct — an update to that contact's data replaces
// its stored row rather than double-counting it.
//
// Owners API is called exactly ONCE per run (never per-contact) to build an in-memory
// ownerId -> name map — same "don't call an API per-row" discipline as getGraphToken() being
// fetched once per sendReminders() run, not once per user.
async function syncHubspotInquiries() {
  try {
    if (!HUBSPOT_ACCESS_TOKEN) {
      console.error('HUBSPOT_ACCESS_TOKEN not set - skipping HubSpot inquiry sync');
      return { success: false, error: 'HUBSPOT_ACCESS_TOKEN not set' };
    }
    const hubspotHeaders = {
      Authorization: `Bearer ${HUBSPOT_ACCESS_TOKEN}`,
      'Content-Type': 'application/json',
    };

    const watermarkSetting = await getSetting('hubspot-last-sync');
    const watermark = watermarkSetting?.value || null;

    // 1) Owners API, once per run.
    const ownerById = new Map();
    {
      let after;
      do {
        const url = new URL('https://api.hubapi.com/crm/v3/owners');
        url.searchParams.set('limit', '100');
        if (after) url.searchParams.set('after', after);
        const res = await fetch(url, { headers: hubspotHeaders });
        if (!res.ok) throw new Error(`HubSpot Owners API failed: ${res.status} ${await res.text()}`);
        const data = await res.json();
        (data.results || []).forEach(o => {
          // Explicit override: arshaaq@nexteducationgroup.com's HubSpot owner seat is named
          // "London Met by NEXT" in the Owners API (a shared/branded seat label, not this
          // person's real name — confirmed via a real cross-check investigation this
          // session) and shows up as "Arshaaq Ousmand" in the separately-typed `bd` field on
          // individual contacts. Neither matches this person's display name in the funnel
          // app's own user list, which is "Agents" — so this override is applied here, once,
          // at map-build time, rather than duplicated at every place a rep name is read.
          // Deliberately overrides even a contact's own `bd` value for this one owner (see
          // the rep-resolution line below, which checks this BEFORE falling back to `bd`) —
          // confirmed as the intended scope, not just the ownerId-fallback case.
          if ((o.email || '').toLowerCase() === 'arshaaq@nexteducationgroup.com') {
            ownerById.set(String(o.id), 'Agents');
            return;
          }
          const name = [o.firstName, o.lastName].filter(Boolean).join(' ');
          if (name) ownerById.set(String(o.id), name);
        });
        after = data.paging?.next?.after;
      } while (after);
    }

    // 2)-4) Contacts Search API, paginated, ascending by lastmodifieddate, filtered strictly
    // after the watermark (if any) — then write ONE ROW PER CONTACT (keyed by hubspotContactId)
    // via a plain PutCommand overwrite, never an atomic counter. This makes re-processing an
    // already-synced contact (e.g. because it was edited after creation, which is exactly what
    // a lastmodifieddate-based watermark is meant to catch) safe by construction: the new write
    // simply replaces the old row wholesale, with no stale leftover fields and no risk of
    // double-counting anything, since there is no counter to double-increment anymore.
    const properties = ['course', 'social_source', 'bd', 'hubspot_owner_id', 'createdate', 'lastmodifieddate'];
    const filterGroups = watermark
      ? [{ filters: [{ propertyName: 'lastmodifieddate', operator: 'GT', value: String(new Date(watermark).getTime()) }] }]
      : [];

    let processed = 0;
    let latestModifiedDate = watermark;
    let after;
    do {
      const res = await fetch('https://api.hubapi.com/crm/v3/objects/contacts/search', {
        method: 'POST',
        headers: hubspotHeaders,
        body: JSON.stringify({
          limit: 100,
          sorts: [{ propertyName: 'lastmodifieddate', direction: 'ASCENDING' }],
          properties,
          filterGroups,
          ...(after ? { after } : {}),
        }),
      });
      if (!res.ok) throw new Error(`HubSpot contacts search failed: ${res.status} ${await res.text()}`);
      const data = await res.json();
      const contacts = data.results || [];

      for (const contact of contacts) {
        const p = contact.properties || {};
        const course = p.course || 'Unknown';
        const socialSource = p.social_source || 'Unknown';
        // Resolve the owner name first (not last) so the "Agents" override above can win
        // even when `bd` is separately filled in as "Arshaaq Ousmand" for this contact —
        // confirmed as the intended scope for this one owner, not just the ownerId-fallback
        // case. Every other owner falls through to the normal bd-first order unaffected.
        const resolvedOwnerName = ownerById.get(p.hubspot_owner_id);
        const rep = resolvedOwnerName === 'Agents' ? 'Agents' : (p.bd || resolvedOwnerName || 'Unknown');
        const createdate = p.createdate;
        const date = createdate ? createdate.slice(0, 10) : 'Unknown';
        const lastmodifieddate = p.lastmodifieddate;
        // contact.id is a TOP-LEVEL field on each Search API result, not inside .properties —
        // returned automatically on every result regardless of what's in the `properties`
        // array requested above (confirmed against HubSpot's own API response shape).
        const pk = `contact#${contact.id}`;

        await ddb.send(new PutCommand({
          TableName: HUBSPOT_INQUIRIES_TABLE,
          Item: {
            pk,
            hubspotContactId: contact.id,
            course,
            socialSource,
            rep,
            date,
            lastModifiedAt: lastmodifieddate ? new Date(lastmodifieddate).toISOString() : null,
            syncedAt: new Date().toISOString(),
          },
        }));
        processed++;
        if (lastmodifieddate && (!latestModifiedDate || lastmodifieddate > latestModifiedDate)) latestModifiedDate = lastmodifieddate;
      }

      // 5) Advance the watermark after EACH successfully-processed page — not per-contact
      // (would be excessive writes), but deliberately NOT only once at the very end either.
      // If the function fails/throws on some LATER page (timeout, a HubSpot API error, etc.),
      // every EARLIER page has already moved the watermark past its own contacts, so a retry
      // naturally resumes from the failed page onward — it never re-fetches contacts from
      // pages that already succeeded. Re-fetching a contact more than once is harmless now
      // regardless (a PutCommand overwrite, not a counter), but advancing per-page still avoids
      // needless re-work on retry. Only writes when this page actually had contacts to advance
      // past — an empty page must never overwrite a real watermark with a no-op.
      if (contacts.length > 0 && latestModifiedDate) {
        await ddb.send(new PutCommand({
          TableName: DATA_TABLE,
          Item: {
            pk: 'settings#hubspot-last-sync',
            value: latestModifiedDate,
            updatedAt: new Date().toISOString(),
          },
        }));
      }

      after = data.paging?.next?.after;
    } while (after);

    return { success: true, processed, skipped: false };
  } catch (e) {
    console.error('syncHubspotInquiries error:', e);
    return { success: false, error: e.message };
  }
}
