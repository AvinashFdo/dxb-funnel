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

export const saveData = (email, year, month, payload) =>
  api.put(`/data/${encodeURIComponent(`${email}#${year}-${month}`)}`, payload).then(r => r.data);

export const getTeamData = (year, month) =>
  api.get(`/data/team/${year}-${month}`).then(r => r.data);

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

// active: true → idempotent create/reactivate (POST); active: false → deactivate existing row (PUT)
export const setCourseBranch = ({ courseId, branchId, active }) =>
  active
    ? api.post('/course-branches', { courseId, branchId }).then(r => r.data)
    : api.put(`/course-branches/${encodeURIComponent(`${courseId}#${branchId}`)}`, { active: false }).then(r => r.data);

// ── Targets ──────────────────────────────────────────────────────────────────

export const getTargets = (year, month) =>
  api.get(`/targets?intake=${year}-${month}`).then(r => r.data);

// branchId omitted → legacy 2-segment pk (courseId#year-month); provided → 3-segment (courseId#branchId#year-month)
export const setTarget = (courseId, year, month, target, branchId = null) =>
  api.put(`/targets/${encodeURIComponent(branchId ? `${courseId}#${branchId}#${year}-${month}` : `${courseId}#${year}-${month}`)}`, { target }).then(r => r.data);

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
