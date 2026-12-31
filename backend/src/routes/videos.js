const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { dbRun, dbGet, dbAll } = require('../db');
const { authenticateToken, requireController } = require('../middlewares/auth');

const router = express.Router();

const MAX_VIDEO_SIZE_BYTES = 1024 * 1024 * 1024; // 1 GB (mã 1006)
const DEFAULT_CHUNK_SIZE = 5 * 1024 * 1024; // 5 MB
const UPLOAD_SESSION_TTL_MS = 2 * 3600 * 1000; // 2 giờ

const storageRoot = path.join(__dirname, '..', '..', 'storage');
const videosDir = path.join(storageRoot, 'videos');
const chunksRootDir = path.join(storageRoot, 'chunks');

const chunkUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

const rawBinaryParser = express.raw({
  type: 'application/octet-stream',
  limit: '15mb',
});

function sanitizeFileName(name) {
  return String(name || 'clip.mp4')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_+/g, '_');
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// ==================== NHÓM D: CHUNKED AUTO-UPLOAD (4 API) ====================

// 20. POST /videos/uploads - init_upload
router.post('/uploads', authenticateToken, async (req, res) => {
  try {
    const {
      room_id = null,
      device_id = null,
      camera_name = null,
      local_video_uid = null,
      file_name,
      file_size,
      chunk_size = DEFAULT_CHUNK_SIZE,
      total_chunks,
      checksum_sha256 = null,
      duration_sec = 0,
    } = req.body || {};

    if (!file_name || file_size === undefined || file_size === null) {
      return res.sendError('1002', 'Parameter is not enough');
    }

    if (typeof file_size !== 'number' || Number.isNaN(file_size) || file_size <= 0) {
      return res.sendError('1003', 'Parameter type is invalid: file_size phải là số dương');
    }

    if (file_size > MAX_VIDEO_SIZE_BYTES) {
      return res.sendError('1006', 'File size is too big');
    }

    // Kiểm tra chống upload trùng video (mã 3005)
    if (local_video_uid && checksum_sha256) {
      const dupVideo = await dbGet(
        `SELECT video_id FROM videos WHERE local_video_uid = ? AND LOWER(checksum_sha256) = LOWER(?)`,
        [String(local_video_uid), String(checksum_sha256)]
      );
      if (dupVideo) {
        return res.sendError('3005', 'Video already uploaded', {
          video_id: dupVideo.video_id,
          already_uploaded: 1,
        });
      }
    }

    const finalChunkSize = Number(chunk_size) > 0 ? Number(chunk_size) : DEFAULT_CHUNK_SIZE;
    const computedTotalChunks =
      Number(total_chunks) > 0 ? Number(total_chunks) : Math.max(1, Math.ceil(file_size / finalChunkSize));

    const uploadId = 'up_' + Date.now() + '_' + crypto.randomBytes(3).toString('hex');
    const expiresAt = Date.now() + UPLOAD_SESSION_TTL_MS;
    const finalDeviceId = device_id || req.user.device_id || null;

    let resolvedCamName = camera_name;
    if (!resolvedCamName && finalDeviceId) {
      const dev = await dbGet(`SELECT camera_name FROM devices WHERE device_id = ?`, [finalDeviceId]);
      if (dev) resolvedCamName = dev.camera_name;
    }

    const sessionChunkDir = path.join(chunksRootDir, uploadId);
    await fsp.mkdir(sessionChunkDir, { recursive: true });

    await dbRun(
      `INSERT INTO upload_sessions (
        upload_id, room_id, uploader_id, device_id, camera_name, local_video_uid,
        file_name, file_size, chunk_size, total_chunks, checksum_sha256, duration_sec,
        status, expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'uploading', ?, datetime('now'))`,
      [
        uploadId,
        room_id,
        req.user.user_id,
        finalDeviceId,
        resolvedCamName || 'Cam Remote',
        local_video_uid,
        sanitizeFileName(file_name),
        file_size,
        finalChunkSize,
        computedTotalChunks,
        checksum_sha256 ? String(checksum_sha256).toLowerCase() : null,
        Number(duration_sec) || 0,
        expiresAt,
      ]
    );

    return res.sendSuccess({
      upload_id: uploadId,
      chunk_size: finalChunkSize,
      total_chunks: computedTotalChunks,
      expires_at: new Date(expiresAt).toISOString(),
    });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

// Middleware linh hoạt đọc chunk từ multipart/form-data HOẶC raw binary HOẶC JSON base64
function parseChunkBody(req, res, next) {
  const contentType = (req.headers['content-type'] || '').toLowerCase();
  if (contentType.includes('multipart/form-data')) {
    return chunkUpload.any()(req, res, (err) => {
      if (err) return res.sendError('1007', 'Upload file failed: ' + err.message);
      next();
    });
  }
  if (contentType.includes('application/octet-stream')) {
    return rawBinaryParser(req, res, (err) => {
      if (err) return res.sendError('1007', 'Upload file failed: ' + err.message);
      next();
    });
  }
  return next();
}

// 21. PUT /videos/uploads/:upload_id/chunks/:index - upload_chunk
router.put('/uploads/:upload_id/chunks/:index', authenticateToken, parseChunkBody, async (req, res) => {
  try {
    const { upload_id, index } = req.params;
    const chunkIndex = Number(index);

    const session = await dbGet(`SELECT * FROM upload_sessions WHERE upload_id = ?`, [upload_id]);
    if (!session || Date.now() > session.expires_at || session.status === 'expired') {
      return res.sendError('3001', 'Upload session not found or expired');
    }

    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= session.total_chunks) {
      return res.sendError('1004', 'Parameter value is invalid: chunk index ngoài phạm vi');
    }

    let buffer = null;
    if (req.files && req.files.length > 0) {
      buffer = req.files[0].buffer;
    } else if (Buffer.isBuffer(req.body)) {
      buffer = req.body;
    } else if (req.body && typeof req.body.chunk_base64 === 'string') {
      buffer = Buffer.from(req.body.chunk_base64, 'base64');
    }

    if (!buffer || buffer.length === 0) {
      return res.sendError('1002', 'Parameter is not enough: thiếu dữ liệu chunk');
    }

    const expectedChunkSha =
      req.headers['x-chunk-sha256'] ||
      (req.body && !Buffer.isBuffer(req.body) ? req.body.chunk_checksum_sha256 : null) ||
      req.query.checksum_sha256;

    const actualChunkSha = sha256Buffer(buffer);
    if (expectedChunkSha && String(expectedChunkSha).toLowerCase() !== actualChunkSha) {
      return res.sendError('3003', 'Checksum mismatch');
    }

    const sessionChunkDir = path.join(chunksRootDir, upload_id);
    await fsp.mkdir(sessionChunkDir, { recursive: true });
    const partPath = path.join(sessionChunkDir, `chunk_${chunkIndex}.part`);

    try {
      await fsp.writeFile(partPath, buffer);
    } catch (writeErr) {
      return res.sendError('1007', 'Upload file failed');
    }

    await dbRun(
      `INSERT INTO upload_chunks (upload_id, chunk_index, size, checksum_sha256, uploaded_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(upload_id, chunk_index) DO UPDATE SET
         size = excluded.size,
         checksum_sha256 = excluded.checksum_sha256,
         uploaded_at = excluded.uploaded_at`,
      [upload_id, chunkIndex, buffer.length, actualChunkSha, Date.now()]
    );

    const uploadedRows = await dbAll(
      `SELECT chunk_index FROM upload_chunks WHERE upload_id = ? ORDER BY chunk_index ASC`,
      [upload_id]
    );

    return res.sendSuccess({
      upload_id,
      index: chunkIndex,
      received_bytes: buffer.length,
      checksum_sha256: actualChunkSha,
      uploaded_count: uploadedRows.length,
      total_chunks: session.total_chunks,
    });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

// 22. GET /videos/uploads/:upload_id - get_upload_status
router.get('/uploads/:upload_id', authenticateToken, async (req, res) => {
  try {
    const { upload_id } = req.params;
    const session = await dbGet(`SELECT * FROM upload_sessions WHERE upload_id = ?`, [upload_id]);
    if (!session || Date.now() > session.expires_at) {
      return res.sendError('3001', 'Upload session not found or expired');
    }

    const rows = await dbAll(
      `SELECT chunk_index FROM upload_chunks WHERE upload_id = ? ORDER BY chunk_index ASC`,
      [upload_id]
    );
    const uploadedSet = new Set(rows.map((r) => r.chunk_index));
    const uploadedChunks = [];
    const missingChunks = [];

    for (let i = 0; i < session.total_chunks; i++) {
      if (uploadedSet.has(i)) uploadedChunks.push(i);
      else missingChunks.push(i);
    }

    return res.sendSuccess({
      upload_id,
      status: session.status,
      total_chunks: session.total_chunks,
      uploaded_chunks: uploadedChunks,
      missing_chunks: missingChunks,
    });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

// 23. POST /videos/uploads/:upload_id/complete - complete_upload
router.post('/uploads/:upload_id/complete', authenticateToken, async (req, res) => {
  try {
    const { upload_id } = req.params;
    const { checksum_sha256: bodyChecksum } = req.body || {};

    const session = await dbGet(`SELECT * FROM upload_sessions WHERE upload_id = ?`, [upload_id]);
    if (!session || Date.now() > session.expires_at) {
      return res.sendError('3001', 'Upload session not found or expired');
    }

    const rows = await dbAll(
      `SELECT chunk_index FROM upload_chunks WHERE upload_id = ? ORDER BY chunk_index ASC`,
      [upload_id]
    );
    const uploadedSet = new Set(rows.map((r) => r.chunk_index));
    const missingChunks = [];
    for (let i = 0; i < session.total_chunks; i++) {
      if (!uploadedSet.has(i)) missingChunks.push(i);
    }

    if (missingChunks.length > 0) {
      return res.sendError('3002', 'Missing chunks', { missing_chunks: missingChunks });
    }

    const videoId = 'vid_' + Date.now() + '_' + crypto.randomBytes(3).toString('hex');
    const baseName = session.file_name.endsWith('.mp4') ? session.file_name : `${session.file_name}.mp4`;
    const storedName = `${videoId}_${baseName}`;
    const finalFilePath = path.join(videosDir, storedName);
    const sessionChunkDir = path.join(chunksRootDir, upload_id);

    await fsp.mkdir(videosDir, { recursive: true });

    // Ghép từng chunk theo thứ tự và tính mã băm SHA-256 toàn file
    const hash = crypto.createHash('sha256');
    let totalWritten = 0;
    const fileHandle = await fsp.open(finalFilePath, 'w');
    try {
      for (let i = 0; i < session.total_chunks; i++) {
        const partPath = path.join(sessionChunkDir, `chunk_${i}.part`);
        const partBuf = await fsp.readFile(partPath);
        hash.update(partBuf);
        await fileHandle.write(partBuf, 0, partBuf.length, totalWritten);
        totalWritten += partBuf.length;
      }
    } finally {
      await fileHandle.close();
    }

    const actualSha256 = hash.digest('hex');
    const expectedSha256 = (bodyChecksum || session.checksum_sha256 || '').toString().trim().toLowerCase();

    if (expectedSha256 && expectedSha256 !== actualSha256) {
      await fsp.unlink(finalFilePath).catch(() => {});
      return res.sendError('3003', 'Checksum mismatch');
    }

    const createdAt = new Date().toISOString();
    await dbRun(
      `INSERT INTO videos (
        video_id, room_id, uploader_id, device_id, camera_name, local_video_uid,
        file_name, stored_name, file_path, file_size, duration_sec, checksum_sha256, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        videoId,
        session.room_id,
        session.uploader_id,
        session.device_id,
        session.camera_name,
        session.local_video_uid,
        baseName,
        storedName,
        `/storage/videos/${storedName}`,
        totalWritten,
        session.duration_sec || 0,
        actualSha256,
        createdAt,
      ]
    );

    await dbRun(`UPDATE upload_sessions SET status = 'completed' WHERE upload_id = ?`, [upload_id]);
    await fsp.rm(sessionChunkDir, { recursive: true, force: true }).catch(() => {});

    return res.sendSuccess({
      video_id: videoId,
      room_id: session.room_id,
      camera_name: session.camera_name,
      file_name: baseName,
      stored_name: storedName,
      file_size: totalWritten,
      duration_sec: session.duration_sec || 0,
      checksum_sha256: actualSha256,
      stream_url: `/storage/videos/${storedName}`,
      created_at: createdAt,
    });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

// ==================== NHÓM E: THƯ VIỆN VIDEO TRÊN SERVER (4 API) ====================

function formatVideoRow(v) {
  const stored = v.stored_name || v.file_name;
  return {
    video_id: v.video_id,
    room_id: v.room_id,
    uploader_id: v.uploader_id,
    device_id: v.device_id,
    camera_name: v.camera_name || 'Cam Remote',
    file_name: v.file_name,
    stored_name: stored,
    file_size: v.file_size || 0,
    duration_sec: v.duration_sec || 0,
    checksum_sha256: v.checksum_sha256 || null,
    stream_url: `/storage/videos/${stored}`,
    created_at: v.created_at,
  };
}

// 24. GET /videos - get_list_videos
router.get('/', authenticateToken, async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
    const offset = (page - 1) * limit;
    const roomId = req.query.room_id ? String(req.query.room_id) : null;

    const role = req.user.acc || req.user.account_role;
    const conditions = [];
    const params = [];

    // Remote chỉ xem danh sách clip do tài khoản của mình tải lên; Controller xem toàn bộ
    if (role !== 'controller') {
      conditions.push('uploader_id = ?');
      params.push(req.user.user_id);
    }
    if (roomId) {
      conditions.push('room_id = ?');
      params.push(roomId);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRow = await dbGet(`SELECT COUNT(*) AS total FROM videos ${whereClause}`, params);
    const rows = await dbAll(
      `SELECT * FROM videos ${whereClause} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    if (page > 1 && rows.length === 0) {
      return res.sendError('9994', 'No data or end of list data');
    }

    return res.sendSuccess({
      videos: rows.map(formatVideoRow),
      page,
      limit,
      total: countRow ? countRow.total : rows.length,
      has_more: offset + rows.length < (countRow ? countRow.total : 0),
    });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

// 25. GET /videos/:video_id - get_video
router.get('/:video_id', authenticateToken, async (req, res) => {
  try {
    const vid = await dbGet(`SELECT * FROM videos WHERE video_id = ?`, [req.params.video_id]);
    if (!vid) {
      return res.sendError('4001', 'Video not found');
    }

    const role = req.user.acc || req.user.account_role;
    if (role !== 'controller' && vid.uploader_id && vid.uploader_id !== req.user.user_id) {
      return res.sendError('1009', 'Not access');
    }

    return res.sendSuccess(formatVideoRow(vid));
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

// 26. GET /videos/:video_id/download - get_download_url (CHỈ Controller - Remote bị chặn 1009)
router.get('/:video_id/download', authenticateToken, requireController, async (req, res) => {
  try {
    const vid = await dbGet(`SELECT * FROM videos WHERE video_id = ?`, [req.params.video_id]);
    if (!vid) {
      return res.sendError('4001', 'Video not found');
    }

    const stored = vid.stored_name || vid.file_name;
    return res.sendSuccess({
      video_id: vid.video_id,
      file_name: vid.file_name,
      file_size: vid.file_size || 0,
      download_url: `/storage/videos/${stored}?download=1`,
    });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

// 27. DELETE /videos/:video_id - delete_video (CHỈ Controller - xóa cả file .mp4 trên đĩa & DB)
router.delete('/:video_id', authenticateToken, requireController, async (req, res) => {
  try {
    const vid = await dbGet(`SELECT * FROM videos WHERE video_id = ?`, [req.params.video_id]);
    if (!vid) {
      return res.sendError('4001', 'Video not found');
    }

    const stored = vid.stored_name || vid.file_name;
    if (stored) {
      const diskPath = path.join(videosDir, stored);
      if (fs.existsSync(diskPath)) {
        await fsp.unlink(diskPath).catch(() => {});
      }
    }

    await dbRun(`DELETE FROM videos WHERE video_id = ?`, [req.params.video_id]);
    return res.sendSuccess({ deleted_video_id: req.params.video_id });
  } catch (err) {
    return res.sendError('9999', err.message || 'Exception error');
  }
});

module.exports = router;
