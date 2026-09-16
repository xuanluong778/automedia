import { Router } from 'express';
import {
  getOrgSeats,
  inviteOrgMember,
  removeOrgMember,
  setMemberRole,
  acceptInvite,
} from '../services/credit/orgSeatsService.js';

function mapErr(res, e) {
  return res.status(e?.status || 400).json({ error: e?.message || 'Error', code: e?.code });
}

export function createOrgRouter() {
  const r = Router();

  r.get('/seats', (req, res) => {
    try {
      res.json({ ok: true, ...getOrgSeats(req.user.id) });
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.post('/invite', (req, res) => {
    try {
      const out = inviteOrgMember({
        actorUserId: req.user.id,
        email: req.body?.email,
        role: req.body?.role || 'member',
      });
      res.json(out);
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.post('/members/remove', (req, res) => {
    try {
      res.json(removeOrgMember({ actorUserId: req.user.id, targetUserId: req.body?.userId }));
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.post('/members/role', (req, res) => {
    try {
      res.json(
        setMemberRole({
          actorUserId: req.user.id,
          targetUserId: req.body?.userId,
          role: req.body?.role,
        }),
      );
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.post('/invites/accept', (req, res) => {
    try {
      res.json(acceptInvite({ inviteId: req.body?.inviteId, userId: req.user.id }));
    } catch (e) {
      mapErr(res, e);
    }
  });

  return r;
}
