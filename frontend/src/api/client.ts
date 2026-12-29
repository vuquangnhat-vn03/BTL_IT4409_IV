import axios, { AxiosInstance, InternalAxiosRequestConfig } from 'axios';
import { Platform } from 'react-native';
import Constants from 'expo-constants';
import { getItem, setItem, removeItem, KEYS } from '../utils/storage';

export interface ApiEnvelope<T = any> {
  code: string;
  message: string;
  data?: T;
}

export interface AuthUser {
  id: string;
  user_id: string;
  first_name: string;
  last_name: string;
  email: string;
  phone?: string;
}

export interface SessionData {
  access_token: string;
  refresh_token: string;
  account_role: 'controller' | 'remote';
  user: AuthUser;
  device?: {
    device_id: string;
    camera_name: string;
  };
}

function detectDefaultServerUrl(): string {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location) {
    const host = window.location.hostname || 'localhost';
    return `http://${host}:3000`;
  }
  // Tự động lấy IP LAN của máy chạy Expo Metro Bundler để điện thoại thật kết nối ngay
  const hostUri =
    Constants.expoConfig?.hostUri ||
    (Constants as any).manifest2?.extra?.expoGo?.debuggerHost ||
    '';
  if (hostUri) {
    const lanHost = hostUri.split(':')[0];
    if (lanHost && /^\d+\.\d+\.\d+\.\d+$/.test(lanHost)) {
      return `http://${lanHost}:3000`;
    }
  }
  return 'http://192.168.1.10:3000';
}

let currentBaseUrl = detectDefaultServerUrl();
let currentAccessToken: string | null = null;
let currentRefreshToken: string | null = null;
let sessionExpiredListener: (() => void) | null = null;
let refreshPromise: Promise<string | null> | null = null;

export function onSessionExpired(cb: (() => void) | null) {
  sessionExpiredListener = cb;
}

export function getServerUrl(): string {
  return currentBaseUrl;
}

export async function loadInitialClientConfig(): Promise<SessionData | null> {
  const savedUrl = await getItem(KEYS.SERVER_URL);
  if (savedUrl) {
    currentBaseUrl = normalizeServerUrl(savedUrl);
  }
  currentAccessToken = await getItem(KEYS.ACCESS_TOKEN);
  currentRefreshToken = await getItem(KEYS.REFRESH_TOKEN);
  const rawProfile = await getItem(KEYS.USER_PROFILE);
  if (currentAccessToken && rawProfile) {
    try {
      const parsed = JSON.parse(rawProfile) as SessionData;
      return {
        ...parsed,
        access_token: currentAccessToken,
        refresh_token: currentRefreshToken || parsed.refresh_token,
      };
    } catch {
      return null;
    }
  }
  return null;
}

export function normalizeServerUrl(input: string): string {
  let clean = input.trim().replace(/\/+$/, '');
  if (!clean) return detectDefaultServerUrl();
  if (!/^https?:\/\//i.test(clean)) {
    clean = `http://${clean}`;
  }
  // Nếu chỉ nhập IP mà quên :3000 thì tự gắn :3000
  try {
    const u = new URL(clean);
    if (!u.port && u.protocol === 'http:') {
      u.port = '3000';
      clean = u.toString().replace(/\/+$/, '');
    }
  } catch {
    // giữ nguyên
  }
  return clean;
}

export async function setServerUrl(url: string): Promise<string> {
  const normalized = normalizeServerUrl(url);
  currentBaseUrl = normalized;
  await setItem(KEYS.SERVER_URL, normalized);
  return normalized;
}

export async function persistSession(session: SessionData): Promise<void> {
  currentAccessToken = session.access_token;
  currentRefreshToken = session.refresh_token;
  await setItem(KEYS.ACCESS_TOKEN, session.access_token);
  await setItem(KEYS.REFRESH_TOKEN, session.refresh_token);
  await setItem(KEYS.USER_PROFILE, JSON.stringify(session));
}

export async function clearSession(): Promise<void> {
  currentAccessToken = null;
  currentRefreshToken = null;
  await removeItem(KEYS.ACCESS_TOKEN);
  await removeItem(KEYS.REFRESH_TOKEN);
  await removeItem(KEYS.USER_PROFILE);
}

