const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
require('dotenv').config();

// Khởi tạo SQLite DB & seed tài khoản Controller mặc định
const { initPromise } = require('./db');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(
  cors({
    origin: '*',
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-chunk-sha256'],
  })
);

app.use(express.json({ limit: '15mb' }));

// Đảm bảo thư mục lưu trữ tồn tại
const videosDir = path.join(__dirname, '..', 'storage', 'videos');
const chunksDir = path.join(__dirname, '..', 'storage', 'chunks');
fs.mkdirSync(videosDir, { recursive: true });
fs.mkdirSync(chunksDir, { recursive: true });

// Có ?download=1 thì báo trình duyệt tải file về thay vì mở xem
app.use('/storage', (req, res, next) => {
  if (req.query.download) res.attachment();
  next();
});
app.use('/storage', express.static(path.join(__dirname, '..', 'storage')));

// Helper chuẩn hóa Response theo bảng mã lỗi đề bài (trang 23–24)
app.use((req, res, next) => {
  res.sendSuccess = (data = {}, message = 'OK') => {
    res.json({ code: '1000', message, data });
  };
  res.sendError = (code = '9999', message = 'Exception error', data = undefined) => {
    const payload = { code: String(code), message };
    if (data !== undefined) payload.data = data;
    res.json(payload);
  };
  next();
});

// Health Check kiểm tra kết nối mạng LAN
app.get('/api/health', (req, res) => {
  res.sendSuccess({ status: 'running', port: PORT }, 'Server Multi-Cam Recorder LAN đang hoạt động');
});

// Nhóm A & B (TV1 - Đức): Xác thực, OTP & Quản lý phòng
app.use('/auth', require('./routes/auth'));
app.use('/rooms', require('./routes/rooms'));

// Nhóm C, D & E (TV2 - Cường): Đồng bộ thiết bị, Chunk Upload & Thư viện Video
const devicesRoutePath = path.join(__dirname, 'routes', 'devices.js');
if (fs.existsSync(devicesRoutePath)) {
  app.use('/devices', require('./routes/devices'));
}

const videosRoutePath = path.join(__dirname, 'routes', 'videos.js');
if (fs.existsSync(videosRoutePath)) {
  app.use('/videos', require('./routes/videos'));
}

// Xử lý sai HTTP Method hoặc sai đường dẫn (mã 9997)
app.use((req, res) => {
  res.sendError('9997', 'Method is invalid');
});

// Bắt ngoại lệ chưa xử lý (mã 9999)
app.use((err, req, res, next) => {
  console.error('[Server Exception]', err);
  if (res.headersSent) return next(err);
  res.json({ code: '9999', message: err.message || 'Exception error' });
});

if (require.main === module) {
  initPromise.then(() => {
    app.listen(PORT, '0.0.0.0', () => {
      console.log('==================================================');
      console.log(`Multi-Cam Server LAN đang chạy tại http://0.0.0.0:${PORT}`);
      console.log(`Health check: http://localhost:${PORT}/api/health`);
      console.log('==================================================');
    });
  });
}

module.exports = app;
