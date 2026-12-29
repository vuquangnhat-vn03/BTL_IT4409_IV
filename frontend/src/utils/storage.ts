import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';

const KEYS = {
  SERVER_URL: 'mc_server_url',
  ACCESS_TOKEN: 'mc_access_token',
  REFRESH_TOKEN: 'mc_refresh_token',
  USER_PROFILE: 'mc_user_profile',
  DEVICE_ID: 'mc_device_id',
  CAMERA_NAME: 'mc_camera_name',
  LOCAL_VIDEOS: 'mc_local_videos',
};

const memoryFallback = new Map<string, string>();

export async function setItem(key: string, value: string): Promise<void> {
  try {
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(key, value);
        return;
      }
      memoryFallback.set(key, value);
      return;
    }
    await SecureStore.setItemAsync(key, value);
  } catch {
    memoryFallback.set(key, value);
  }
}

export async function getItem(key: string): Promise<string | null> {
  try {
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.localStorage) {
        return window.localStorage.getItem(key);
      }
      return memoryFallback.get(key) ?? null;
    }
    return await SecureStore.getItemAsync(key);
  } catch {
    return memoryFallback.get(key) ?? null;
  }
}

export async function removeItem(key: string): Promise<void> {
  try {
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.removeItem(key);
        return;
      }
      memoryFallback.delete(key);
      return;
    }
    await SecureStore.deleteItemAsync(key);
  } catch {
    memoryFallback.delete(key);
  }
}

export async function getOrCreateDeviceId(): Promise<string> {
  const existing = await getItem(KEYS.DEVICE_ID);
  if (existing) return existing;

  let uuid = '';
  try {
    uuid = 'dv_' + Crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  } catch {
    uuid = 'dv_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  }
  await setItem(KEYS.DEVICE_ID, uuid);
  return uuid;
}

export function getDeviceTypeCode(): number {
  if (Platform.OS === 'android') return 1;
  if (Platform.OS === 'ios') return 2;
  return 4; // web
}

export interface LocalClipMeta {
  local_uid: string;
  video_id?: string;
  file_name: string;
  local_uri: string;
  stream_url?: string;
  file_size: number;
  duration_sec: number;
  uploaded: boolean;
  created_at: string;
}

export async function getSavedLocalClips(): Promise<LocalClipMeta[]> {
  const raw = await getItem(KEYS.LOCAL_VIDEOS);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as LocalClipMeta[];
  } catch {
    return [];
  }
}

export async function saveLocalClipMeta(clip: LocalClipMeta): Promise<void> {
  const list = await getSavedLocalClips();
  const idx = list.findIndex((item) => item.local_uid === clip.local_uid);
  if (idx >= 0) {
    list[idx] = { ...list[idx], ...clip };
  } else {
    list.unshift(clip);
  }
  await setItem(KEYS.LOCAL_VIDEOS, JSON.stringify(list.slice(0, 50)));
}

export { KEYS };
