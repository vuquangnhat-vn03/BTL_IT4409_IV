const express = require('express');
const { dbRun, dbGet, dbAll } = require('../db');
const { authenticateToken, requireController } = require('../middlewares/auth');

const router = express.Router();

async function getLiveMembers(roomId) {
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
    const lastPing = Math.max(r.dev_ping || 0, r.last_ping_at || 0) || now;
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

// 17. GET /rooms/:room_id/sync - sync_room (Polling 1.5s cho cả Controller & Remote)
router.get('/:room_id/sync', authenticateToken, async (req, res) => {
  try {
    const { room_id } = req.params;
    const callerDeviceId = (req.query.device_id || req.user.device_id || '').toString().trim();

    const room = await dbGet(`SELECT * FROM rooms WHERE room_id = ?`, [room_id]);
    if (!room || room.status === 'closed') {
      return res.sendError('2005', 'Room closed');
    }

    // Nếu máy Remote gọi sync_room, tự cập nhật nhịp tim (heartbeat)
    const callerRole = req.user.acc || req.user.account_role;
    if (callerRole === 'remote' && callerDeviceId) {
      const now = Date.now();
      await dbRun(`UPDATE devices SET last_ping_at = ? WHERE device_id = ?`, [now, callerDeviceId]);
      await dbRun(
        `UPDATE room_members SET is_online = 1, last_ping_at = ? WHERE room_id = ? AND device_id = ?`,
        [now, room_id, callerDeviceId]
      );
    }

    const members = await getLiveMembers(room_id);
    const isMember = callerDeviceId ? members.some((m) => m.device_id === callerDeviceId) : true;
    const isKicked = callerRole === 'remote' && callerDeviceId ? !isMember : false;

    return res.sendSuccess({
      room_id: room.room_id,
      room_name: room.room_name,
      invite_code: room.invite_code,
      status: room.status,
      is_recording: room.status === 'recording',
      session_id: room.current_session_id || null,
      recording_started_at: room.recording_started_at || null,
      is_kicked: isKicked,
      server_time: new Date().toISOString(),
      members,
    });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

// 18. POST /rooms/:room_id/recording/start - start_recording (Chỉ Controller)
router.post('/:room_id/recording/start', authenticateToken, requireController, async (req, res) => {
  try {
    const { room_id } = req.params;
    const { client_command_id } = req.body || {};

    const room = await dbGet(`SELECT * FROM rooms WHERE room_id = ?`, [room_id]);
    if (!room || room.status === 'closed') {
      return res.sendError('2005', 'Room closed');
    }

    if (client_command_id) {
      const dup = await dbGet(`SELECT command_id FROM command_logs WHERE command_id = ?`, [
        String(client_command_id),
      ]);
      if (dup) {
        return res.sendError('1010', 'Action has been done previously by this user');
      }
    }

    if (room.status === 'recording') {
      return res.sendError('2006', 'Invalid session state');
    }

    if (client_command_id) {
      await dbRun(
        `INSERT INTO command_logs (command_id, room_id, action, created_at) VALUES (?, ?, 'start', ?)`,
        [String(client_command_id), room_id, Date.now()]
      );
    }

    const sessionId = 'rec_' + Date.now();
    const startedAt = new Date().toISOString();

    await dbRun(
      `UPDATE rooms SET status = 'recording', current_session_id = ?, recording_started_at = ? WHERE room_id = ?`,
      [sessionId, startedAt, room_id]
    );

    return res.sendSuccess({
      room_id,
      status: 'recording',
      is_recording: true,
      session_id: sessionId,
      started_at: startedAt,
    });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

// 19. POST /rooms/:room_id/recording/stop - stop_recording (Chỉ Controller)
router.post('/:room_id/recording/stop', authenticateToken, requireController, async (req, res) => {
  try {
    const { room_id } = req.params;
    const { client_command_id } = req.body || {};

    const room = await dbGet(`SELECT * FROM rooms WHERE room_id = ?`, [room_id]);
    if (!room || room.status === 'closed') {
      return res.sendError('2005', 'Room closed');
    }

    if (client_command_id) {
      const dup = await dbGet(`SELECT command_id FROM command_logs WHERE command_id = ?`, [
        String(client_command_id),
      ]);
      if (dup) {
        return res.sendError('1010', 'Action has been done previously by this user');
      }
    }

    if (room.status !== 'recording') {
      return res.sendError('2006', 'Invalid session state');
    }

    if (client_command_id) {
      await dbRun(
        `INSERT INTO command_logs (command_id, room_id, action, created_at) VALUES (?, ?, 'stop', ?)`,
        [String(client_command_id), room_id, Date.now()]
      );
    }

    const stoppedAt = new Date().toISOString();
    const lastSessionId = room.current_session_id;

    await dbRun(`UPDATE rooms SET status = 'idle' WHERE room_id = ?`, [room_id]);

    return res.sendSuccess({
      room_id,
      status: 'idle',
      is_recording: false,
      session_id: lastSessionId,
      stopped_at: stoppedAt,
    });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

module.exports = router;
