const sqlite3 = require('sqlite3').verbose();
const bcrypt = require('bcryptjs');
const path = require('path');

const dbPath = path.resolve(__dirname, '../database.sqlite');
const db = new sqlite3.Database(dbPath);

function dbRun(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) return reject(err);
      resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function dbGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) return reject(err);
      resolve(row || null);
    });
  });
}

function dbAll(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) return reject(err);
      resolve(rows || []);
    });
  });
}

async function ensureColumn(table, column, definition) {
  const cols = await dbAll(`PRAGMA table_info(${table})`);
  if (cols.length > 0 && !cols.some((c) => c.name === column)) {
    await dbRun(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

const initPromise = (async () => {
  await dbRun('PRAGMA journal_mode = WAL');

  // 1. Bảng Users (is_active mặc định = 0 cho tài khoản Remote chờ xác thực OTP)
  await dbRun(`CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    first_name TEXT,
    last_name TEXT,
    email TEXT UNIQUE,
    phone TEXT UNIQUE,
    password_hash TEXT,
    account_role TEXT DEFAULT 'remote',
    is_active INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now'))
  )`);
  await ensureColumn('users', 'id', 'TEXT');
  await ensureColumn('users', 'password_hash', 'TEXT');
  await ensureColumn('users', 'created_at', 'TEXT');

  // 2. Bảng Verify Codes (OTP 6 số, cooldown 120s, hạn 300s)
  await dbRun(`CREATE TABLE IF NOT EXISTS verify_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target TEXT NOT NULL,
    purpose TEXT DEFAULT 'signup',
    code_verify TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    sent_at INTEGER NOT NULL
  )`);

  // 3. Bảng Refresh Tokens (hỗ trợ đăng nhập đồng thời trên nhiều thiết bị)
  await dbRun(`CREATE TABLE IF NOT EXISTS refresh_tokens (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    device_id TEXT,
    expires_at INTEGER NOT NULL,
    created_at TEXT DEFAULT (datetime('now'))
  )`);

  // 4. Bảng Devices
  await dbRun(`CREATE TABLE IF NOT EXISTS devices (
    device_id TEXT PRIMARY KEY,
    user_id TEXT,
    device_type INTEGER DEFAULT 4,
    device_name TEXT,
    camera_name TEXT,
    battery_level INTEGER DEFAULT 100,
    camera_facing TEXT DEFAULT 'back',
    free_storage_mb INTEGER DEFAULT 0,
    last_ping_at INTEGER
  )`);
  await ensureColumn('devices', 'free_storage_mb', 'INTEGER DEFAULT 0');

  // 5. Bảng Rooms
  await dbRun(`CREATE TABLE IF NOT EXISTS rooms (
    room_id TEXT PRIMARY KEY,
    owner_id TEXT,
    room_name TEXT,
    invite_code TEXT UNIQUE,
    max_members INTEGER DEFAULT 8,
    status TEXT DEFAULT 'idle',
    current_session_id TEXT,
    recording_started_at TEXT,
    expires_at TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )`);
  await ensureColumn('rooms', 'owner_id', 'TEXT');
  await ensureColumn('rooms', 'current_session_id', 'TEXT');
  await ensureColumn('rooms', 'recording_started_at', 'TEXT');
  await ensureColumn('rooms', 'expires_at', 'TEXT');
  await ensureColumn('rooms', 'created_at', 'TEXT');

  // 6. Bảng Room Members
  await dbRun(`CREATE TABLE IF NOT EXISTS room_members (
    member_id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    user_id TEXT,
    device_id TEXT NOT NULL,
    camera_name TEXT,
    battery_level INTEGER DEFAULT 100,
    camera_facing TEXT DEFAULT 'back',
    grant_control INTEGER DEFAULT 1,
    is_online INTEGER DEFAULT 1,
    last_ping_at INTEGER,
    joined_at TEXT DEFAULT (datetime('now'))
  )`);
  await ensureColumn('room_members', 'user_id', 'TEXT');
  await ensureColumn('room_members', 'camera_name', 'TEXT');
  await ensureColumn('room_members', 'battery_level', 'INTEGER DEFAULT 100');
  await ensureColumn('room_members', 'camera_facing', "TEXT DEFAULT 'back'");
  await ensureColumn('room_members', 'grant_control', 'INTEGER DEFAULT 1');
  await ensureColumn('room_members', 'is_online', 'INTEGER DEFAULT 1');
  await ensureColumn('room_members', 'last_ping_at', 'INTEGER');
  await ensureColumn('room_members', 'joined_at', 'TEXT');

  // 7. Bảng Command Logs (chống trùng client_command_id - mã 1010)
  await dbRun(`CREATE TABLE IF NOT EXISTS command_logs (
    command_id TEXT PRIMARY KEY,
    room_id TEXT,
    action TEXT,
    created_at INTEGER
  )`);

  // 8. Bảng Upload Sessions & Upload Chunks (upload từng mảnh 5MB + SHA-256)
  await dbRun(`CREATE TABLE IF NOT EXISTS upload_sessions (
    upload_id TEXT PRIMARY KEY,
    room_id TEXT,
    uploader_id TEXT,
    device_id TEXT,
    camera_name TEXT,
    local_video_uid TEXT,
    file_name TEXT,
    file_size INTEGER,
    chunk_size INTEGER,
    total_chunks INTEGER,
    checksum_sha256 TEXT,
    duration_sec REAL DEFAULT 0,
    status TEXT DEFAULT 'uploading',
    expires_at INTEGER,
    created_at TEXT DEFAULT (datetime('now'))
  )`);

  await dbRun(`CREATE TABLE IF NOT EXISTS upload_chunks (
    upload_id TEXT NOT NULL,
    chunk_index INTEGER NOT NULL,
    size INTEGER DEFAULT 0,
    checksum_sha256 TEXT,
    uploaded_at INTEGER,
    PRIMARY KEY (upload_id, chunk_index)
  )`);

  // 9. Bảng Videos
  await dbRun(`CREATE TABLE IF NOT EXISTS videos (
    video_id TEXT PRIMARY KEY,
    room_id TEXT,
    uploader_id TEXT,
    device_id TEXT,
    camera_name TEXT,
    local_video_uid TEXT,
    file_name TEXT,
    stored_name TEXT,
    file_path TEXT,
    file_size INTEGER DEFAULT 0,
    duration_sec REAL DEFAULT 0,
    checksum_sha256 TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )`);
  await ensureColumn('videos', 'room_id', 'TEXT');
  await ensureColumn('videos', 'uploader_id', 'TEXT');
  await ensureColumn('videos', 'device_id', 'TEXT');
  await ensureColumn('videos', 'camera_name', 'TEXT');
  await ensureColumn('videos', 'local_video_uid', 'TEXT');
  await ensureColumn('videos', 'stored_name', 'TEXT');
  await ensureColumn('videos', 'file_path', 'TEXT');
  await ensureColumn('videos', 'duration_sec', 'REAL DEFAULT 0');
  await ensureColumn('videos', 'checksum_sha256', 'TEXT');

  // Seed duy nhất 1 tài khoản Controller mặc định (admin@hust.edu.vn / 123456)
  const existingAdmin = await dbGet(`SELECT * FROM users WHERE email = ?`, ['admin@hust.edu.vn']);
  const adminHash = await bcrypt.hash('123456', 10);
  if (!existingAdmin) {
    await dbRun(
      `INSERT INTO users (id, first_name, last_name, email, phone, password_hash, account_role, is_active, created_at)
       VALUES ('u_controller_01', 'Admin', 'Controller', 'admin@hust.edu.vn', '0900000000', ?, 'controller', 1, datetime('now'))`,
      [adminHash]
    );
  } else if (!existingAdmin.password_hash || !existingAdmin.id) {
    await dbRun(
      `UPDATE users SET id = COALESCE(id, 'u_controller_01'), password_hash = ?, account_role = 'controller', is_active = 1
       WHERE email = 'admin@hust.edu.vn'`,
      [adminHash]
    );
  }
})().catch((err) => {
  console.error('[DB Init Error]', err);
});

module.exports = {
  db,
  dbRun,
  dbGet,
  dbAll,
  initPromise,
};
