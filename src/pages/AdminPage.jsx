import { useState, useEffect, useRef } from 'react';
import { PILLAR_LIST, PILLAR_COLORS, ALLOWED_DOMAINS } from '../constants';
import { getUsers, addUser, updateUser, deleteUser, getSetting, putSetting, getBranches, addBranch, updateBranch, deleteBranch, getCourseBranches, setCourseBranch, sendWeeklyReport } from '../api';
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

const EMPTY_FORM = { name: '', emailPrefix: '', emailDomain: ALLOWED_DOMAINS[0], role: 'user', branchIds: [], coursesByBranch: {} };

// Point 4 decision: unchecking a location discards its already-selected courses from coursesByBranch.
// Flip to `false` to preserve them instead (kept in the object, unused, in case the location gets re-checked later).
const DISCARD_COURSES_ON_LOCATION_UNCHECK = true;

// Toggles a location's membership in a form's branchIds array (used by both the add and edit forms).
function toggleFormLocation(setForm, branchId, checked) {
  setForm(f => {
    const branchIds = checked
      ? [...new Set([...(f.branchIds || []), branchId])]
      : (f.branchIds || []).filter(id => id !== branchId);
    const coursesByBranch = { ...(f.coursesByBranch || {}) };
    if (!checked && DISCARD_COURSES_ON_LOCATION_UNCHECK) delete coursesByBranch[branchId];
    return { ...f, branchIds, coursesByBranch };
  });
}

// Replaces one location's course list in a form's coursesByBranch object, leaving every other location untouched.
function setFormLocationCourses(setForm, branchId, courseIds) {
  setForm(f => ({
    ...f,
    coursesByBranch: { ...(f.coursesByBranch || {}), [branchId]: courseIds },
  }));
}

