import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  Alert,
  Platform,
} from 'react-native';
import { apiClient, ApiEnvelope, getErrorMessageByCode } from '../../api/client';

interface RoomMemberInfo {
  member_id: string;
  room_id: string;
  user_id?: string;
  device_id: string;
  camera_name: string;
  battery_level: number;
  is_online: string | number;
}

interface RoomSyncData {
  room_id: string;
  room_name: string;
  invite_code: string;
  status: 'idle' | 'recording' | 'closed';
  is_recording: boolean;
  session_id: string | null;
  recording_started_at: string | null;
  members: RoomMemberInfo[];
}

async function fetchRoomSync(roomId: string): Promise<ApiEnvelope<RoomSyncData>> {
  const resp = await apiClient.get<ApiEnvelope<RoomSyncData>>(`/rooms/${encodeURIComponent(roomId)}/sync`);
  return resp.data;
}

function formatElapsed(sec: number): string {
  const h = Math.floor(sec / 3600)
    .toString()
    .padStart(2, '0');
  const m = Math.floor((sec % 3600) / 60)
    .toString()
    .padStart(2, '0');
  const s = (sec % 60).toString().padStart(2, '0');
  return `${h}:${m}:${s}`;
}

export default function ControllerRoomScreen() {
  const [room, setRoom] = useState<RoomSyncData | null>(null);
  const [loading, setLoading] = useState(true);
  const [cmdLoading, setCmdLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [elapsedSec, setElapsedSec] = useState(0);

  const ensureOpenRoom = useCallback(async (forceNew = false) => {
    setLoading(true);
    setErrorMsg('');
    try {
      const resp = await apiClient.post<ApiEnvelope<any>>('/rooms', {
        room_name: 'Phòng quay IT4409',
        max_members: 8,
        force_new: forceNew,
      });

      if (resp.data.code !== '1000' || !resp.data.data) {
        setErrorMsg(getErrorMessageByCode(resp.data.code, resp.data.message));
        return;
      }

      const d = resp.data.data;
      setRoom({
        room_id: d.room_id,
        room_name: d.room_name || 'Phòng quay IT4409',
        invite_code: d.invite_code,
        status: d.status || 'idle',
        is_recording: d.status === 'recording' || Boolean(d.is_recording),
        session_id: d.session_id || null,
        recording_started_at: d.recording_started_at || null,
        members: d.members || [],
      });
    } catch {
      setErrorMsg('Không thể khởi tạo phòng trên Server LAN.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void ensureOpenRoom(false);
  }, [ensureOpenRoom]);

  // Polling 1.5s cập nhật danh sách máy Remote, % pin và trạng thái phòng
  useEffect(() => {
    if (!room?.room_id) return;
    let active = true;

    const timer = setInterval(async () => {
      try {
        const syncRes = await fetchRoomSync(room.room_id);
        if (!active) return;
        if (syncRes.code === '1000' && syncRes.data) {
          setRoom(syncRes.data);
        }
      } catch {
        // bỏ qua 1 nhịp mạng trễ
      }
    }, 1500);

    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [room?.room_id]);

  // Đồng hồ đếm thời gian quay (00:00:00)
  useEffect(() => {
    if (!room?.is_recording && room?.status !== 'recording') {
      setElapsedSec(0);
      return;
    }

    const startMs = room.recording_started_at ? new Date(room.recording_started_at).getTime() : Date.now();
    const updateClock = () => {
      const diff = Math.max(0, Math.floor((Date.now() - startMs) / 1000));
      setElapsedSec(diff);
    };
    updateClock();
    const t = setInterval(updateClock, 1000);
    return () => clearInterval(t);
  }, [room?.is_recording, room?.status, room?.recording_started_at]);

  const handleToggleRecording = async () => {
    if (!room || cmdLoading) return;
    const isRec = room.status === 'recording' || room.is_recording;
    const endpoint = isRec
      ? `/rooms/${encodeURIComponent(room.room_id)}/recording/stop`
      : `/rooms/${encodeURIComponent(room.room_id)}/recording/start`;

    const clientCommandId = `cmd_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    setCmdLoading(true);
    setErrorMsg('');
    try {
      const resp = await apiClient.post<ApiEnvelope<any>>(endpoint, {
        client_command_id: clientCommandId,
      });

      if (resp.data.code === '1000' || resp.data.code === '1010') {
        const nextStatus = isRec ? 'idle' : 'recording';
        setRoom((prev) =>
          prev
            ? {
                ...prev,
                status: nextStatus,
                is_recording: !isRec,
                recording_started_at: !isRec ? new Date().toISOString() : null,
              }
            : prev
        );
      } else if (resp.data.code === '2006') {
        const fresh = await fetchRoomSync(room.room_id);
        if (fresh.code === '1000' && fresh.data) setRoom(fresh.data);
      } else {
        setErrorMsg(getErrorMessageByCode(resp.data.code, resp.data.message));
      }
    } catch {
      setErrorMsg('Lỗi gửi lệnh điều khiển quay tới Server.');
    } finally {
      setCmdLoading(false);
    }
  };

  const handleKickMember = async (member: RoomMemberInfo) => {
    if (!room) return;
    const doKick = async () => {
      try {
        const resp = await apiClient.delete<ApiEnvelope>(
          `/rooms/${encodeURIComponent(room.room_id)}/members/${encodeURIComponent(member.member_id)}`
        );
        if (resp.data.code === '1000') {
          setRoom((prev) =>
            prev
              ? { ...prev, members: prev.members.filter((m) => m.member_id !== member.member_id) }
              : prev
          );
        }
      } catch {
        setErrorMsg('Không thể loại thiết bị khỏi phòng.');
      }
    };

    if (Platform.OS === 'web') {
      if (window.confirm(`Loại máy "${member.camera_name}" ra khỏi phòng quay?`)) {
        await doKick();
      }
    } else {
      Alert.alert('Loại thiết bị', `Loại máy "${member.camera_name}" ra khỏi phòng quay?`, [
        { text: 'Huỷ', style: 'cancel' },
        { text: 'Loại khỏi phòng', style: 'destructive', onPress: doKick },
      ]);
    }
  };

  const handleCloseAndNewRoom = async () => {
    if (!room) return;
    try {
      await apiClient.delete(`/rooms/${encodeURIComponent(room.room_id)}`);
      await ensureOpenRoom(true);
    } catch {
      setErrorMsg('Không thể đóng phòng hiện tại.');
    }
  };

  if (loading) {
    return (
      <View style={styles.centerBox}>
        <ActivityIndicator size="large" color="#F97316" />
        <Text style={styles.loadingText}>Đang khởi tạo Phòng điều khiển Controller...</Text>
      </View>
    );
  }

  const isRec = room?.status === 'recording' || Boolean(room?.is_recording);
  const members = room?.members || [];
  // Lấp đầy tối thiểu 4 ô monitor giống mockup trang 39
  const totalSlots = Math.max(4, members.length);
  const slots = Array.from({ length: totalSlots }, (_, idx) => members[idx] || null);

  return (
    <View style={styles.container}>
      {/* Top Bar: Mã phòng 6 ký tự cỡ lớn */}
      <View style={styles.topHeader}>
        <View>
          <Text style={styles.headerSub}>CONTROLLER MONITOR</Text>
          <Text style={styles.roomTitle}>{room?.room_name || 'Phòng quay IT4409'}</Text>
        </View>

        <View style={styles.inviteBox}>
          <Text style={styles.inviteLabel}>MÃ MỜI 6 KÝ TỰ</Text>
          <Text style={styles.inviteCode}>{room?.invite_code || '------'}</Text>
        </View>
      </View>

      {errorMsg ? (
        <View style={styles.errorBar}>
          <Text style={styles.errorText}>{errorMsg}</Text>
        </View>
      ) : null}

      {/* Lưới giám sát đa Camera (2 cột) */}
      <ScrollView contentContainerStyle={styles.gridContainer}>
        <View style={styles.gridWrap}>
          {slots.map((member, index) => {
            if (!member) {
              return (
                <View key={`empty_${index}`} style={styles.emptySlot}>
                  <Text style={styles.emptySlotIcon}>📷</Text>
                  <Text style={styles.emptySlotText}>Đang chờ máy Remote #{index + 1} tham gia...</Text>
                </View>
              );
            }

            const online = String(member.is_online) === '1';
            return (
              <View
                key={member.member_id}
                style={[styles.camCard, isRec && online && styles.camCardRecording]}
              >
                <View style={styles.camHeader}>
                  <View style={styles.camTitleRow}>
                    <View
                      style={[
                        styles.onlineDot,
                        { backgroundColor: online ? '#22C55E' : '#6B7280' },
                      ]}
                    />
                    <Text style={styles.camName} numberOfLines={1}>
                      {member.camera_name}
                    </Text>
                  </View>

                  <Text style={styles.batteryText}>🔋 {member.battery_level ?? 100}%</Text>
                </View>

                <View style={styles.camPreviewBody}>
                  <Text style={styles.camDeviceId}>ID: {member.device_id}</Text>
                  <Text style={styles.camStateLabel}>
                    {isRec ? '● ĐANG QUAY ĐỒNG BỘ (.MP4)' : 'SẴN SÀNG NHẬN LỆNH'}
                  </Text>
                </View>

                <View style={styles.camFooter}>
                  <View style={styles.resBadge}>
                    <Text style={styles.resText}>720p • MP4</Text>
                  </View>

                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    {isRec && (
                      <View style={styles.onAirBadge}>
                        <Text style={styles.onAirText}>ON AIR</Text>
                      </View>
                    )}

                    <TouchableOpacity
                      style={styles.kickBtn}
                      onPress={() => handleKickMember(member)}
                    >
                      <Text style={styles.kickBtnText}>Kick</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </View>
            );
          })}
        </View>
      </ScrollView>

      {/* Thanh điều khiển đồng bộ Start/Stop dưới đáy (giống trang 39 PDF) */}
      <View style={styles.controlBar}>
        <View style={styles.timerBox}>
          <Text style={[styles.timerText, isRec && { color: '#EF4444' }]}>
            {formatElapsed(elapsedSec)}
          </Text>
          <Text style={styles.connectedText}>{members.length} thiết bị kết nối</Text>
        </View>

        <TouchableOpacity
          style={[styles.recOuterBtn, isRec && styles.recOuterActive]}
          onPress={handleToggleRecording}
          disabled={cmdLoading}
        >
          <View style={[styles.recInnerShape, isRec ? styles.stopSquare : styles.recCircle]} />
        </TouchableOpacity>

        <View style={styles.rightActions}>
          <TouchableOpacity
            style={styles.closeRoomBtn}
            onPress={handleCloseAndNewRoom}
            disabled={isRec}
          >
            <Text style={[styles.closeRoomText, isRec && { opacity: 0.4 }]}>Đóng & Tạo mã mới</Text>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0B0D10',
  },
  centerBox: {
    flex: 1,
    backgroundColor: '#0B0D10',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  loadingText: {
    color: '#9CA3AF',
    marginTop: 12,
    fontSize: 14,
  },
  topHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#14181F',
    borderBottomWidth: 1,
    borderBottomColor: '#262C36',
  },
  headerSub: {
    color: '#F97316',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
  },
  roomTitle: {
    color: '#F9FAFB',
    fontSize: 17,
    fontWeight: '800',
    marginTop: 2,
  },
  inviteBox: {
    backgroundColor: '#0B0D10',
    borderWidth: 1.5,
    borderColor: '#F97316',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 6,
    alignItems: 'center',
  },
  inviteLabel: {
    color: '#9CA3AF',
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.8,
  },
  inviteCode: {
    color: '#F9FAFB',
    fontSize: 22,
    fontWeight: '900',
    letterSpacing: 3,
  },
  errorBar: {
    backgroundColor: '#3F1518',
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  errorText: {
    color: '#FCA5A5',
    fontSize: 12,
    fontWeight: '600',
  },
  gridContainer: {
    padding: 12,
  },
  gridWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
  },
  emptySlot: {
    width: '48.8%',
    minHeight: 165,
    backgroundColor: '#12161D',
    borderRadius: 12,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#262C36',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 14,
    marginBottom: 12,
  },
  emptySlotIcon: {
    fontSize: 24,
    opacity: 0.4,
    marginBottom: 6,
  },
  emptySlotText: {
    color: '#6B7280',
    fontSize: 12,
    textAlign: 'center',
  },
  camCard: {
    width: '48.8%',
    minHeight: 165,
    backgroundColor: '#14181F',
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#2E3644',
    padding: 12,
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  camCardRecording: {
    borderColor: '#EF4444',
    backgroundColor: '#1A1215',
  },
  camHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  camTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    marginRight: 6,
  },
  onlineDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginRight: 6,
  },
  camName: {
    color: '#F9FAFB',
    fontSize: 13,
    fontWeight: '700',
    flex: 1,
  },
  batteryText: {
    color: '#22C55E',
    fontSize: 11,
    fontWeight: '700',
  },
  camPreviewBody: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 18,
  },
  camDeviceId: {
    color: '#6B7280',
    fontSize: 11,
    marginBottom: 4,
  },
  camStateLabel: {
    color: '#D1D5DB',
    fontSize: 11,
    fontWeight: '700',
    textAlign: 'center',
  },
  camFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  resBadge: {
    backgroundColor: '#1F2937',
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 5,
  },
  resText: {
    color: '#9CA3AF',
    fontSize: 10,
    fontWeight: '600',
  },
  onAirBadge: {
    backgroundColor: '#EF4444',
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 4,
  },
  onAirText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '900',
  },
  kickBtn: {
    backgroundColor: '#3F1518',
    borderWidth: 1,
    borderColor: '#EF4444',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 5,
  },
  kickBtnText: {
    color: '#FCA5A5',
    fontSize: 11,
    fontWeight: '700',
  },
  controlBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#14181F',
    borderTopWidth: 1,
    borderTopColor: '#262C36',
  },
  timerBox: {
    flex: 1,
  },
  timerText: {
    color: '#F9FAFB',
    fontSize: 20,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  connectedText: {
    color: '#9CA3AF',
    fontSize: 11,
    marginTop: 2,
  },
  recOuterBtn: {
    width: 62,
    height: 62,
    borderRadius: 31,
    borderWidth: 3,
    borderColor: '#F9FAFB',
    alignItems: 'center',
    justifyContent: 'center',
  },
  recOuterActive: {
    borderColor: '#EF4444',
  },
  recInnerShape: {
    backgroundColor: '#EF4444',
  },
  recCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
  },
  stopSquare: {
    width: 26,
    height: 26,
    borderRadius: 5,
  },
  rightActions: {
    flex: 1,
    alignItems: 'flex-end',
  },
  closeRoomBtn: {
    backgroundColor: '#262C36',
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 8,
  },
  closeRoomText: {
    color: '#F9FAFB',
    fontSize: 12,
    fontWeight: '700',
  },
});
