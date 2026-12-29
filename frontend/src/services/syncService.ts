import { Platform } from 'react-native';
import * as Battery from 'expo-battery';
import { apiClient, ApiEnvelope } from '../api/client';

export interface RoomMemberInfo {
  member_id: string;
  room_id: string;
  user_id?: string;
  device_id: string;
  camera_name: string;
  battery_level: number;
  camera_facing?: 'front' | 'back';
  free_storage_mb?: number;
  is_online: string | number;
  joined_at?: string;
}

export interface RoomSyncData {
  room_id: string;
  room_name: string;
  invite_code: string;
  status: 'idle' | 'recording' | 'closed';
  is_recording: boolean;
  session_id: string | null;
  recording_started_at: string | null;
  is_kicked?: boolean;
  server_time?: string;
  members: RoomMemberInfo[];
}

export async function readDeviceBatteryPercent(): Promise<number> {
  try {
    if (Platform.OS === 'web') {
      return 100;
    }
    const level = await Battery.getBatteryLevelAsync();
    if (typeof level === 'number' && level >= 0 && level <= 1) {
      return Math.round(level * 100);
    }
    return 100;
  } catch {
    return 100;
  }
}

// API 16: POST /devices/:device_id/sync
export async function syncDeviceHeartbeat(params: {
  deviceId: string;
  cameraName?: string;
  cameraFacing?: 'front' | 'back';
}): Promise<number> {
  const battery = await readDeviceBatteryPercent();
  try {
    await apiClient.post<ApiEnvelope>(`/devices/${encodeURIComponent(params.deviceId)}/sync`, {
      battery_level: battery,
      camera_facing: params.cameraFacing || 'back',
      camera_name: params.cameraName,
    });
  } catch {
    // Không làm gián đoạn vòng lặp quay nếu rớt 1 nhịp mạng
  }
  return battery;
}

// API 17: GET /rooms/:room_id/sync
export async function fetchRoomSync(roomId: string, deviceId?: string): Promise<ApiEnvelope<RoomSyncData>> {
  const query = deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : '';
  const resp = await apiClient.get<ApiEnvelope<RoomSyncData>>(`/rooms/${encodeURIComponent(roomId)}/sync${query}`);
  return resp.data;
}

export interface RemotePollingCallbacks {
  roomId: string;
  deviceId: string;
  getCameraName: () => string;
  getCameraFacing: () => 'front' | 'back';
  intervalMs?: number;
  onRoomUpdated: (room: RoomSyncData, batteryLevel: number) => void;
  onStartRecordingCommand: (sessionId: string | null) => void;
  onStopRecordingCommand: () => void;
  onKickedFromRoom: () => void;
  onRoomClosed: () => void;
}

// Vòng lặp HTTP Polling 1.5s cho máy Remote Camera (TV4 - Giáp)
export function startRemoteRoomPolling(cb: RemotePollingCallbacks): () => void {
  let stopped = false;
  let busy = false;
  let lastRecordingState = false;
  let lastActiveSessionId: string | null = null;
  let tickCount = 0;
  let cachedBattery = 100;

  const intervalMs = cb.intervalMs || 1500;

  const tick = async () => {
    if (stopped || busy) return;
    busy = true;
    try {
      // Cứ 4 nhịp (~6 giây) gửi sync_device kèm % pin thật 1 lần để nhẹ mạng
      if (tickCount % 4 === 0) {
        cachedBattery = await syncDeviceHeartbeat({
          deviceId: cb.deviceId,
          cameraName: cb.getCameraName(),
          cameraFacing: cb.getCameraFacing(),
        });
      }
      tickCount += 1;

      const res = await fetchRoomSync(cb.roomId, cb.deviceId);
      if (stopped) return;

      if (res.code === '2005') {
        if (lastRecordingState) {
          lastRecordingState = false;
          cb.onStopRecordingCommand();
        }
        cb.onRoomClosed();
        return;
      }

      if (res.code === '1000' && res.data) {
        const room = res.data;

        if (room.is_kicked) {
          if (lastRecordingState) {
            lastRecordingState = false;
            cb.onStopRecordingCommand();
          }
          cb.onKickedFromRoom();
          return;
        }

        cb.onRoomUpdated(room, cachedBattery);

        const serverRecording = room.status === 'recording' || Boolean(room.is_recording);
        if (serverRecording && (!lastRecordingState || (room.session_id && room.session_id !== lastActiveSessionId))) {
          lastRecordingState = true;
          lastActiveSessionId = room.session_id || 'rec_live';
          cb.onStartRecordingCommand(room.session_id);
        } else if (!serverRecording && lastRecordingState) {
          lastRecordingState = false;
          cb.onStopRecordingCommand();
        }
      }
    } catch {
      // Tạm mất mạng LAN vài giây -> giữ trạng thái hiện tại, tự thử lại ở nhịp 1.5s kế tiếp
    } finally {
      busy = false;
    }
  };

  void tick();
  const timer = setInterval(tick, intervalMs);

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
