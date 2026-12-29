const express = require('express');
const { dbRun, dbGet } = require('../db');
const { authenticateToken } = require('../middlewares/auth');

const router = express.Router();

// 16. POST /devices/:device_id/sync - sync_device
router.post('/:device_id/sync', authenticateToken, async (req, res) => {
  try {
    const { device_id } = req.params;
    const { battery_level, camera_facing, camera_name, free_storage_mb } = req.body || {};

    if (!device_id) {
      return res.sendError('1002', 'Parameter is not enough');
    }

    if (battery_level !== undefined && (typeof battery_level !== 'number' || Number.isNaN(battery_level))) {
      return res.sendError('1003', 'Parameter type is invalid: battery_level phải là kiểu số');
    }

    if (battery_level !== undefined && (battery_level < 0 || battery_level > 100)) {
      return res.sendError('1004', 'Parameter value is invalid: battery_level trong khoảng 0..100');
    }

    if (free_storage_mb !== undefined && (typeof free_storage_mb !== 'number' || Number.isNaN(free_storage_mb))) {
      return res.sendError('1003', 'Parameter type is invalid: free_storage_mb phải là kiểu số');
    }

    const now = Date.now();
    const existing = await dbGet(`SELECT * FROM devices WHERE device_id = ?`, [device_id]);

    const finalBattery = battery_level !== undefined ? Math.round(battery_level) : (existing ? existing.battery_level : 100);
    const finalFacing = camera_facing || (existing ? existing.camera_facing : 'back');
    const finalCamName = camera_name || (existing ? existing.camera_name : 'Cam Remote');
    const finalStorage = free_storage_mb !== undefined ? Math.round(free_storage_mb) : (existing ? existing.free_storage_mb : 0);

    await dbRun(
      `INSERT INTO devices (device_id, user_id, camera_name, battery_level, camera_facing, free_storage_mb, last_ping_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(device_id) DO UPDATE SET
         user_id = COALESCE(excluded.user_id, devices.user_id),
         camera_name = COALESCE(?, devices.camera_name),
         battery_level = excluded.battery_level,
         camera_facing = excluded.camera_facing,
         free_storage_mb = excluded.free_storage_mb,
         last_ping_at = excluded.last_ping_at`,
      [device_id, req.user.user_id, finalCamName, finalBattery, finalFacing, finalStorage, now, camera_name || null]
    );

    await dbRun(
      `UPDATE room_members
       SET battery_level = ?,
           camera_facing = ?,
           camera_name = COALESCE(?, camera_name),
           is_online = 1,
           last_ping_at = ?
       WHERE device_id = ?`,
      [finalBattery, finalFacing, camera_name || null, now, device_id]
    );

    return res.sendSuccess({
      device_id,
      battery_level: finalBattery,
      camera_facing: finalFacing,
      camera_name: finalCamName,
      free_storage_mb: finalStorage,
      synced_at: new Date(now).toISOString(),
    });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

module.exports = router;