export function getErrorMessageByCode(code?: string, serverMsg?: string): string {
  switch (code) {
    case '1001':
      return 'Không thể kết nối cơ sở dữ liệu máy chủ.';
    case '1002':
      return 'Thiếu thông tin bắt buộc. Vui lòng kiểm tra lại.';
    case '1003':
      return 'Sai kiểu dữ liệu gửi lên máy chủ.';
    case '1004':
      return serverMsg || 'Dữ liệu nhập không hợp lệ.';
    case '1006':
      return 'Video vượt quá giới hạn 1 GB.';
    case '1007':
      return 'Tải mảnh video thất bại, đang thử lại...';
    case '1009':
      return 'Tài khoản của bạn không có quyền thực hiện thao tác này.';
    case '1012':
      return 'Vui lòng đợi đủ 120 giây trước khi yêu cầu gửi lại mã xác thực.';
    case '2001':
      return 'Mã mời không đúng hoặc đã hết hạn. Vui lòng xin mã mới từ Controller.';
    case '2002':
      return 'Phòng đã đầy (đạt số máy tối đa).';
    case '2003':
      return 'Thiết bị đang ở trong một phòng khác.';
    case '2005':
      return 'Phòng đã bị đóng hoặc Controller đã đăng xuất.';
    case '2006':
      return 'Trạng thái phiên quay đã thay đổi, đang đồng bộ lại.';
    case '3001':
      return 'Phiên tải lên đã hết hạn, cần mở phiên upload mới.';
    case '3002':
      return 'Còn thiếu mảnh dữ liệu chưa tải đủ.';
    case '3003':
      return 'Mã băm SHA-256 không khớp, đang gửi lại.';
    case '3005':
      return 'Video này đã có sẵn trên máy chủ.';
    case '4001':
      return 'Video không tồn tại hoặc đã bị xóa khỏi máy chủ.';
    case '4002':
      return 'Đang có một lượt tải khác chưa hoàn tất.';
    case '9993':
      return 'Mã xác thực 6 số không đúng hoặc đã hết hạn.';
    case '9994':
      return 'Chưa có dữ liệu.';
    case '9995':
      return serverMsg || 'Tài khoản không tồn tại hoặc chưa kích hoạt mã OTP.';
    case '9996':
      return 'Email hoặc số điện thoại này đã được đăng ký.';
    case '9998':
      return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.';
    default:
      return serverMsg || 'Không thể kết nối máy chủ LAN. Hãy kiểm tra lại IP Server.';
  }
}

export const apiClient: AxiosInstance = axios.create({
  timeout: 15000,
});

apiClient.interceptors.request.use((config: InternalAxiosRequestConfig) => {
  config.baseURL = currentBaseUrl;
  if (currentAccessToken && config.headers) {
    config.headers.Authorization = `Bearer ${currentAccessToken}`;
  }
  return config;
});

async function tryRefreshOnce(): Promise<string | null> {
  if (!currentRefreshToken) return null;
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    try {
      const resp = await axios.post<ApiEnvelope<{ access_token: string; refresh_token: string }>>(
        `${currentBaseUrl}/auth/refresh`,
        { refresh_token: currentRefreshToken },
        { timeout: 10000 }
      );
      if (resp.data?.code === '1000' && resp.data.data?.access_token) {
        currentAccessToken = resp.data.data.access_token;
        currentRefreshToken = resp.data.data.refresh_token || currentRefreshToken;
        await setItem(KEYS.ACCESS_TOKEN, currentAccessToken);
        if (currentRefreshToken) {
          await setItem(KEYS.REFRESH_TOKEN, currentRefreshToken);
        }
        return currentAccessToken;
      }
      return null;
    } catch {
      return null;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

// Tự động refresh_token ĐÚNG MỘT LẦN khi gặp mã 9998 (trang 23 & 32 PDF)
apiClient.interceptors.response.use(async (response) => {
  const body = response.data as ApiEnvelope | undefined;
  const originalConfig = response.config as InternalAxiosRequestConfig & { _retried9998?: boolean };

  if (
    body &&
    String(body.code) === '9998' &&
    !originalConfig._retried9998 &&
    !originalConfig.url?.includes('/auth/refresh') &&
    !originalConfig.url?.includes('/auth/login')
  ) {
    originalConfig._retried9998 = true;
    const newToken = await tryRefreshOnce();
    if (newToken) {
      originalConfig.headers.Authorization = `Bearer ${newToken}`;
      return apiClient.request(originalConfig);
    }
    await clearSession();
    if (sessionExpiredListener) sessionExpiredListener();
  }

  return response;
});

export async function checkServerHealth(customUrl?: string): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  const targetUrl = customUrl ? normalizeServerUrl(customUrl) : currentBaseUrl;
  const start = Date.now();
  try {
    const resp = await axios.get<ApiEnvelope>(`${targetUrl}/api/health`, { timeout: 4000 });
    const latencyMs = Date.now() - start;
    if (resp.data?.code === '1000') {
      return { ok: true, latencyMs, message: `Kết nối thành công (${latencyMs} ms)` };
    }
    return { ok: false, latencyMs, message: resp.data?.message || 'Phản hồi không hợp lệ' };
  } catch (err: any) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message: `Không gọi được ${targetUrl} (${err?.message || 'Lỗi mạng'})`,
    };
  }
}
