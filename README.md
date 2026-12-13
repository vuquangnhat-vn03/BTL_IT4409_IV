# Multi-Cam Recorder — Thu thập dữ liệu tập chuẩn AI (BTL IV - IT4409)

Ứng dụng đa nền tảng (**React Native Expo** cho cả Web Local & Mobile App + **Node.js/SQLite3** local server) cho phép 1 máy **Controller** đồng bộ điều khiển nhiều máy **Remote Camera** cùng bắt đầu/dừng quay video `.mp4` qua mạng LAN và tự động upload clip về server.

## 1. Phạm vi chức năng (11/15 chức năng — 73.3%)
- **Xác thực & Tài khoản:** Đăng nhập (phân quyền tự động Controller/Remote), Đăng ký tài khoản Remote kèm xác thực OTP 6 số, Tự động làm mới `access_token` (mã `9998`), Đăng xuất.
- **Phòng & Kết nối mạng LAN:** Controller đóng vai trò server local (`0.0.0.0:3000`), tạo phòng & phát mã mời 6 ký tự; Remote nhập mã mời và xác nhận cấp quyền điều khiển (`grant_control`); Controller xem danh sách máy, theo dõi pin và loại (kick) máy khỏi phòng.
- **Đồng bộ quay & Tự động upload:** Controller điều khiển Start/Stop quay đồng loạt toàn phòng qua HTTP Polling 1.5s; Remote tự động cắt mảnh (chunk 5MB) kèm mã băm SHA-256 và upload nền ngay sau khi dừng quay.
- **Thư viện Video:** Controller xem danh sách, phát trực tiếp, tải video về máy và xóa clip; Remote chỉ xem được video trên ứng dụng, bị khóa quyền tải về.

## 2. Phân công nhóm & Nhánh Git (4 Thành viên)
| Thành viên | Nhánh Git | Vai trò & Phạm vi phụ trách |
| :--- | :--- | :--- |
| **TV1 (Leader)** | `be/auth-rooms` | Nâng cấp CSDL SQLite3, Middleware JWT/Role (`1009`), 12 API Nhóm A & B (Auth, OTP, Rooms, Kick), Tổng hợp báo cáo. |
| **TV2 (Cường)** | `be/sync-upload` | 12 API Nhóm C, D, E (`sync_device`, `sync_room`, `start/stop`, Chunked Upload 5MB + SHA-256, quản lý Videos), cấu hình Laptop Server. |
| **TV3 (Vũ Quang Nhật)** | `fe/core-controller` | Khởi tạo Expo React Native, API Client (nhập IP LAN động, interceptor `9998`), UI Auth/OTP, Dashboard Controller (tạo phòng, lưới thiết bị, REC, Kick), Thư viện Video & Cài đặt. |
| **TV4** | `fe/remote-cam` | Màn Join Room (`grant_control`), tích hợp `expo-camera` quay `.mp4`, Polling 1.5s nhận lệnh Start/Stop, Auto-Upload Engine & Thư viện Remote. |

## 3. Tài khoản mặc định & Cấu trúc thư mục
- **Tài khoản Controller duy nhất (cấp sẵn):** `admin@hust.edu.vn` / `123456`
- **Tài khoản Remote:** Đăng ký trực tiếp trên ứng dụng.

```text
BTL_IT4409_IV/
├── backend/                  # Node.js + Express + SQLite3 (Chạy trên Laptop Server)
│   ├── src/
│   │   ├── db.js             # Khởi tạo bảng & seed tài khoản Controller
│   │   ├── server.js         # Entry point (0.0.0.0:3000) & chuẩn hóa response code
│   │   └── routes/           # auth.js, rooms.js, devices.js, videos.js
│   └── storage/videos/       # Thư mục lưu trữ file .mp4 upload lên
└── frontend/                 # React Native (Expo Web Controller + Mobile Remote)
    ├── App.tsx               # Điều hướng chính theo role & Bottom Tab Bar (3 tabs)
    └── src/
        ├── api/client.ts     # Axios + IP LAN động + Auto Refresh Token (9998)
        └── screens/          # auth/, controller/, library/, settings/