const sqlite3 = require('sqlite3').verbose();
const bcrypt = require('bcryptjs');
const path = require('path');

const dbPath = path.resolve(__dirname, '../database.sqlite');
const db = new sqlite3.Database(dbPath);

db.serialize(async () => {
  // Bảng Users
  db.run(`CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    first_name TEXT,
    last_name TEXT,
    email TEXT UNIQUE,
    phone TEXT UNIQUE,
    password_hash TEXT,
    account_role TEXT DEFAULT 'remote',
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  // Bảng Devices
  db.run(`CREATE TABLE IF NOT EXISTS devices (
    device_id TEXT PRIMARY KEY,
    user_id TEXT,
    device_type INTEGER,
    device_name TEXT,
    camera_name TEXT,
    battery_level INTEGER DEFAULT 100,
    camera_facing TEXT DEFAULT 'back',
    last_ping_at DATETIME
  )`);

  // Bảng Rooms
  db.run(`CREATE TABLE IF NOT EXISTS rooms (
    room_id TEXT PRIMARY KEY,
    owner_id TEXT,
    room_name TEXT,
    invite_code TEXT UNIQUE,
    max_members INTEGER DEFAULT 8,
    status TEXT DEFAULT 'open',
    expires_at DATETIME
  )`);

  // Bảng Room Members
  db.run(`CREATE TABLE IF NOT EXISTS room_members (
    member_id TEXT PRIMARY KEY,
    room_id TEXT,
    device_id TEXT,
    grant_control INTEGER DEFAULT 1,
    joined_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  // Bảng Videos
  db.run(`CREATE TABLE IF NOT EXISTS videos (
    video_id TEXT PRIMARY KEY,
    room_id TEXT,
    uploader_id TEXT,
    file_name TEXT,
    file_path TEXT,
    file_size INTEGER,
    checksum_sha256 TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  // Tự động tạo duy nhất 1 tài khoản Controller mặc định (admin@hust.edu.vn / 123456)
  const hash = await bcrypt.hash('123456', 10);
  db.run(
    `INSERT OR IGNORE INTO users (id, first_name, last_name, email, phone, password_hash, account_role) 
     VALUES ('u_controller_01', 'Admin', 'Controller', 'admin@hust.edu.vn', '0900000000', ?, 'controller')`,
    [hash]
  );
});

module.exports = db;