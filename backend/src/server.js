const express = require('express');
const cors = require('cors');
const db = require('./db');

const app = express();
app.use(cors());
app.use(express.json());
app.use('/storage', express.static('storage'));

// Helper chuẩn hóa response theo bảng mã lỗi đề bài
app.use((req, res, next) => {
  res.sendSuccess = (data = {}) => res.json({ code: '1000', message: 'OK', data });
  res.sendError = (code, message) => res.json({ code: String(code), message });
  next();
});

// Test route kiểm tra server sống hay chết
app.get('/api/health', (req, res) => {
  res.sendSuccess({ status: 'Server Multi-Cam Recorder is running!' });
});

// TODO: Gắn các route của nhóm vào đây
// app.use('/auth', require('./routes/auth'));
// app.use('/rooms', require('./routes/rooms'));
// app.use('/devices', require('./routes/devices'));
// app.use('/videos', require('./routes/videos'));

const PORT = 3000;
// Lắng nghe trên 0.0.0.0 để điện thoại cùng mạng Wi-Fi gọi được qua IP LAN
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server chạy tại http://0.0.0.0:${PORT}`);
});