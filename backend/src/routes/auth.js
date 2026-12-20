const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { dbRun, dbGet } = require('../db');
const { issueSessionTokens, authenticateToken } = require('../middlewares/auth');

const router = express.Router();

function maskTarget(target) {
  if (!target) return '';
  if (target.includes('@')) {
    const [local, domain] = target.split('@');
    return `${local.charAt(0)}***@${domain}`;
  }
  if (target.length >= 7) {
    return `${target.slice(0, 3)}****${target.slice(-3)}`;
  }
  return '***';
}

// 1. POST /auth/signup (API 1/28)
router.post('/signup', async (req, res) => {
  try {
    const { first_name, last_name = '', email, phone, password } = req.body || {};

    if (!first_name || !email || !phone || !password) {
      return res.sendError('1002', 'Parameter is not enough');
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const cleanPhone = String(phone).trim();
    const cleanPassword = String(password);

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.sendError('1004', 'Parameter value is invalid: Email không đúng định dạng');
    }

    if (!/^0\d{9}$/.test(cleanPhone)) {
      return res.sendError('1004', 'Parameter value is invalid: Số điện thoại phải gồm 10 chữ số bắt đầu bằng 0');
    }

    if (!/^[A-Za-z0-9]{6,20}$/.test(cleanPassword) || cleanPassword === cleanPhone) {
      return res.sendError(
        '1004',
        'Parameter value is invalid: Mật khẩu 6–20 ký tự chữ/số, không ký tự đặc biệt và không trùng số điện thoại'
      );
    }

    const existed = await dbGet(
      `SELECT id, is_active FROM users WHERE email = ? OR phone = ?`,
      [cleanEmail, cleanPhone]
    );
    if (existed) {
      return res.sendError('9996', 'User existed');
    }

    const userId = 'u_' + crypto.randomBytes(4).toString('hex');
    const passwordHash = await bcrypt.hash(cleanPassword, 10);

    await dbRun(
      `INSERT INTO users (id, first_name, last_name, email, phone, password_hash, account_role, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'remote', 0, datetime('now'))`,
      [userId, String(first_name).trim(), String(last_name).trim(), cleanEmail, cleanPhone, passwordHash]
    );

    return res.sendSuccess({
      user_id: userId,
      email: cleanEmail,
      phone: cleanPhone,
      account_role: 'remote',
      verify_required: '1',
    });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

// 2. POST /auth/verify-code (API 2/28)
router.post('/verify-code', async (req, res) => {
  try {
    const { email, phone, purpose = 'signup' } = req.body || {};
    const target = (email || phone || '').toString().trim().toLowerCase();

    if (!target) {
      return res.sendError('1002', 'Parameter is not enough');
    }

    if (!['signup', 'forgot_password'].includes(purpose)) {
      return res.sendError('1004', 'Parameter value is invalid');
    }

    const user = await dbGet(`SELECT * FROM users WHERE email = ? OR phone = ?`, [target, target]);
    if (!user) {
      return res.sendError('9995', 'User is not validated');
    }

    const now = Date.now();
    const lastOtp = await dbGet(
      `SELECT * FROM verify_codes WHERE target = ? AND purpose = ? ORDER BY sent_at DESC LIMIT 1`,
      [target, purpose]
    );

    if (lastOtp && now - lastOtp.sent_at < 120 * 1000) {
      return res.sendError('1012', 'Limited access');
    }

    const codeVerify = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresInSec = 300;
    const expiresAt = now + expiresInSec * 1000;

    await dbRun(`DELETE FROM verify_codes WHERE target = ? AND purpose = ?`, [target, purpose]);
    await dbRun(
      `INSERT INTO verify_codes (target, purpose, code_verify, expires_at, sent_at)
       VALUES (?, ?, ?, ?, ?)`,
      [target, purpose, codeVerify, expiresAt, now]
    );

    return res.sendSuccess({
      expires_in: expiresInSec,
      masked_target: maskTarget(target),
      code_verify: codeVerify,
    });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

// 3. POST /auth/verify-code/check (API 3/28)
router.post('/verify-code/check', async (req, res) => {
  try {
    const { email, phone, code_verify, device_id, device_type = 4, device_name = 'Remote Camera' } = req.body || {};
    const target = (email || phone || '').toString().trim().toLowerCase();

    if (!target || !code_verify) {
      return res.sendError('1002', 'Parameter is not enough');
    }

    const cleanCode = String(code_verify).trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      return res.sendError('9993', 'Code verify is incorrect');
    }

    const otpRow = await dbGet(
      `SELECT * FROM verify_codes WHERE target = ? ORDER BY sent_at DESC LIMIT 1`,
      [target]
    );

    if (!otpRow || otpRow.code_verify !== cleanCode || Date.now() > otpRow.expires_at) {
      return res.sendError('9993', 'Code verify is incorrect');
    }

    const user = await dbGet(`SELECT * FROM users WHERE email = ? OR phone = ?`, [target, target]);
    if (!user) {
      return res.sendError('9995', 'User is not validated');
    }

    const userId = user.id || user.user_id;
    await dbRun(`UPDATE users SET is_active = 1 WHERE id = ?`, [userId]);
    await dbRun(`DELETE FROM verify_codes WHERE target = ?`, [target]);

    const finalDeviceId = device_id || `dv_${userId}`;
    const camName = device_name || `Cam ${user.first_name || 'Remote'}`;
    await dbRun(
      `INSERT INTO devices (device_id, user_id, device_type, device_name, camera_name, last_ping_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(device_id) DO UPDATE SET
         user_id = excluded.user_id,
         device_type = excluded.device_type,
         device_name = excluded.device_name,
         last_ping_at = excluded.last_ping_at`,
      [finalDeviceId, userId, Number(device_type) || 4, device_name, camName, Date.now()]
    );

    const tokens = await issueSessionTokens({ ...user, id: userId }, finalDeviceId);

    return res.sendSuccess({
      user_id: userId,
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      expires_in: tokens.expires_in,
      account_role: user.account_role || 'remote',
      active: '1',
      user: {
        id: userId,
        user_id: userId,
        first_name: user.first_name,
        last_name: user.last_name,
        email: user.email,
        phone: user.phone,
      },
      device: {
        device_id: finalDeviceId,
        camera_name: camName,
      },
    });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

// 4. POST /auth/login (API 4/28)
router.post('/login', async (req, res) => {
  try {
    const {
      email,
      phone,
      identifier,
      password,
      device_id,
      device_type = 4,
      device_name = 'Multi-Cam Device',
      camera_name,
    } = req.body || {};

    const loginId = (email || phone || identifier || '').toString().trim().toLowerCase();
    if (!loginId || !password) {
      return res.sendError('1002', 'Parameter is not enough');
    }

    const user = await dbGet(
      `SELECT * FROM users WHERE LOWER(email) = ? OR phone = ?`,
      [loginId, loginId]
    );
    if (!user) {
      return res.sendError('9995', 'User is not validated');
    }

    let passwordValid = false;
    if (user.password_hash) {
      passwordValid = await bcrypt.compare(String(password), user.password_hash);
    } else if (user.password) {
      passwordValid = String(password) === String(user.password);
    }

    if (!passwordValid) {
      return res.sendError('1004', 'Sai mật khẩu');
    }

    if (Number(user.is_active) === 0) {
      return res.sendError('9995', 'User is not validated');
    }

    const userId = user.id || user.user_id;
    const finalDeviceId = device_id || `dv_${userId}_${crypto.randomBytes(3).toString('hex')}`;
    const existingDevice = await dbGet(`SELECT * FROM devices WHERE device_id = ?`, [finalDeviceId]);
    const finalCameraName =
      camera_name ||
      (existingDevice && existingDevice.camera_name) ||
      device_name ||
      `Cam ${user.first_name || '01'}`;

    await dbRun(
      `INSERT INTO devices (device_id, user_id, device_type, device_name, camera_name, last_ping_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(device_id) DO UPDATE SET
         user_id = excluded.user_id,
         device_type = excluded.device_type,
         device_name = excluded.device_name,
         camera_name = COALESCE(?, devices.camera_name),
         last_ping_at = excluded.last_ping_at`,
      [finalDeviceId, userId, Number(device_type) || 4, device_name, finalCameraName, Date.now(), camera_name || null]
    );

    const tokens = await issueSessionTokens({ ...user, id: userId }, finalDeviceId);

    return res.sendSuccess({
      user: {
        id: userId,
        user_id: userId,
        first_name: user.first_name,
        last_name: user.last_name,
        email: user.email,
        phone: user.phone,
      },
      account_role: user.account_role,
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      expires_in: tokens.expires_in,
      device: {
        device_id: finalDeviceId,
        camera_name: finalCameraName,
      },
    });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

// 5. POST /auth/refresh (API 5/28)
router.post('/refresh', async (req, res) => {
  try {
    const { refresh_token } = req.body || {};
    if (!refresh_token) {
      return res.sendError('1002', 'Parameter is not enough');
    }

    const row = await dbGet(`SELECT * FROM refresh_tokens WHERE token = ?`, [String(refresh_token)]);
    if (!row || Date.now() > row.expires_at) {
      if (row) {
        await dbRun(`DELETE FROM refresh_tokens WHERE token = ?`, [row.token]);
      }
      return res.sendError('9998', 'Token is invalid');
    }

    const user = await dbGet(`SELECT * FROM users WHERE id = ?`, [row.user_id]);
    if (!user || Number(user.is_active) === 0) {
      return res.sendError('9998', 'Token is invalid');
    }

    await dbRun(`DELETE FROM refresh_tokens WHERE token = ?`, [row.token]);
    const tokens = await issueSessionTokens(user, row.device_id);

    return res.sendSuccess({
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      expires_in: String(tokens.expires_in),
    });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

// 8. POST /auth/logout (API 8/28)
router.post('/logout', authenticateToken, async (req, res) => {
  try {
    const { refresh_token } = req.body || {};
    if (refresh_token) {
      await dbRun(`DELETE FROM refresh_tokens WHERE token = ?`, [String(refresh_token)]);
    } else if (req.user && req.user.device_id) {
      await dbRun(
        `DELETE FROM refresh_tokens WHERE user_id = ? AND device_id = ?`,
        [req.user.user_id, req.user.device_id]
      );
    }

    // Nếu Controller đăng xuất, đóng phòng đang mở theo mã 2005 trang 24
    if (req.user && req.user.account_role === 'controller') {
      const openRooms = await dbGet(
        `SELECT room_id FROM rooms WHERE owner_id = ? AND status != 'closed'`,
        [req.user.user_id]
      );
      if (openRooms) {
        await dbRun(`DELETE FROM room_members WHERE room_id IN (SELECT room_id FROM rooms WHERE owner_id = ?)`, [
          req.user.user_id,
        ]);
        await dbRun(`UPDATE rooms SET status = 'closed' WHERE owner_id = ? AND status != 'closed'`, [
          req.user.user_id,
        ]);
      }
    }

    return res.sendSuccess({ logged_out: true });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

module.exports = router;
