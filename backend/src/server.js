const express = require('express');
const cors = require('cors');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const app = express();
const PORT = 3000;

// Cấu hình CORS đầy đủ (tự động xử lý cả preflight OPTIONS cho Express 5)
app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

app.use(express.json());

// Đảm bảo thư mục lưu video tồn tại
const storageDir = path.join(__dirname, '..', 'storage', 'videos');
fs.mkdirSync(storageDir, { recursive: true });
app.use('/storage/videos', express.static(storageDir));

// Khởi tạo SQLite Database
const dbPath = path.join(__dirname, '..', 'database.sqlite');
const db = new sqlite3.Database(dbPath);

// Helper chuẩn hóa Response theo đặc tả (code '1000' = OK)
app.use((req, res, next) => {
  res.sendSuccess = (data = null, message = 'OK') => {
    res.json({ code: '1000', message, data });
  };
  res.sendError = (code = '9999', message = 'Error', data = null) => {
    res.json({ code, message, data });
  };
  next();
});

// Khởi tạo các bảng cơ bản + Seed tài khoản Controller duy nhất
db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS users (
    user_id TEXT PRIMARY KEY,
    first_name TEXT,
    last_name TEXT,
    email TEXT UNIQUE,
    phone TEXT UNIQUE,
    password TEXT,
    account_role TEXT DEFAULT 'remote',
    is_active INTEGER DEFAULT 0
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS rooms (
    room_id TEXT PRIMARY KEY,
    room_name TEXT,
    invite_code TEXT UNIQUE,
    status TEXT DEFAULT 'idle',
    max_members INTEGER DEFAULT 8,
    created_at TEXT
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS room_members (
    member_id TEXT PRIMARY KEY,
    room_id TEXT,
    device_id TEXT,
    camera_name TEXT,
    battery_level INTEGER DEFAULT 100,
    is_online INTEGER DEFAULT 1
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS videos (
    video_id TEXT PRIMARY KEY,
    file_name TEXT,
    file_size INTEGER DEFAULT 0,
    created_at TEXT
  )`);

  // Seed tài khoản Controller duy nhất (admin@hust.edu.vn / 123456)
  db.run(
    `INSERT OR IGNORE INTO users (user_id, first_name, last_name, email, phone, password, account_role, is_active)
     VALUES ('usr_admin', 'Admin', 'Controller', 'admin@hust.edu.vn', '0900000000', '123456', 'controller', 1)`
  );
});

// Bộ nhớ tạm cho OTP & Command ID chống trùng
const otpStore = new Map();
const processedCommands = new Set();

// ==================== 1. HEALTH CHECK ====================
app.get('/api/health', (req, res) => {
  res.sendSuccess({ status: 'running', port: PORT }, 'Server LAN hoạt động bình thường');
});

// ==================== 2. AUTH & OTP ====================
app.post('/auth/login', (req, res) => {
  const { email, password } = req.body;
  db.get(
    `SELECT * FROM users WHERE (email = ? OR phone = ?) AND password = ?`,
    [email, email, password],
    (err, user) => {
      if (err) return res.sendError('9999', err.message);
      if (!user) return res.sendError('9995', 'Sai tài khoản hoặc mật khẩu');
      if (user.is_active === 0) return res.sendError('9995', 'Tài khoản chưa kích hoạt OTP');

      const accessToken = 'atk_' + crypto.randomBytes(16).toString('hex');
      const refreshToken = 'rtk_' + crypto.randomBytes(16).toString('hex');

      res.sendSuccess({
        access_token: accessToken,
        refresh_token: refreshToken,
        account_role: user.account_role,
        user: {
          user_id: user.user_id,
          first_name: user.first_name,
          last_name: user.last_name,
          email: user.email,
        },
      });
    }
  );
});

app.post('/auth/signup', (req, res) => {
  const { first_name, last_name, email, phone, password } = req.body;
  const userId = 'usr_' + Date.now();
  db.run(
    `INSERT INTO users (user_id, first_name, last_name, email, phone, password, account_role, is_active)
     VALUES (?, ?, ?, ?, ?, ?, 'remote', 0)`,
    [userId, first_name, last_name, email, phone, password],
    function (err) {
      if (err) return res.sendError('9996', 'Email hoặc SĐT đã tồn tại');
      res.sendSuccess({ user_id: userId, email });
    }
  );
});

app.post('/auth/verify-code', (req, res) => {
  const { email } = req.body;
  const code = Math.floor(100000 + Math.random() * 900000).toString();
  otpStore.set(email, code);
  res.sendSuccess({ code_verify: code, expires_in: 120 });
});

app.post('/auth/verify-code/check', (req, res) => {
  const { email, code_verify } = req.body;
  if (otpStore.get(email) !== code_verify) {
    return res.sendError('9993', 'Mã OTP không đúng hoặc đã hết hạn');
  }
  otpStore.delete(email);
  db.run(`UPDATE users SET is_active = 1 WHERE email = ?`, [email], () => {
    res.sendSuccess({
      access_token: 'atk_' + crypto.randomBytes(16).toString('hex'),
      refresh_token: 'rtk_' + crypto.randomBytes(16).toString('hex'),
    });
  });
});

app.post('/auth/refresh', (req, res) => {
  res.sendSuccess({
    access_token: 'atk_' + crypto.randomBytes(16).toString('hex'),
    refresh_token: 'rtk_' + crypto.randomBytes(16).toString('hex'),
  });
});

app.post('/auth/logout', (req, res) => {
  res.sendSuccess(null, 'Đã đăng xuất');
});

// ==================== 3. ROOMS & SYNC ====================
app.post('/rooms', (req, res) => {
  const { room_name = 'Phòng quay IT4409', max_members = 8 } = req.body;
  const roomId = 'rm_' + Date.now();
  const inviteCode = Math.random().toString(36).substring(2, 8).toUpperCase();

  db.run(
    `INSERT INTO rooms (room_id, room_name, invite_code, status, max_members, created_at)
     VALUES (?, ?, ?, 'idle', ?, datetime('now'))`,
    [roomId, room_name, inviteCode, max_members],
    (err) => {
      if (err) return res.sendError('9999', err.message);
      res.sendSuccess({
        room_id: roomId,
        room_name,
        invite_code: inviteCode,
        status: 'idle',
        members: [],
      });
    }
  );
});

app.get('/rooms/:room_id/sync', (req, res) => {
  const { room_id } = req.params;
  db.get(`SELECT * FROM rooms WHERE room_id = ?`, [room_id], (err, room) => {
    if (!room) return res.sendError('2005', 'Phòng không tồn tại hoặc đã đóng');
    db.all(`SELECT * FROM room_members WHERE room_id = ?`, [room_id], (err2, members) => {
      res.sendSuccess({
        room_id: room.room_id,
        status: room.status,
        members: members || [],
      });
    });
  });
});

app.post('/rooms/:room_id/recording/start', (req, res) => {
  const { room_id } = req.params;
  const { client_command_id } = req.body;
  if (client_command_id && processedCommands.has(client_command_id)) {
    return res.sendError('1010', 'Lệnh trùng lặp');
  }
  if (client_command_id) processedCommands.add(client_command_id);

  db.run(`UPDATE rooms SET status = 'recording' WHERE room_id = ?`, [room_id], () => {
    res.sendSuccess({ status: 'recording' });
  });
});

app.post('/rooms/:room_id/recording/stop', (req, res) => {
  const { room_id } = req.params;
  db.run(`UPDATE rooms SET status = 'idle' WHERE room_id = ?`, [room_id], () => {
    res.sendSuccess({ status: 'idle' });
  });
});

app.delete('/rooms/:room_id/members/:member_id', (req, res) => {
  const { room_id, member_id } = req.params;
  db.run(
    `DELETE FROM room_members WHERE room_id = ? AND member_id = ?`,
    [room_id, member_id],
    () => res.sendSuccess(null, 'Đã kick thiết bị')
  );
});

app.delete('/rooms/:room_id', (req, res) => {
  const { room_id } = req.params;
  db.run(`DELETE FROM room_members WHERE room_id = ?`, [room_id]);
  db.run(`DELETE FROM rooms WHERE room_id = ?`, [room_id], () => {
    res.sendSuccess(null, 'Đã đóng phòng');
  });
});

// ==================== 4. VIDEOS LIBRARY ====================
app.get('/videos', (req, res) => {
  db.all(`SELECT * FROM videos ORDER BY created_at DESC`, [], (err, rows) => {
    res.sendSuccess({ videos: rows || [] });
  });
});

app.get('/videos/:video_id/download', (req, res) => {
  db.get(`SELECT * FROM videos WHERE video_id = ?`, [req.params.video_id], (err, vid) => {
    if (!vid) return res.sendError('9994', 'Không tìm thấy video');
    res.sendSuccess({ download_url: `/storage/videos/${vid.file_name}` });
  });
});

app.delete('/videos/:video_id', (req, res) => {
  db.run(`DELETE FROM videos WHERE video_id = ?`, [req.params.video_id], () => {
    res.sendSuccess(null, 'Đã xóa video');
  });
});

// Lắng nghe trên 0.0.0.0:3000 để cả máy tính lẫn điện thoại trong LAN kết nối được
app.listen(PORT, '0.0.0.0', () => {
  console.log(`==================================================`);    
  console.log(`Multi-Cam Server LAN đang chạy tại cổng ${PORT}`);
  console.log(`Test trên máy tính: http://localhost:${PORT}/api/health`);
  console.log(`==================================================`);
});