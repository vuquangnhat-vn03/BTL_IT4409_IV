const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { dbRun, dbGet, dbAll } = require('../db');
const { authenticateToken, requireController } = require('../middlewares/auth');

const router = express.Router();

const INVITE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateInviteCode() {
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += INVITE_CHARS[crypto.randomInt(0, INVITE_CHARS.length)];
  }
  return code;
}

async function formatRoomMembers(roomId) {
  const rows = await dbAll(
    `SELECT rm.*, d.battery_level AS dev_battery, d.camera_facing AS dev_facing, d.last_ping_at AS dev_ping, d.free_storage_mb
     FROM room_members rm
     LEFT JOIN devices d ON rm.device_id = d.device_id
     WHERE rm.room_id = ?
     ORDER BY rm.joined_at ASC`,
    [roomId]
  );

  const now = Date.now();
  return rows.map((r) => {
    const lastPing = r.dev_ping || r.last_ping_at || now;
    const online = now - lastPing < 20000 ? '1' : '0';
    return {
      member_id: r.member_id,
      room_id: r.room_id,
      user_id: r.user_id,
      device_id: r.device_id,
      camera_name: r.camera_name || 'Remote Cam',
      battery_level: r.dev_battery != null ? r.dev_battery : r.battery_level || 100,
      camera_facing: r.dev_facing || r.camera_facing || 'back',
      free_storage_mb: r.free_storage_mb || 0,
      is_online: online,
      joined_at: r.joined_at,
    };
  });
}

