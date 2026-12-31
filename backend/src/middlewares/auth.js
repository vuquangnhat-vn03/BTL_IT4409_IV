const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { dbRun } = require('../db');

const JWT_SECRET = process.env.JWT_SECRET || 'multicam_it4409_secret_key_2026'; 
const ACCESS_TOKEN_TTL_SEC = 3600; // 1 giờ theo đặc tả trang 31
const REFRESH_TOKEN_TTL_MS = 30 * 24 * 3600 * 1000; // 30 ngày

function signAccessToken(user, deviceId = null) {
  const userId = user.id || user.user_id;
  const role = user.account_role || 'remote';
  return jwt.sign(
    {
      sub: userId,
      user_id: userId,
      email: user.email,
      acc: role,
      account_role: role,
      device_id: deviceId,
    },
    JWT_SECRET,
    { expiresIn: ACCESS_TOKEN_TTL_SEC }
  );
}

async function issueSessionTokens(user, deviceId = null) {
  const userId = user.id || user.user_id;
  const accessToken = signAccessToken(user, deviceId);
  const refreshToken = 'rt_' + crypto.randomBytes(24).toString('hex');
  const expiresAt = Date.now() + REFRESH_TOKEN_TTL_MS;

  await dbRun(
    `INSERT INTO refresh_tokens (token, user_id, device_id, expires_at, created_at)
     VALUES (?, ?, ?, ?, datetime('now'))`,
    [refreshToken, userId, deviceId, expiresAt]
  );

  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_in: ACCESS_TOKEN_TTL_SEC,
  };
}

function extractToken(req) {
  const authHeader = req.headers.authorization || req.headers.Authorization;
  if (authHeader && typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  if (req.query && typeof req.query.token === 'string') {
    return req.query.token.trim();
  }
  return null;
}

function authenticateToken(req, res, next) {
  const token = extractToken(req);
  if (!token) {
    return res.sendError('9998', 'Token is invalid');
  }
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = payload;
    next();
  } catch (err) {
    return res.sendError('9998', 'Token is invalid');
  }
}

function requireController(req, res, next) {
  const role = req.user && (req.user.acc || req.user.account_role);
  if (role !== 'controller') {
    return res.sendError('1009', 'Not access');
  }
  next();
}

module.exports = {
  JWT_SECRET,
  ACCESS_TOKEN_TTL_SEC,
  signAccessToken,
  issueSessionTokens,
  authenticateToken,
  requireController,
};
