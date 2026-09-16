/**
 * Org seats: invite / remove / roles — enforce max_users from plan.
 */
import { ensureCreditSchema, newId } from './creditDb.js';
import { ensureOrgForUser, getPlan } from './entitlementService.js';

export function getOrgSeats(userId) {
  const db = ensureCreditSchema();
  const ent = ensureOrgForUser(userId);
  const members = db
    .prepare(
      `SELECT m.user_id, m.role, m.created_at, u.email
       FROM org_members m
       LEFT JOIN users u ON u.id = m.user_id
       WHERE m.org_id = ?
       ORDER BY m.created_at ASC`,
    )
    .all(ent.orgId);
  const invites = db
    .prepare(`SELECT * FROM org_invites WHERE org_id = ? AND status = 'pending' ORDER BY created_at DESC`)
    .all(ent.orgId);
  return {
    orgId: ent.orgId,
    planId: ent.planId,
    maxUsers: ent.plan.max_users,
    usedSeats: members.length,
    members,
    invites,
    canManage: members.find((m) => m.user_id === userId)?.role === 'owner' || ent.org.owner_user_id === userId,
  };
}

function assertCanManage(userId, orgId) {
  const db = ensureCreditSchema();
  const org = db.prepare('SELECT * FROM organizations WHERE id = ?').get(orgId);
  if (!org) throw Object.assign(new Error('Org không tồn tại'), { status: 404 });
  if (org.owner_user_id === userId) return org;
  const mem = db.prepare(`SELECT role FROM org_members WHERE org_id = ? AND user_id = ?`).get(orgId, userId);
  if (!mem || !['owner', 'admin'].includes(mem.role)) {
    throw Object.assign(new Error('Không có quyền quản lý thành viên'), { status: 403, code: 'ORG_FORBIDDEN' });
  }
  return org;
}

export function inviteOrgMember({ actorUserId, email, role = 'member' }) {
  const db = ensureCreditSchema();
  const ent = ensureOrgForUser(actorUserId);
  assertCanManage(actorUserId, ent.orgId);
  const plan = getPlan(ent.planId);
  const count = db.prepare(`SELECT COUNT(*) AS c FROM org_members WHERE org_id = ?`).get(ent.orgId)?.c || 0;
  const pending = db.prepare(`SELECT COUNT(*) AS c FROM org_invites WHERE org_id = ? AND status = 'pending'`).get(ent.orgId)?.c || 0;
  if (count + pending >= plan.max_users) {
    throw Object.assign(new Error(`Đã đạt giới hạn ${plan.max_users} user của gói.`), {
      status: 403,
      code: 'SEAT_LIMIT',
    });
  }
  const em = String(email || '').toLowerCase().trim();
  if (!em || !em.includes('@')) {
    throw Object.assign(new Error('Email không hợp lệ'), { status: 400 });
  }
  const existingUser = db.prepare('SELECT id FROM users WHERE email = ?').get(em);
  if (existingUser) {
    const already = db.prepare(`SELECT 1 FROM org_members WHERE org_id = ? AND user_id = ?`).get(ent.orgId, existingUser.id);
    if (already) throw Object.assign(new Error('User đã trong org'), { status: 409, code: 'ALREADY_MEMBER' });
  }
  const id = newId('inv');
  const now = new Date().toISOString();
  const safeRole = ['member', 'admin'].includes(role) ? role : 'member';
  db.prepare(
    `INSERT INTO org_invites (id, org_id, email, role, invited_by, status, created_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
  ).run(id, ent.orgId, em, safeRole, actorUserId, now);

  // Auto-accept if user already registered
  if (existingUser) {
    return acceptInvite({ inviteId: id, userId: existingUser.id });
  }
  return { ok: true, inviteId: id, status: 'pending', email: em };
}

export function acceptInvite({ inviteId, userId }) {
  const db = ensureCreditSchema();
  const inv = db.prepare(`SELECT * FROM org_invites WHERE id = ?`).get(inviteId);
  if (!inv || inv.status !== 'pending') {
    throw Object.assign(new Error('Invite không hợp lệ'), { status: 404 });
  }
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user || String(user.email || '').toLowerCase() !== String(inv.email).toLowerCase()) {
    throw Object.assign(new Error('Email không khớp invite'), { status: 403 });
  }
  const org = db.prepare('SELECT * FROM organizations WHERE id = ?').get(inv.org_id);
  const plan = getPlan(org.plan_id);
  const count = db.prepare(`SELECT COUNT(*) AS c FROM org_members WHERE org_id = ?`).get(inv.org_id)?.c || 0;
  if (count >= plan.max_users) {
    throw Object.assign(new Error('Hết slot thành viên'), { status: 403, code: 'SEAT_LIMIT' });
  }
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO org_members (org_id, user_id, role, created_at) VALUES (?, ?, ?, ?)`,
  ).run(inv.org_id, userId, inv.role || 'member', now);
  db.prepare(`UPDATE users SET org_id = ? WHERE id = ?`).run(inv.org_id, userId);
  db.prepare(`UPDATE org_invites SET status = 'accepted', accepted_at = ? WHERE id = ?`).run(now, inviteId);
  return { ok: true, orgId: inv.org_id };
}

export function removeOrgMember({ actorUserId, targetUserId }) {
  const db = ensureCreditSchema();
  const ent = ensureOrgForUser(actorUserId);
  const org = assertCanManage(actorUserId, ent.orgId);
  if (targetUserId === org.owner_user_id) {
    throw Object.assign(new Error('Không thể xóa owner'), { status: 400, code: 'CANNOT_REMOVE_OWNER' });
  }
  if (targetUserId === actorUserId) {
    throw Object.assign(new Error('Không thể tự xóa khi là admin — dùng leave'), { status: 400 });
  }
  db.prepare(`DELETE FROM org_members WHERE org_id = ? AND user_id = ?`).run(ent.orgId, targetUserId);
  db.prepare(`UPDATE users SET org_id = NULL WHERE id = ? AND org_id = ?`).run(targetUserId, ent.orgId);
  return { ok: true };
}

export function setMemberRole({ actorUserId, targetUserId, role }) {
  const db = ensureCreditSchema();
  const ent = ensureOrgForUser(actorUserId);
  const org = assertCanManage(actorUserId, ent.orgId);
  if (targetUserId === org.owner_user_id) {
    throw Object.assign(new Error('Owner giữ role owner'), { status: 400 });
  }
  const safeRole = ['member', 'admin'].includes(role) ? role : 'member';
  const r = db.prepare(`UPDATE org_members SET role = ? WHERE org_id = ? AND user_id = ?`).run(safeRole, ent.orgId, targetUserId);
  if (!r.changes) throw Object.assign(new Error('Thành viên không tồn tại'), { status: 404 });
  return { ok: true, role: safeRole };
}