// 10. POST /rooms - create_room (Chỉ Controller, trả lại phòng cũ nếu đang mở)
router.post('/', authenticateToken, requireController, async (req, res) => {
  try {
    const { room_name = 'Phòng quay IT4409', max_members = 8, force_new = false } = req.body || {};
    const maxMem = Number(max_members) || 8;
    if (maxMem < 1 || maxMem > 32) {
      return res.sendError('1004', 'Parameter value is invalid');
    }

    const nowIso = new Date().toISOString();

    if (!force_new) {
      const existingRoom = await dbGet(
        `SELECT * FROM rooms
         WHERE owner_id = ? AND status != 'closed' AND (expires_at IS NULL OR expires_at > ?)
         ORDER BY created_at DESC LIMIT 1`,
        [req.user.user_id, nowIso]
      );

      if (existingRoom) {
        const members = await formatRoomMembers(existingRoom.room_id);
        return res.sendSuccess({
          room_id: existingRoom.room_id,
          room_name: existingRoom.room_name,
          invite_code: existingRoom.invite_code,
          status: existingRoom.status,
          is_recording: existingRoom.status === 'recording',
          max_members: existingRoom.max_members,
          expires_at: existingRoom.expires_at,
          created_at: existingRoom.created_at,
          members,
        });
      }
    }

    let inviteCode = generateInviteCode();
    for (let attempt = 0; attempt < 5; attempt++) {
      const dup = await dbGet(`SELECT room_id FROM rooms WHERE invite_code = ?`, [inviteCode]);
      if (!dup) break;
      inviteCode = generateInviteCode();
    }

    const roomId = 'rm_' + crypto.randomBytes(4).toString('hex');
    const createdAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 12 * 3600 * 1000).toISOString(); // hiệu lực 12 giờ cho buổi quay

    await dbRun(
      `INSERT INTO rooms (room_id, owner_id, room_name, invite_code, max_members, status, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, 'idle', ?, ?)`,
      [roomId, req.user.user_id, String(room_name).trim(), inviteCode, maxMem, expiresAt, createdAt]
    );

    return res.sendSuccess({
      room_id: roomId,
      room_name: String(room_name).trim(),
      invite_code: inviteCode,
      status: 'idle',
      is_recording: false,
      max_members: maxMem,
      expires_at: expiresAt,
      created_at: createdAt,
      members: [],
    });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

// 11. POST /rooms/join - join_room (Remote nhập mã 6 ký tự + bắt buộc grant_control = true)
router.post('/join', authenticateToken, async (req, res) => {
  try {
    const { invite_code, device_id, camera_name, grant_control } = req.body || {};

    if (!invite_code || !device_id || grant_control === undefined) {
      return res.sendError('1002', 'Parameter is not enough');
    }

    const cleanCode = String(invite_code).trim().toUpperCase();
    if (cleanCode.length !== 6) {
      return res.sendError('1004', 'Parameter value is invalid: Mã mời phải đủ 6 ký tự');
    }

    if (grant_control !== true && grant_control !== 1 && grant_control !== '1') {
      return res.sendError('1004', 'Parameter value is invalid: Bắt buộc cấp quyền điều khiển quay');
    }

    const room = await dbGet(`SELECT * FROM rooms WHERE UPPER(invite_code) = ?`, [cleanCode]);
    const nowIso = new Date().toISOString();
    if (!room || room.status === 'closed' || (room.expires_at && room.expires_at <= nowIso)) {
      return res.sendError('2001', 'Invite code not found or expired');
    }

    // Kiểm tra thiết bị đang ở một phòng khác chưa đóng (mã 2003)
    const otherMembership = await dbGet(
      `SELECT rm.room_id FROM room_members rm
       JOIN rooms r ON rm.room_id = r.room_id
       WHERE rm.device_id = ? AND rm.room_id != ? AND r.status != 'closed'`,
      [String(device_id), room.room_id]
    );
    if (otherMembership) {
      return res.sendError('2003', 'Device already in another room', {
        previous_room_id: otherMembership.room_id,
      });
    }

    const existingMember = await dbGet(
      `SELECT * FROM room_members WHERE room_id = ? AND device_id = ?`,
      [room.room_id, String(device_id)]
    );

    const currentMembers = await dbAll(`SELECT member_id FROM room_members WHERE room_id = ?`, [room.room_id]);
    if (!existingMember && currentMembers.length >= (room.max_members || 8)) {
      return res.sendError('2002', 'Room is full');
    }

    const finalCamName = (camera_name && String(camera_name).trim()) || 'Cam Remote';
    const nowMs = Date.now();

    await dbRun(
      `INSERT INTO devices (device_id, user_id, camera_name, last_ping_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(device_id) DO UPDATE SET
         user_id = excluded.user_id,
         camera_name = excluded.camera_name,
         last_ping_at = excluded.last_ping_at`,
      [String(device_id), req.user.user_id, finalCamName, nowMs]
    );

    let memberId;
    if (existingMember) {
      memberId = existingMember.member_id;
      await dbRun(
        `UPDATE room_members SET camera_name = ?, grant_control = 1, is_online = 1, last_ping_at = ?
         WHERE member_id = ?`,
        [finalCamName, nowMs, memberId]
      );
    } else {
      memberId = 'mb_' + crypto.randomBytes(4).toString('hex');
      await dbRun(
        `INSERT INTO room_members (member_id, room_id, user_id, device_id, camera_name, grant_control, is_online, last_ping_at, joined_at)
         VALUES (?, ?, ?, ?, ?, 1, 1, ?, datetime('now'))`,
        [memberId, room.room_id, req.user.user_id, String(device_id), finalCamName, nowMs]
      );
    }

    const members = await formatRoomMembers(room.room_id);
    return res.sendSuccess({
      room_id: room.room_id,
      room_name: room.room_name,
      invite_code: room.invite_code,
      status: room.status,
      is_recording: room.status === 'recording',
      member_id: memberId,
      members,
    });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

// 12. GET /rooms/:room_id/members - get_room_members
router.get('/:room_id/members', authenticateToken, async (req, res) => {
  try {
    const { room_id } = req.params;
    const room = await dbGet(`SELECT * FROM rooms WHERE room_id = ?`, [room_id]);
    if (!room || room.status === 'closed') {
      return res.sendError('2005', 'Room closed');
    }

    const members = await formatRoomMembers(room_id);
    return res.sendSuccess({
      room_id: room.room_id,
      room_name: room.room_name,
      status: room.status,
      members,
    });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

// 13. DELETE /rooms/:room_id/members/:member_id - kick_member (Chỉ Controller chủ phòng)
router.delete('/:room_id/members/:member_id', authenticateToken, requireController, async (req, res) => {
  try {
    const { room_id, member_id } = req.params;
    const room = await dbGet(`SELECT * FROM rooms WHERE room_id = ?`, [room_id]);
    if (!room || room.status === 'closed') {
      return res.sendError('2005', 'Room closed');
    }
    if (room.owner_id && room.owner_id !== req.user.user_id) {
      return res.sendError('2004', 'Not room owner');
    }

    await dbRun(`DELETE FROM room_members WHERE room_id = ? AND member_id = ?`, [room_id, member_id]);
    const members = await formatRoomMembers(room_id);
    return res.sendSuccess({ room_id, kicked_member_id: member_id, members });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

// 14. POST /rooms/:room_id/leave - leave_room
router.post('/:room_id/leave', authenticateToken, async (req, res) => {
  try {
    const { room_id } = req.params;
    const { device_id, member_id } = req.body || {};

    if (member_id) {
      await dbRun(`DELETE FROM room_members WHERE room_id = ? AND member_id = ?`, [room_id, String(member_id)]);
    } else if (device_id) {
      await dbRun(`DELETE FROM room_members WHERE room_id = ? AND device_id = ?`, [room_id, String(device_id)]);
    } else {
      await dbRun(`DELETE FROM room_members WHERE room_id = ? AND user_id = ?`, [room_id, req.user.user_id]);
    }

    return res.sendSuccess({ room_id, left: true });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

// 15. DELETE /rooms/:room_id - close_room (Chỉ Controller chủ phòng)
router.delete('/:room_id', authenticateToken, requireController, async (req, res) => {
  try {
    const { room_id } = req.params;
    const room = await dbGet(`SELECT * FROM rooms WHERE room_id = ?`, [room_id]);
    if (!room || room.status === 'closed') {
      return res.sendError('2005', 'Room closed');
    }
    if (room.owner_id && room.owner_id !== req.user.user_id) {
      return res.sendError('2004', 'Not room owner');
    }

    await dbRun(`DELETE FROM room_members WHERE room_id = ?`, [room_id]);
    await dbRun(`UPDATE rooms SET status = 'closed' WHERE room_id = ?`, [room_id]);

    return res.sendSuccess({ room_id, status: 'closed' });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

// Tự động gắn thêm các route đồng bộ & điều khiển quay (roomSync.js của TV2) nếu có
const roomSyncPath = path.join(__dirname, 'roomSync.js');
if (fs.existsSync(roomSyncPath)) {
  router.use(require('./roomSync'));
}

module.exports = router;
module.exports.formatRoomMembers = formatRoomMembers;