// Grouped-by-pillar course checklist for a single location — shared by the add form and the edit form,
// and rendered once per checked location in each.
function LocationCourseSection({ locationName, courseIds, onChange, availableCourseIds, loading, coursesByPillar }) {
  const selected = courseIds || [];

  if (loading) {
    return (
      <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 8 }}>
        <span className="spin">⟳</span> Loading…
      </div>
    );
  }

  return (
    <>
      {selected.some(id => !availableCourseIds.has(id)) && (
        <div style={{ fontSize: 11, color: 'var(--amber)', marginTop: 8 }}>
          Some selected programs aren&apos;t offered in this location - review below.
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 8 }}>
        {PILLAR_LIST.map(pillar => {
          const availablePillarCourses = (coursesByPillar[pillar] || [])
            .filter(c => availableCourseIds.has(c.id));
          const pillarCourses = (coursesByPillar[pillar] || []).filter(c =>
            availableCourseIds.has(c.id) || selected.includes(c.id)
          );
          if (pillarCourses.length === 0) return null;
          const allSelected = pillarCourses.length > 0 &&
            pillarCourses.every(c => selected.includes(c.id));
          const someSelected = pillarCourses.some(c => selected.includes(c.id));
          return (
            <div key={pillar} style={{
              border: '1px solid var(--border)',
              borderRadius: 8,
              padding: '10px 12px',
              background: 'var(--surface2)',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', flex: 1 }}>
                  <input
                    type="checkbox"
                    checked={allSelected}
                    ref={el => { if (el) el.indeterminate = someSelected && !allSelected; }}
                    onChange={e => onChange(
                      e.target.checked
                        ? [...new Set([...selected, ...availablePillarCourses.map(c => c.id)])]
                        : selected.filter(id => !pillarCourses.some(c => c.id === id))
                    )}
                  />
                  <span style={{ fontSize: 11, fontWeight: 700, color: PILLAR_COLORS[pillar], textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                    {pillar}
                  </span>
                </label>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 12px' }}>
                {pillarCourses.map(course => {
                  const checked = selected.includes(course.id);
                  const isMismatch = checked && !availableCourseIds.has(course.id);
                  return (
                    <label key={course.id} style={{
                      display: 'flex', alignItems: 'center', gap: 4, fontSize: 12,
                      color: isMismatch ? 'var(--amber)' : 'var(--text2)',
                      cursor: 'pointer', whiteSpace: 'nowrap',
                    }}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={e => onChange(
                          e.target.checked
                            ? [...selected, course.id]
                            : selected.filter(id => id !== course.id)
                        )}
                      />
                      {course.name}
                      {isMismatch && (
                        <span style={{ fontSize: 10, color: 'var(--amber)' }}>
                          (Not offered in {locationName})
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

export default function AdminPage({ appUser, courses, refreshAppUser }) {
  const isMobile = useIsMobile();
  const [users, setUsers]                   = useState([]);
  const [loading, setLoading]               = useState(true);
  const [showAdd, setShowAdd]               = useState(false);
  const [editEmail, setEdit]                = useState(null);
  const [editForm, setEditForm]             = useState({});
  const [addForm, setAddForm]               = useState(EMPTY_FORM);
  const [msg, setMsg]                       = useState(null);
  const [remindersEnabled, setRemindersEnabled] = useState(true);
  const [remindersLoading, setRemindersLoading] = useState(true);
  const [currentIntake, setCurrentIntake] = useState({ month: 'Jun', year: new Date().getFullYear() });
  const [intakeSettingLoading, setIntakeSettingLoading] = useState(true);
  const [weeklyReportSending, setWeeklyReportSending] = useState(false);
  const [branches, setBranches]             = useState([]);
  const [branchesLoading, setBranchesLoading] = useState(true);
  const [showAddBranch, setShowAddBranch]   = useState(false);
  const [addBranchName, setAddBranchName]   = useState('');
  const [editBranchId, setEditBranchId]     = useState(null);
  const [editBranchName, setEditBranchName] = useState('');
  const [availabilityBranchId, setAvailabilityBranchId] = useState(null);
  const [courseBranches, setCourseBranches] = useState([]);
  const [courseBranchesLoading, setCourseBranchesLoading] = useState(false);
  const courseBranchesRequestId = useRef(0);
  const [savingCourseIds, setSavingCourseIds] = useState(new Set());
  // Course Availability's disable-intake-picker modal. Shape when open:
  // { courseIds: [id, ...], label: string (a course name, or "N programs" for a bulk
  // pillar-uncheck), month, year }. Re-enabling (checking a box) never opens this — it's
  // instant, per the requirement that only DISABLING needs an intake to be chosen.
  const [disableModal, setDisableModal] = useState(null);
  const [addFormCourseBranchesByLocation, setAddFormCourseBranchesByLocation] = useState({});
  const [addFormCourseBranchesLoading, setAddFormCourseBranchesLoading] = useState(false);
  const [editFormCourseBranchesByLocation, setEditFormCourseBranchesByLocation] = useState({});
  const [editFormCourseBranchesLoading, setEditFormCourseBranchesLoading] = useState(false);

  const coursesByPillar = PILLAR_LIST.reduce((acc, pillar) => {
    acc[pillar] = (courses || [])
      .filter(c => c.pillar === pillar && c.active !== false)
      .sort((a, b) => a.order - b.order);
    return acc;
  }, {});

  // Course Availability manages per-location rows independently of a course's own GLOBAL
  // active/disabledFrom state — a globally-disabled course can still have real per-location
  // data worth managing, or an admin may want to reverse the global disable, so it must
  // stay visible/manageable here. Deliberately NOT filtered by active like coursesByPillar
  // above, which is used only for the user-assignment picker (LocationCourseSection), where
  // offering a globally-inactive course as a brand-new assignment doesn't make sense.
  const courseAvailabilityByPillar = PILLAR_LIST.reduce((acc, pillar) => {
    acc[pillar] = (courses || [])
      .filter(c => c.pillar === pillar)
      .sort((a, b) => a.order - b.order);
    return acc;
  }, {});

  const activeBranches = (branches || [])
    .filter(b => b.active !== false)
    .sort((a, b) => a.order - b.order);

  const selectedBranchId = availabilityBranchId || activeBranches[0]?.id || null;

  const availableCourseIdsForLocation = (map, branchId) => new Set(
    (map[branchId] || []).filter(cb => cb.active === true).map(cb => cb.courseId)
  );

  const flash = (type, text) => {
    setMsg({ type, text });
    setTimeout(() => setMsg(null), 3000);
  };

  const load = () => {
    setLoading(true);
    getUsers()
      .then(setUsers)
      .catch(() => flash('error', 'Failed to load users'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    getUsers()
      .then(setUsers)
      .catch(() => flash('error', 'Failed to load users'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    getSetting('email-reminders')
      .then(res => {
        setRemindersEnabled(res === null ? true : res.value !== false);
      })
      .catch(() => setRemindersEnabled(true))
      .finally(() => setRemindersLoading(false));
  }, []);

  useEffect(() => {
    getSetting('current-intake')
      .then(res => { if (res?.value) setCurrentIntake(res.value); })
      .catch(() => {})
      .finally(() => setIntakeSettingLoading(false));
  }, []);

  const loadBranches = () => {
    setBranchesLoading(true);
    getBranches()
      .then(setBranches)
      .catch(() => flash('error', 'Failed to load locations'))
      .finally(() => setBranchesLoading(false));
  };

  useEffect(() => {
    loadBranches();
  }, []);

  // Same requestId "latest request wins" guard as EntryPage/TeamPage/DashboardPage's location
  // fetches — without it, switching locations before an earlier fetch resolves can let a
  // slower, now-stale response for a PREVIOUS location land last and silently overwrite
  // courseBranches while a different location is selected.
  useEffect(() => {
    const requestId = ++courseBranchesRequestId.current;
    if (!selectedBranchId) { setCourseBranches([]); return; }
    setCourseBranchesLoading(true);
    getCourseBranches({ branchId: selectedBranchId })
      .then(res => {
        if (requestId !== courseBranchesRequestId.current) return; // superseded by a newer fetch
        setCourseBranches(res);
      })
      .catch(() => { if (requestId === courseBranchesRequestId.current) flash('error', 'Failed to load program availability'); })
      .finally(() => { if (requestId === courseBranchesRequestId.current) setCourseBranchesLoading(false); });
  }, [selectedBranchId]);

  useEffect(() => {
    const ids = addForm.branchIds || [];
    if (ids.length === 0) { setAddFormCourseBranchesByLocation({}); return; }
    setAddFormCourseBranchesLoading(true);
    Promise.all(ids.map(branchId => getCourseBranches({ branchId }).then(res => [branchId, res])))
      .then(entries => setAddFormCourseBranchesByLocation(Object.fromEntries(entries)))
      .catch(() => flash('error', 'Failed to load program availability'))
      .finally(() => setAddFormCourseBranchesLoading(false));
  }, [addForm.branchIds]);

  useEffect(() => {
    const ids = editForm.branchIds || [];
    if (ids.length === 0) { setEditFormCourseBranchesByLocation({}); return; }
    setEditFormCourseBranchesLoading(true);
    Promise.all(ids.map(branchId => getCourseBranches({ branchId }).then(res => [branchId, res])))
      .then(entries => setEditFormCourseBranchesByLocation(Object.fromEntries(entries)))
      .catch(() => flash('error', 'Failed to load program availability'))
      .finally(() => setEditFormCourseBranchesLoading(false));
  }, [editForm.branchIds]);

  const handleRemindersToggle = async (enabled) => {
    setRemindersEnabled(enabled);
    try {
      await putSetting('email-reminders', enabled);
      flash('success', `Email reminders ${enabled ? 'enabled' : 'disabled'}`);
    } catch {
      setRemindersEnabled(!enabled);
      flash('error', 'Failed to update setting');
    }
  };

  const handleIntakeChange = async (month, year) => {
    const newIntake = { month, year };
    setCurrentIntake(newIntake);
    try {
      await putSetting('current-intake', newIntake);
      flash('success', `Current intake set to ${month} ${year}`);
    } catch {
      flash('error', 'Failed to update current intake');
    }
  };

  // Sends immediately, no preview/confirmation step (decided earlier in this feature) — this
  // hits the real POST /admin/send-weekly-report endpoint and sends a real email to whatever
  // is currently in WEEKLY_REPORT_RECIPIENTS (still the Step 3 test address).
  const handleSendWeeklyReport = async () => {
    setWeeklyReportSending(true);
    try {
      const res = await sendWeeklyReport();
      if (res?.success === false) {
        flash('error', res.error || 'Failed to send weekly report');
      } else {
        const recipientCount = res?.recipients?.length ?? 0;
        flash('success', `Sent to ${recipientCount} recipient(s), ${res?.attachments ?? 0} attachment(s)`);
      }
    } catch {
      flash('error', 'Failed to send weekly report');
    } finally {
      setWeeklyReportSending(false);
    }
  };

  // ── Add user ────────────────────────────────────────────────────────────────
  const handleAdd = async () => {
    const { name, emailPrefix, emailDomain, role, branchIds, coursesByBranch } = addForm;
    if (!name.trim() || !emailPrefix.trim()) return flash('error', 'Name and email are required');
    if (!branchIds || branchIds.length === 0) return flash('error', 'Please select a location.');
    const email = `${emailPrefix.trim().toLowerCase()}@${emailDomain || ALLOWED_DOMAINS[0]}`;
    if (users.find(u => u.email === email)) return flash('error', 'User already exists');
    try {
      await addUser({ name: name.trim(), email, role, branchIds, coursesByBranch, disabled: false });
      flash('success', `${name} added`);
      setAddForm(EMPTY_FORM);
      setShowAdd(false);
      load();
    } catch { flash('error', 'Failed to add user'); }
  };

  // ── Edit user ───────────────────────────────────────────────────────────────
  const startEdit = (u) => {
    setEdit(u.email);
    // Split on '@' rather than replacing a hardcoded domain string — a user's real email may
    // be on EITHER allowed domain now, and stripping the wrong hardcoded suffix would silently
    // corrupt the prefix (e.g. leave a trailing "@next.lk" attached to the prefix) for anyone
    // not on nexteducationgroup.com. Falls back to the first allowed domain only in the
    // defensive case of a malformed/unrecognized domain, so the dropdown always has a valid
    // selection.
    const [rawPrefix, rawDomain] = u.email.split('@');
    const matchedDomain = ALLOWED_DOMAINS.includes(rawDomain) ? rawDomain : ALLOWED_DOMAINS[0];
    setEditForm({
      emailPrefix: rawPrefix,
      emailDomain: matchedDomain,
      name: u.name,
      role: u.role,
      coursesByBranch: u.coursesByBranch || {},
      disabled: !!u.disabled,
      branchIds: u.branchIds || [],
    });
  };

  const handleUpdate = async () => {
    if (!editForm.branchIds || editForm.branchIds.length === 0) return flash('error', 'Please select a location.');
    try {
      const { emailPrefix, emailDomain, ...rest } = editForm;
      const newEmail = (emailPrefix || '').trim().toLowerCase() + '@' + (emailDomain || ALLOWED_DOMAINS[0]);
      const payload = { ...rest };
      if (newEmail !== editEmail) payload.email = newEmail;
      await updateUser(editEmail, payload);
      flash('success', 'User updated');
      setEdit(null);
      load();
      // Editing your OWN record (e.g. adding a course to your own coursesByBranch) must
      // refresh the live appUser App.jsx holds, or the change won't show on EntryPage/
      // DashboardPage until a full reload — see refreshAppUser's definition in App.jsx.
      if (editEmail.toLowerCase() === appUser?.email?.toLowerCase()) refreshAppUser?.();
    } catch { flash('error', 'Failed to update user'); }
  };

  // ── Delete user ─────────────────────────────────────────────────────────────
  const handleDelete = async (email) => {
    if (!confirm(`Remove ${email}?`)) return;
    try {
      await deleteUser(email);
      flash('success', 'User removed');
      load();
    } catch { flash('error', 'Failed to remove user'); }
  };

  // ── Toggle disable ──────────────────────────────────────────────────────────
  const handleToggleDisable = async (u) => {
    try {
      await updateUser(u.email, { disabled: !u.disabled });
      flash('success', u.disabled ? 'User enabled' : 'User disabled');
      load();
    } catch { flash('error', 'Failed to update user'); }
  };

  // ── Add location ────────────────────────────────────────────────────────────
  const handleAddBranch = async () => {
    if (!addBranchName.trim()) return flash('error', 'Location name is required');
    try {
      const order = branches.length > 0 ? Math.max(...branches.map(b => b.order ?? 0)) + 1 : 0;
      await addBranch({ name: addBranchName.trim(), order });
      flash('success', `${addBranchName.trim()} added`);
      setAddBranchName('');
      setShowAddBranch(false);
      loadBranches();
    } catch { flash('error', 'Failed to add location'); }
  };

  // ── Rename location ──────────────────────────────────────────────────────────
  const startEditBranch = (b) => {
    setEditBranchId(b.id);
    setEditBranchName(b.name);
  };

  const handleRenameBranch = async () => {
    if (!editBranchName.trim()) return flash('error', 'Location name is required');
    try {
      await updateBranch(editBranchId, { name: editBranchName.trim() });
      flash('success', 'Location updated');
      setEditBranchId(null);
      loadBranches();
    } catch { flash('error', 'Failed to update location'); }
  };

  // ── Toggle location active ──────────────────────────────────────────────────
  const handleToggleBranchActive = async (b) => {
    try {
      await updateBranch(b.id, { active: b.active === false });
      flash('success', b.active === false ? 'Location activated' : 'Location deactivated');
      loadBranches();
    } catch { flash('error', 'Failed to update location'); }
  };

  // ── Delete location ──────────────────────────────────────────────────────────
  const handleDeleteBranch = async (b) => {
    if (!confirm(`Remove ${b.name}?`)) return;
    try {
      await deleteBranch(b.id);
      flash('success', 'Location removed');
      loadBranches();
    } catch { flash('error', 'Failed to remove location'); }
  };

  // ── Toggle course availability at a location ────────────────────────────────
  // Re-enabling (nextActive: true) is instant and always clears disabledFrom back to null —
  // an available course has no "disabled from" intake. Disabling (nextActive: false) always
  // carries a real disabledFrom intake, chosen via the modal below (see openDisableModal/
  // confirmDisable) — nothing calls this with nextActive: false and no disabledFrom.
  const handleToggleCourseBranch = async (courseId, nextActive, disabledFrom = null) => {
    const rowExists = courseBranches.some(cb => cb.courseId === courseId && cb.branchId === selectedBranchId);
    const prevRow = courseBranches.find(cb => cb.courseId === courseId && cb.branchId === selectedBranchId);
    setSavingCourseIds(prev => new Set(prev).add(courseId));
    setCourseBranches(prev => {
      const idx = prev.findIndex(cb => cb.courseId === courseId && cb.branchId === selectedBranchId);
      if (idx === -1) return [...prev, { pk: `${courseId}#${selectedBranchId}`, courseId, branchId: selectedBranchId, active: nextActive, disabledFrom }];
      const copy = [...prev];
      copy[idx] = { ...copy[idx], active: nextActive, disabledFrom };
      return copy;
    });
    try {
      await setCourseBranch({ courseId, branchId: selectedBranchId, active: nextActive, disabledFrom, rowExists });
    } catch {
      setCourseBranches(prev => {
        const idx = prev.findIndex(cb => cb.courseId === courseId && cb.branchId === selectedBranchId);
        if (idx === -1) return prev;
        const copy = [...prev];
        copy[idx] = prevRow ? { ...prevRow } : { ...copy[idx], active: !nextActive };
        return copy;
      });
      flash('error', 'Failed to update program availability');
    } finally {
      setSavingCourseIds(prev => { const copy = new Set(prev); copy.delete(courseId); return copy; });
    }
  };

  // Disabling opens a shared intake-picker modal instead of writing immediately — this is the
  // only entry point that ever calls handleToggleCourseBranch with nextActive: false, so
  // disabledFrom is always a real, admin-chosen value, never omitted.
  const openDisableModal = (courseIds, label) => {
    setDisableModal({ courseIds, label, month: currentIntake.month, year: currentIntake.year });
  };

  const confirmDisable = () => {
    if (!disableModal) return;
    const { courseIds, month, year } = disableModal;
    setDisableModal(null);
    courseIds.forEach(courseId => handleToggleCourseBranch(courseId, false, { month, year }));
  };

  // ── Toggle all courses in a pillar's availability at a location ─────────────
  // Checking applies to every course in the pillar instantly, same as a single checkbox —
  // legitimately creates rows for previously-untouched courses. Unchecking never invents a
  // phantom row for a course that was never assigned here (same invariant as a single
  // checkbox) — only courses that already have a row go through ONE shared intake-picker
  // modal, applied to all of them together on confirm.
  const handleToggleAllCourseBranchesInPillar = (pillar, nextActive) => {
    const pillarCourses = courseAvailabilityByPillar[pillar] || [];
    if (nextActive) {
      pillarCourses.forEach(course => handleToggleCourseBranch(course.id, true));
      return;
    }
    const targets = pillarCourses.filter(course => courseBranches.some(cb => cb.courseId === course.id && cb.branchId === selectedBranchId));
    if (targets.length === 0) return;
    openDisableModal(targets.map(c => c.id), `${targets.length} program${targets.length !== 1 ? 's' : ''}`);
  };

  // Second, independent gate on top of App.jsx's own routing check (which already
  // renders EntryPage instead of this component for anyone but an admin) — same
  // defense-in-depth precedent already used by ProgressionReportPage.jsx's own
  // `if (!isAdminOrManager) return null;`. Managers no longer get any access to user
  // management/Manage Locations/Course Availability, all of which live only inside this
  // component — this guard is what stops them even if some future routing change ever
  // let currentPage === 'admin' reach here for a non-admin.
  if (appUser?.role !== 'admin') return null;

  if (loading) {
    return (
      <div className="page-body" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 300 }}>
        <div style={{ color: 'var(--text3)', fontSize: 13 }}><span className="spin">⟳</span> Loading…</div>
      </div>
    );
  }

  return (
    <>
      <div className="page-header">
        <div className="page-title">User Management</div>
        <div className="page-subtitle">
          Authorised staff who can sign in to the DXB Funnel
        </div>
      </div>

      <div className="page-body" style={{ padding: isMobile ? '16px' : undefined }}>
        <div className="card" style={{ marginBottom: 20, padding: '16px 20px' }}>
          <div style={{
            display: 'flex', alignItems: 'center',
            justifyContent: 'space-between',
          }}>
            <div>
              <div style={{
                fontSize: 13, fontWeight: 700, color: 'var(--text)',
                marginBottom: 2,
              }}>
                Daily Email Reminders
              </div>
              <div style={{ fontSize: 12, color: 'var(--text2)' }}>
                BD team receive a reminder at 4:30pm if they have not
                updated their funnel data that day (Tue-Sat)
              </div>
            </div>
            {remindersLoading ? (
              <span style={{ fontSize: 12, color: 'var(--text3)' }}>
                Loading…
              </span>
            ) : (
              <label style={{
                display: 'flex', alignItems: 'center',
                gap: 8, cursor: 'pointer',
              }}>
                <span style={{
                  fontSize: 12, fontWeight: 600,
                  color: remindersEnabled ? 'var(--green)' : 'var(--text3)',
                  textTransform: 'uppercase', letterSpacing: '0.5px',
                }}>
                  {remindersEnabled ? 'On' : 'Off'}
                </span>
                <div style={{ position: 'relative', width: 36, height: 20 }}>
                  <input
                    type="checkbox"
                    checked={remindersEnabled}
                    onChange={e => handleRemindersToggle(e.target.checked)}
                    style={{ opacity: 0, width: 0, height: 0, position: 'absolute' }}
                  />
                  <span style={{
                    position: 'absolute', inset: 0,
                    background: remindersEnabled ? 'var(--green)' : 'var(--border2)',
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
                    left: remindersEnabled ? 18 : 2,
                    transition: 'left 0.2s',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                  }} />
                </div>
              </label>
            )}
          </div>

          <hr className="divider" />

          <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
            <div style={{ minWidth: 160 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', marginBottom: 2 }}>
                Current Intake Period
              </div>
              <div style={{ fontSize: 12, color: 'var(--text2)' }}>
                Default intake shown to all users on login
              </div>
            </div>
            {intakeSettingLoading ? (
              <span style={{ fontSize: 12, color: 'var(--text3)' }}>Loading…</span>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {['Feb', 'Jun', 'Oct'].map(m => (
                  <button
                    key={m}
                    onClick={() => handleIntakeChange(m, currentIntake.year)}
                    style={{
                      padding: '4px 12px',
                      fontSize: 11,
                      fontWeight: 600,
                      fontFamily: 'var(--font)',
                      borderRadius: 100,
                      border: currentIntake.month === m ? 'none' : '1px solid var(--border2)',
                      background: currentIntake.month === m ? 'var(--accent)' : 'transparent',
                      color: currentIntake.month === m ? '#fff' : 'var(--text2)',
                      cursor: 'pointer',
                      transition: 'all 0.15s',
                    }}
                  >
                    {m}
                  </button>
                ))}
                <select
                  value={currentIntake.year}
                  onChange={e => handleIntakeChange(currentIntake.month, Number(e.target.value))}
                  style={{
                    width: 80,
                    padding: '4px 8px',
                    fontSize: 11,
                    fontWeight: 600,
                    fontFamily: 'var(--font)',
                    borderRadius: 100,
                    border: '1px solid var(--border2)',
                    background: 'transparent',
                    color: 'var(--text2)',
                    cursor: 'pointer',
                    textAlign: 'center',
                    appearance: 'none',
                    backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%2394a3b8' stroke-width='2'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E\")",
                    backgroundRepeat: 'no-repeat',
                    backgroundPosition: 'right 8px center',
                    paddingRight: 24,
                  }}
                >
                  {(() => {
                    const CY = new Date().getFullYear();
                    const opts = [];
                    for (let y = 2026; y <= CY + 1; y++) opts.push(y);
                    return opts.map(y => <option key={y} value={y}>{y}</option>);
                  })()}
                </select>
              </div>
            )}
          </div>

          <hr className="divider" />

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', marginBottom: 2 }}>
                Weekly Progression Report
              </div>
              <div style={{ fontSize: 12, color: 'var(--text2)' }}>
                Manually send the weekly funnel comparison report (Last Friday vs. This Thursday) to the configured recipients
              </div>
            </div>
            <button
              className="btn btn-primary"
              disabled={weeklyReportSending}
              onClick={handleSendWeeklyReport}
            >
              {weeklyReportSending ? (<><span className="spin">⟳</span> Sending…</>) : 'Send Now'}
            </button>
          </div>
        </div>

        <div className="two-col two-col-70-30">
        <div>
        <div className="section-header">
          <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)' }}>Users</div>
          <button className="btn btn-primary" onClick={() => setShowAdd(true)}>
            + Add User
          </button>
        </div>
        <div className="user-list">
          {[...users].sort((a, b) => a.name.localeCompare(b.name)).map(u => {
            const isMe      = u.email === appUser?.email;
            const isEditing = editEmail === u.email;
            const allCourseIds = [...new Set(Object.values(u.coursesByBranch || {}).flat())];
            const courseCount = allCourseIds.length;
            const pillarCount = [...new Set(
              allCourseIds
                .map(id => (courses || []).find(c => c.id === id)?.pillar)
                .filter(Boolean)
            )].length;
            const userBranches = (u.branchIds || [])
              .map(id => branches.find(b => b.id === id))
              .filter(Boolean);

            return (
              <div key={u.email} className="user-card" style={{ opacity: u.disabled ? 0.6 : 1, flexWrap: isMobile ? 'wrap' : 'nowrap' }}>
                {/* Avatar */}
                <div style={{
                  width: 36,
                  height: 36,
                  borderRadius: '50%',
                  background: avatarColor(u.name),
                  color: '#fff',
                  fontSize: 12,
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                  userSelect: 'none',
                }}>
                  {getInitials(u.name)}
                </div>

                {/* Info / Edit form */}
                <div className="user-card-info">
                  {isEditing ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <div className="form-group" style={{ marginBottom: 8 }}>
                        <label className="form-label">Email</label>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <input
                            className="form-input"
                            style={{ flex: 1 }}
                            value={editForm.emailPrefix || ''}
                            onChange={e => setEditForm(f => ({ ...f, emailPrefix: e.target.value }))}
                            placeholder="email.prefix"
                          />
                          <span style={{ color: 'var(--text3)', fontSize: 12 }}>@</span>
                          <select
                            className="form-input"
                            style={{ width: 'auto' }}
                            value={editForm.emailDomain || ALLOWED_DOMAINS[0]}
                            onChange={e => setEditForm(f => ({ ...f, emailDomain: e.target.value }))}
                          >
                            {ALLOWED_DOMAINS.map(d => <option key={d} value={d}>{d}</option>)}
                          </select>
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <input
                          className="form-input"
                          style={{ flex: 1 }}
                          value={editForm.name}
                          onChange={e => setEditForm(f => ({ ...f, name: e.target.value }))}
                          placeholder="Full name"
                        />
                        <select
                          className="form-select"
                          style={{ width: 120 }}
                          value={editForm.role}
                          onChange={e => setEditForm(f => ({ ...f, role: e.target.value }))}
                        >
                          <option value="user">User</option>
                          <option value="manager">Manager</option>
                          <option value="admin">Admin</option>
                        </select>
                      </div>
                      <div className="form-group" style={{ marginBottom: 0 }}>
                        <label className="form-label">Locations</label>
                        {activeBranches.length === 0 ? (
                          <div style={{ fontSize: 12, color: 'var(--text3)' }}>
                            No locations available - add one in Manage Locations first
                          </div>
                        ) : (
                          <>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                              {activeBranches.map(b => (
                                <label key={b.id} style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13, color: 'var(--text2)' }}>
                                  <input
                                    type="checkbox"
                                    checked={(editForm.branchIds || []).includes(b.id)}
                                    onChange={e => toggleFormLocation(setEditForm, b.id, e.target.checked)}
                                  />
                                  {b.name}
                                </label>
                              ))}
                            </div>
                            {(editForm.branchIds || []).length === 0 && (
                              <div style={{ fontSize: 11, color: 'var(--amber)', marginTop: 4 }}>
                                No locations assigned yet - please select at least one.
                              </div>
                            )}
                          </>
                        )}
                      </div>
                      {editForm.role !== '' && (editForm.branchIds || []).length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                          {activeBranches.filter(b => (editForm.branchIds || []).includes(b.id)).map(b => (
                            <div key={b.id}>
                              <div className="form-label" style={{ marginBottom: 4 }}>{b.name} - Program Access</div>
                              <LocationCourseSection
                                locationName={b.name}
                                courseIds={editForm.coursesByBranch?.[b.id] || []}
                                onChange={ids => setFormLocationCourses(setEditForm, b.id, ids)}
                                availableCourseIds={availableCourseIdsForLocation(editFormCourseBranchesByLocation, b.id)}
                                loading={editFormCourseBranchesLoading}
                                coursesByPillar={coursesByPillar}
                              />
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                      <div className="user-card-name">
                        {u.name}
                        {isMe && <span className="badge badge-blue" style={{ marginLeft: 8 }}>You</span>}
                        {u.disabled && <span className="badge badge-gray" style={{ marginLeft: 8 }}>Disabled</span>}
                      </div>
                      <div className="user-card-email">{u.email}</div>
                      <div className="user-card-pillars">
                        {u.role === 'admin' && allCourseIds.length === 0 ? (
                          <span className="badge badge-blue">Full Access</span>
                        ) : (
                          <span className="badge badge-gray">
                            {courseCount} program{courseCount !== 1 ? 's' : ''}{pillarCount > 0 ? ` across ${pillarCount} pillar${pillarCount !== 1 ? 's' : ''}` : ''}
                          </span>
                        )}
                        <span className="badge" style={{
                          marginLeft: 4,
                          background: ({ admin: '#F59E0B', manager: '#7c3aed', user: '#3B82F6' }[u.role] || '#3B82F6') + '22',
                          color: { admin: '#F59E0B', manager: '#7c3aed', user: '#3B82F6' }[u.role] || '#3B82F6',
                          border: `1px solid ${({ admin: '#F59E0B', manager: '#7c3aed', user: '#3B82F6' }[u.role] || '#3B82F6')}44`,
                        }}>
                          {u.role}
                        </span>
                        {userBranches.length > 0 ? (
                          userBranches.map(b => (
                            <span key={b.id} className="badge" style={{
                              marginLeft: 4,
                              background: '#0d948822',
                              color: '#0d9488',
                              border: '1px solid #0d948844',
                            }}>
                              {b.name}
                            </span>
                          ))
                        ) : (
                          <span className="badge badge-gray" style={{ marginLeft: 4 }}>Unassigned</span>
                        )}
                      </div>
                    </>
                  )}
                </div>

                {/* Actions */}
                {/* Mobile: 3 buttons (Edit/Disable/Remove) side by side was cramped on a
                    narrow screen — stack them vertically instead, still anchored to the
                    card's right edge via flexShrink:0 on this container. A 1-button card
                    (Edit-only, the "You" row) renders identically either way since there's
                    nothing to stack. Desktop keeps the original horizontal row (the class's
                    own flex-direction default). */}
                <div className="user-card-actions" style={{ flexShrink: 0, flexDirection: isMobile ? 'column' : 'row', alignItems: isMobile ? 'flex-end' : 'center' }}>
                  {isEditing ? (
                    <>
                      <button className="btn btn-primary btn-sm" onClick={handleUpdate} disabled={activeBranches.length === 0}>Save</button>
                      <button className="btn btn-secondary btn-sm" onClick={() => setEdit(null)}>Cancel</button>
                    </>
                  ) : (
                    <>
                      <button className="btn btn-secondary btn-sm" onClick={() => startEdit(u)}>Edit</button>
                      {!isMe && (
                        <>
                          <button
                            className="btn btn-secondary btn-sm"
                            onClick={() => handleToggleDisable(u)}
                          >
                            {u.disabled ? 'Enable' : 'Disable'}
                          </button>
                          <button className="btn btn-danger btn-sm" onClick={() => handleDelete(u.email)}>
                            Remove
                          </button>
                        </>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {users.length === 0 && (
          <div className="empty-state">
            <div className="empty-state-icon">👥</div>
            <div className="empty-state-text">No users yet. Add one above.</div>
          </div>
        )}
        </div>

        <div>
          <div className="section-header">
            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)' }}>Locations</div>
            <button className="btn btn-primary" onClick={() => setShowAddBranch(true)}>
              + Add Location
            </button>
          </div>

          {branchesLoading ? (
            <div style={{ color: 'var(--text3)', fontSize: 13 }}><span className="spin">⟳</span> Loading…</div>
          ) : (
            <>
              {branches.length > 0 && (
                <div className="card" style={{ padding: 0 }}>
                  {branches.slice().sort((a, b) => a.order - b.order).map((b, idx, arr) => {
                    const isEditingBranch = editBranchId === b.id;
                    const branchUserCount = users.filter(u => (u.branchIds || []).includes(b.id)).length;
                    return (
                      <div
                        key={b.id}
                        style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                          gap: 12, padding: '12px 16px',
                          borderBottom: idx === arr.length - 1 ? 'none' : '1px solid var(--border)',
                        }}
                      >
                        {isEditingBranch ? (
                          <>
                            <input
                              className="form-input"
                              style={{ flex: 1 }}
                              value={editBranchName}
                              onChange={e => setEditBranchName(e.target.value)}
                              onKeyDown={e => {
                                if (e.key === 'Enter') handleRenameBranch();
                                if (e.key === 'Escape') setEditBranchId(null);
                              }}
                              autoFocus
                            />
                            <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                              <button className="btn btn-primary btn-sm" onClick={handleRenameBranch}>Save</button>
                              <button className="btn btn-secondary btn-sm" onClick={() => setEditBranchId(null)}>Cancel</button>
                            </div>
                          </>
                        ) : (
                          <>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                              <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{b.name}</span>
                              <span style={{ fontSize: 11, color: 'var(--text3)' }}>
                                · {branchUserCount} user{branchUserCount !== 1 ? 's' : ''}
                              </span>
                              {b.active === false && <span className="badge badge-gray">Inactive</span>}
                            </div>
                            <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                              <button className="btn btn-secondary btn-sm" onClick={() => startEditBranch(b)}>Rename</button>
                              <button className="btn btn-secondary btn-sm" onClick={() => handleToggleBranchActive(b)}>
                                {b.active === false ? 'Activate' : 'Deactivate'}
                              </button>
                              <button className="btn btn-danger btn-sm" onClick={() => handleDeleteBranch(b)}>Remove</button>
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {branches.length === 0 && (
                <div className="empty-state">
                  <div className="empty-state-text">No locations yet. Add one above.</div>
                </div>
              )}
            </>
          )}
        </div>
        </div>

        {appUser?.role === 'admin' && (
          <div className="card" style={{ marginTop: 20, padding: '16px 20px' }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', marginBottom: 2 }}>
              Course Availability
            </div>
            <div style={{ fontSize: 12, color: 'var(--text2)', marginBottom: 12 }}>
              Choose which programs are offered at each location
            </div>

            {activeBranches.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--text3)' }}>
                Add a location first in Manage Locations above
              </div>
            ) : (
              <>
                <div className="form-group" style={{ maxWidth: 280, marginBottom: 0 }}>
                  <label className="form-label">Location</label>
                  <select
                    className="form-select"
                    value={selectedBranchId || ''}
                    onChange={e => setAvailabilityBranchId(e.target.value)}
                  >
                    {activeBranches.map(b => (
                      <option key={b.id} value={b.id}>{b.name}</option>
                    ))}
                  </select>
                </div>

                {courseBranchesLoading ? (
                  <div style={{ color: 'var(--text3)', fontSize: 13, marginTop: 12 }}>
                    <span className="spin">⟳</span> Loading…
                  </div>
                ) : (
                  <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 12, marginTop: 12 }}>
                    {PILLAR_LIST.map(pillar => {
                      const pillarCourses = courseAvailabilityByPillar[pillar] || [];
                      if (pillarCourses.length === 0) return null;
                      const allAvailable = pillarCourses.length > 0 &&
                        pillarCourses.every(c => courseBranches.find(cb => cb.courseId === c.id && cb.branchId === selectedBranchId)?.active === true);
                      return (
                        <div key={pillar} style={{
                          border: '1px solid var(--border)',
                          borderRadius: 8,
                          padding: '10px 12px',
                          background: 'var(--surface2)',
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                            <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', flex: 1 }}>
                              <input
                                type="checkbox"
                                checked={allAvailable}
                                onChange={e => handleToggleAllCourseBranchesInPillar(pillar, e.target.checked)}
                              />
                              <span style={{ fontSize: 11, fontWeight: 700, color: PILLAR_COLORS[pillar], textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                                {pillar}
                              </span>
                            </label>
                          </div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 12px' }}>
                            {pillarCourses.map(course => {
                              const isAvailable = courseBranches.find(cb => cb.courseId === course.id && cb.branchId === selectedBranchId)?.active === true;
                              const isSaving = savingCourseIds.has(course.id);
                              const isGloballyDisabled = course.active === false;
                              return (
                                <label key={course.id} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, color: isGloballyDisabled ? 'var(--text3)' : 'var(--text2)', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                                  <input
                                    type="checkbox"
                                    checked={isAvailable}
                                    disabled={isSaving}
                                    onChange={e => e.target.checked
                                      ? handleToggleCourseBranch(course.id, true)
                                      : openDisableModal([course.id], course.name)}
                                  />
                                  {course.name}
                                  {isGloballyDisabled && <span style={{ fontSize: 10, color: 'var(--text3)', fontStyle: 'italic' }}>(globally disabled)</span>}
                                  {isSaving && <span style={{ fontSize: 10, color: 'var(--text3)' }}>(saving…)</span>}
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Add user modal */}
      {showAdd && (
        <div className="modal-overlay" onClick={e => e.target === e.currentTarget && setShowAdd(false)}>
          <div className="modal">
            <div className="modal-header">
              <span className="modal-title">Add User</span>
              <button className="btn btn-icon btn-secondary" onClick={() => setShowAdd(false)}>✕</button>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label className="form-label">Full Name</label>
                <input
                  className="form-input"
                  value={addForm.name}
                  onChange={e => setAddForm(f => ({ ...f, name: e.target.value }))}
                  placeholder="e.g. John Smith"
                />
              </div>
              <div className="form-group">
                <label className="form-label">Email</label>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input
                    className="form-input"
                    value={addForm.emailPrefix}
                    onChange={e => setAddForm(f => ({ ...f, emailPrefix: e.target.value }))}
                    placeholder="john.smith"
                    style={{ flex: 1 }}
                  />
                  <span style={{ color: 'var(--text3)', fontSize: 12 }}>@</span>
                  <select
                    className="form-input"
                    style={{ width: 'auto' }}
                    value={addForm.emailDomain || ALLOWED_DOMAINS[0]}
                    onChange={e => setAddForm(f => ({ ...f, emailDomain: e.target.value }))}
                  >
                    {ALLOWED_DOMAINS.map(d => <option key={d} value={d}>{d}</option>)}
                  </select>
                </div>
              </div>
              <div className="form-group">
                <label className="form-label">Role</label>
                <select
                  className="form-select"
                  value={addForm.role}
                  onChange={e => setAddForm(f => ({ ...f, role: e.target.value }))}
                >
                  <option value="user">User</option>
                  <option value="manager">Manager</option>
                  <option value="admin">Admin</option>
                </select>
              </div>
              <div className="form-group">
                <label className="form-label">Locations</label>
                {activeBranches.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--text3)' }}>
                    No locations available - add one in Manage Locations first
                  </div>
                ) : (
                  <>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {activeBranches.map(b => (
                        <label key={b.id} style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13, color: 'var(--text2)' }}>
                          <input
                            type="checkbox"
                            checked={(addForm.branchIds || []).includes(b.id)}
                            onChange={e => toggleFormLocation(setAddForm, b.id, e.target.checked)}
                          />
                          {b.name}
                        </label>
                      ))}
                    </div>
                    {(addForm.branchIds || []).length === 0 && (
                      <div style={{ fontSize: 11, color: 'var(--amber)', marginTop: 4 }}>
                        No locations assigned yet - please select at least one.
                      </div>
                    )}
                  </>
                )}
              </div>
              {addForm.role !== '' && (addForm.branchIds || []).length > 0 && (
                <div className="form-group" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  {activeBranches.filter(b => (addForm.branchIds || []).includes(b.id)).map(b => (
                    <div key={b.id}>
                      <div className="form-label" style={{ marginBottom: 4 }}>{b.name} - Program Access</div>
                      <LocationCourseSection
                        locationName={b.name}
                        courseIds={addForm.coursesByBranch?.[b.id] || []}
                        onChange={ids => setFormLocationCourses(setAddForm, b.id, ids)}
                        availableCourseIds={availableCourseIdsForLocation(addFormCourseBranchesByLocation, b.id)}
                        loading={addFormCourseBranchesLoading}
                        coursesByPillar={coursesByPillar}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setShowAdd(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={handleAdd} disabled={activeBranches.length === 0}>Add User</button>
            </div>
          </div>
        </div>
      )}

      {/* Add location modal */}
      {showAddBranch && (
        <div className="modal-overlay" onClick={e => e.target === e.currentTarget && setShowAddBranch(false)}>
          <div className="modal">
            <div className="modal-header">
              <span className="modal-title">Add Location</span>
              <button className="btn btn-icon btn-secondary" onClick={() => setShowAddBranch(false)}>✕</button>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label className="form-label">Location Name</label>
                <input
                  className="form-input"
                  value={addBranchName}
                  onChange={e => setAddBranchName(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') handleAddBranch();
                    if (e.key === 'Escape') setShowAddBranch(false);
                  }}
                  autoFocus
                  placeholder="e.g. Dubai Campus"
                />
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setShowAddBranch(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={handleAddBranch}>Add Location</button>
            </div>
          </div>
        </div>
      )}

      {/* Disable program(s) — intake picker */}
      {disableModal && (
        <div className="modal-overlay" onClick={e => e.target === e.currentTarget && setDisableModal(null)}>
          <div className="modal">
            <div className="modal-header">
              <span className="modal-title">Disable {disableModal.label}</span>
              <button className="btn btn-icon btn-secondary" onClick={() => setDisableModal(null)}>✕</button>
            </div>
            <div className="modal-body">
              <div style={{ fontSize: 13, color: 'var(--text2)', marginBottom: 14 }}>
                From which intake should {disableModal.label} become unavailable at{' '}
                {activeBranches.find(b => b.id === selectedBranchId)?.name || 'this location'}?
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
              <button className="btn btn-primary" onClick={confirmDisable}>Confirm</button>
            </div>
          </div>
        </div>
      )}

      {/* Toast */}
      {msg && (
        <div className={`toast toast-${msg.type === 'error' ? 'error' : 'success'}`}>
          {msg.text}
        </div>
      )}
    </>
  );
}
