import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  Alert,
  Platform,
} from 'react-native';
import { CameraView, useCameraPermissions, useMicrophonePermissions } from 'expo-camera';
import { apiClient, ApiEnvelope, getErrorMessageByCode, SessionData } from '../../api/client';
import { getItem, getOrCreateDeviceId, KEYS, setItem } from '../../utils/storage';
import { RoomSyncData, startRemoteRoomPolling } from '../../services/syncService';
import { autoUploadRecordedVideo, UploadProgressState } from '../../services/uploadService';

interface RemoteRoomScreenProps {
  session: SessionData;
}

function formatClock(sec: number): string {
  const m = Math.floor(sec / 60)
    .toString()
    .padStart(2, '0');
  const s = (sec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

export default function RemoteRoomScreen({ session }: RemoteRoomScreenProps) {
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const [micPermission, requestMicPermission] = useMicrophonePermissions();

  const cameraRef = useRef<CameraView | null>(null);
  const cameraReadyRef = useRef<boolean>(false);
  const isRecordingRef = useRef<boolean>(false);
  const recordStartMsRef = useRef<number>(0);

  const [deviceId, setDeviceId] = useState<string>('');
  const [cameraName, setCameraName] = useState<string>(
    session.device?.camera_name || `Cam ${session.user?.first_name || 'Remote'}`
  );
  const [inviteCode, setInviteCode] = useState<string>('');
  const [grantControl, setGrantControl] = useState<boolean>(true);
  const [joining, setJoining] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');

  // Room & Camera state
  const [joinedRoom, setJoinedRoom] = useState<RoomSyncData | null>(null);
  const [memberId, setMemberId] = useState<string>('');
  const [facing, setFacing] = useState<'back' | 'front'>('back');
  const [batteryPercent, setBatteryPercent] = useState<number>(100);
  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [recordSec, setRecordSec] = useState<number>(0);
  const [uploadState, setUploadState] = useState<UploadProgressState | null>(null);

  useEffect(() => {
    (async () => {
      const id = await getOrCreateDeviceId();
      setDeviceId(id);
      const savedCamName = await getItem(KEYS.CAMERA_NAME);
      if (savedCamName) setCameraName(savedCamName);
    })();
  }, []);

  // Đồng hồ đếm giây khi đang quay video
  useEffect(() => {
    if (!isRecording) {
      setRecordSec(0);
      return;
    }
    const timer = setInterval(() => {
      setRecordSec(Math.max(0, Math.floor((Date.now() - recordStartMsRef.current) / 1000)));
    }, 500);
    return () => clearInterval(timer);
  }, [isRecording]);

  const notifyUser = (title: string, msg: string) => {
    if (Platform.OS === 'web') {
      window.alert(`${title}: ${msg}`);
    } else {
      Alert.alert(title, msg);
    }
  };

  // Xử lý BẮT ĐẦU quay video .mp4 khi nhận lệnh từ Controller (hoặc bấm test cục bộ)
  const triggerStartRecording = async (roomSnapshot: RoomSyncData) => {
    if (isRecordingRef.current) return;

    isRecordingRef.current = true;
    recordStartMsRef.current = Date.now();
    setIsRecording(true);

    // Chế độ mô phỏng file .mp4 trên trình duyệt Web để dễ test khi không cắm điện thoại
    if (Platform.OS === 'web') {
      return;
    }

    try {
      // Đợi tối đa 1s nếu CameraView vừa mount chưa kịp onCameraReady
      for (let wait = 0; wait < 10 && !cameraReadyRef.current; wait++) {
        await new Promise((r) => setTimeout(r, 100));
      }

      if (!cameraRef.current) {
        throw new Error('Camera chưa sẵn sàng.');
      }

      const result = await cameraRef.current.recordAsync({
        maxDuration: 600,
      });

      const durationSec = Math.max(1, Math.round((Date.now() - recordStartMsRef.current) / 1000));
      isRecordingRef.current = false;
      setIsRecording(false);

      if (result && result.uri) {
        // Tự động đẩy video theo chunk 5MB + SHA-256 ngay khi dừng quay (không cần bấm gửi)
        await autoUploadRecordedVideo({
          videoUri: result.uri,
          roomId: roomSnapshot.room_id,
          deviceId,
          cameraName,
          durationSec,
          onProgress: (st) => setUploadState(st),
        });
      }
    } catch (recErr: any) {
      isRecordingRef.current = false;
      setIsRecording(false);
      setErrorMsg(`Lỗi quay camera: ${recErr?.message || 'Không xác định'}`);
    }
  };

  // Xử lý DỪNG quay video khi nhận lệnh Stop từ Controller
  const triggerStopRecording = async (roomSnapshot: RoomSyncData | null) => {
    if (!isRecordingRef.current) return;

    if (Platform.OS === 'web') {
      const durationSec = Math.max(1, Math.round((Date.now() - recordStartMsRef.current) / 1000));
      isRecordingRef.current = false;
      setIsRecording(false);

      if (roomSnapshot) {
        // Sinh file MP4 mẫu hợp lệ trên Web để test luồng Auto-Upload Chunk 5MB + SHA-256
        const fakeMp4Header = new Uint8Array([
          0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32,
          0x00, 0x00, 0x00, 0x00, 0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d,
        ]);
        await autoUploadRecordedVideo({
          videoUri: 'web://simulated.mp4',
          roomId: roomSnapshot.room_id,
          deviceId,
          cameraName,
          durationSec,
          fallbackBytes: fakeMp4Header,
          onProgress: (st) => setUploadState(st),
        });
      }
      return;
    }

    try {
      cameraRef.current?.stopRecording();
    } catch {
      isRecordingRef.current = false;
      setIsRecording(false);
    }
  };

  // Kích hoạt vòng lặp HTTP Polling 1.5s ngay khi đã vào phòng
  useEffect(() => {
    if (!joinedRoom?.room_id || !deviceId) return;

    const currentRoomSnapshot = joinedRoom;
    const stopPolling = startRemoteRoomPolling({
      roomId: joinedRoom.room_id,
      deviceId,
      getCameraName: () => cameraName,
      getCameraFacing: () => facing,
      intervalMs: 1500,
      onRoomUpdated: (updatedRoom, bat) => {
        setJoinedRoom(updatedRoom);
        setBatteryPercent(bat);
      },
      onStartRecordingCommand: () => {
        void triggerStartRecording(currentRoomSnapshot);
      },
      onStopRecordingCommand: () => {
        void triggerStopRecording(currentRoomSnapshot);
      },
      onKickedFromRoom: () => {
        setJoinedRoom(null);
        setMemberId('');
        notifyUser('Đã rời phòng', 'Máy của bạn đã bị Controller loại khỏi phòng quay.');
      },
      onRoomClosed: () => {
        setJoinedRoom(null);
        setMemberId('');
        notifyUser('Phòng đã đóng', 'Controller đã đóng phòng hoặc đăng xuất.');
      },
    });

    return () => {
      stopPolling();
    };
  }, [joinedRoom?.room_id, deviceId]);

  const handleJoinRoom = async () => {
    setErrorMsg('');
    const cleanCode = inviteCode.trim().toUpperCase();
    if (cleanCode.length !== 6) {
      setErrorMsg('Vui lòng nhập đủ mã phòng gồm 6 ký tự từ máy Controller.');
      return;
    }
    if (!grantControl) {
      setErrorMsg('Bạn bắt buộc phải tích đồng ý cấp quyền điều khiển quay từ xa.');
      return;
    }

    // Xin quyền Camera & Micro trước khi vào phòng trên điện thoại thật
    if (Platform.OS !== 'web') {
      if (!cameraPermission?.granted) {
        const camRes = await requestCameraPermission();
        if (!camRes.granted) {
          setErrorMsg('Ứng dụng cần quyền Camera để tham gia phòng quay.');
          return;
        }
      }
      if (!micPermission?.granted) {
        const micRes = await requestMicPermission();
        if (!micRes.granted) {
          setErrorMsg('Ứng dụng cần quyền Microphone để thu âm video .mp4.');
          return;
        }
      }
    }

    setJoining(true);
    try {
      await setItem(KEYS.CAMERA_NAME, cameraName.trim() || 'Cam Remote');
      const resp = await apiClient.post<ApiEnvelope<any>>('/rooms/join', {
        invite_code: cleanCode,
        device_id: deviceId,
        camera_name: cameraName.trim() || 'Cam Remote',
        grant_control: true,
      });

      // Mã 2003: Thiết bị đang kẹt ở phòng cũ -> hỏi rời phòng cũ và vào phòng mới (trang 24 PDF)
      if (resp.data.code === '2003') {
        const prevRoomId = resp.data.data?.previous_room_id;
        if (prevRoomId) {
          await apiClient.post(`/rooms/${encodeURIComponent(prevRoomId)}/leave`, {
            device_id: deviceId,
          });
          const retry = await apiClient.post<ApiEnvelope<any>>('/rooms/join', {
            invite_code: cleanCode,
            device_id: deviceId,
            camera_name: cameraName.trim() || 'Cam Remote',
            grant_control: true,
          });
          if (retry.data.code === '1000' && retry.data.data) {
            const d = retry.data.data;
            setMemberId(d.member_id);
            setJoinedRoom({
              room_id: d.room_id,
              room_name: d.room_name,
              invite_code: cleanCode,
              status: d.status || 'idle',
              is_recording: Boolean(d.is_recording),
              session_id: null,
              recording_started_at: null,
              members: d.members || [],
            });
            return;
          }
        }
      }

      if (resp.data.code !== '1000' || !resp.data.data) {
        setErrorMsg(getErrorMessageByCode(resp.data.code, resp.data.message));
        if (resp.data.code === '2001') setInviteCode('');
        return;
      }

      const d = resp.data.data;
      setMemberId(d.member_id);
      setJoinedRoom({
        room_id: d.room_id,
        room_name: d.room_name || 'Phòng quay',
        invite_code: cleanCode,
        status: d.status || 'idle',
        is_recording: Boolean(d.is_recording),
        session_id: null,
        recording_started_at: null,
        members: d.members || [],
      });
    } catch {
      setErrorMsg('Không thể kết nối tới Server để tham gia phòng.');
    } finally {
      setJoining(false);
    }
  };

  const handleLeaveRoom = async () => {
    if (!joinedRoom) return;
    if (isRecordingRef.current) {
      await triggerStopRecording(joinedRoom);
    }
    try {
      await apiClient.post(`/rooms/${encodeURIComponent(joinedRoom.room_id)}/leave`, {
        device_id: deviceId,
        member_id: memberId,
      });
    } catch {
      // ignore
    }
    setJoinedRoom(null);
    setMemberId('');
  };

  // ==================== MÀN 1: NHẬP MÃ MỜI 6 KÝ TỰ (CHƯA VÀO PHÒNG) ====================
  if (!joinedRoom) {
    return (
      <ScrollView style={styles.root} contentContainerStyle={styles.joinScroll}>
        <View style={styles.joinCard}>
          <Text style={styles.roleTag}>REMOTE CAMERA NODE</Text>
          <Text style={styles.joinTitle}>Ghép nối vào Phòng quay</Text>
          <Text style={styles.joinDesc}>
            Nhập mã phòng gồm 6 ký tự hiển thị trên màn hình máy Controller để đồng bộ quay video .mp4.
          </Text>

          {errorMsg ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{errorMsg}</Text>
            </View>
          ) : null}

          <Text style={styles.fieldLabel}>TÊN HIỂN THỊ TRÊN MÁY CONTROLLER</Text>
          <TextInput
            style={styles.input}
            value={cameraName}
            onChangeText={setCameraName}
            placeholder="VD: Cam 01 - Điện thoại Giáp"
            placeholderTextColor="#6B7280"
          />

          <Text style={styles.fieldLabel}>MÃ PHÒNG (6 KÝ TỰ)</Text>
          <TextInput
            style={styles.codeInput}
            value={inviteCode}
            onChangeText={(t) => setInviteCode(t.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 6))}
            placeholder="A7X3K9"
            placeholderTextColor="#374151"
            autoCapitalize="characters"
            maxLength={6}
          />

          {/* Bước xác nhận grant_control bắt buộc theo trang 34 PDF */}
          <TouchableOpacity
            style={styles.consentRow}
            onPress={() => setGrantControl((v) => !v)}
            activeOpacity={0.8}
          >
            <View style={[styles.checkbox, grantControl && styles.checkboxChecked]}>
              {grantControl && <Text style={styles.checkmark}>✓</Text>}
            </View>
            <Text style={styles.consentText}>
              Tôi đồng ý cấp quyền cho máy Controller điều khiển bắt đầu và dừng quay video từ xa.
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.joinBtn, joining && { opacity: 0.6 }]}
            onPress={handleJoinRoom}
            disabled={joining}
          >
            {joining ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              <Text style={styles.joinBtnText}>Tham gia phòng</Text>
            )}
          </TouchableOpacity>
        </View>

        {uploadState && (
          <View style={styles.uploadCard}>
            <Text style={styles.uploadTitle}>Tiến trình Auto-Upload gần nhất</Text>
            <Text style={styles.uploadFile}>{uploadState.fileName}</Text>
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${uploadState.percent}%` }]} />
            </View>
            <Text style={styles.uploadMsg}>{uploadState.message}</Text>
          </View>
        )}
      </ScrollView>
    );
  }

  // ==================== MÀN 2: CAMERA ĐANG ĐƯỢC ĐIỀU KHIỂN TỪ XA ====================
  return (
    <View style={styles.cameraScreen}>
      {/* Banner đỏ bắt buộc theo trang 34 PDF */}
      <View style={styles.remoteBanner}>
        <Text style={styles.remoteBannerText}>
          ● ĐANG ĐƯỢC ĐIỀU KHIỂN TỪ XA • MÃ PHÒNG: {joinedRoom.invite_code}
        </Text>
      </View>

      {/* Khung Camera thật trên điện thoại (hoặc khung mô phỏng trên Web) */}
      <View style={styles.viewfinderWrap}>
        {Platform.OS !== 'web' && cameraPermission?.granted ? (
          <CameraView
            ref={cameraRef}
            style={styles.cameraView}
            mode="video"
            facing={facing}
            videoQuality="720p"
            onCameraReady={() => {
              cameraReadyRef.current = true;
            }}
          />
        ) : (
          <View style={styles.webCameraFallback}>
            <Text style={styles.webCamIcon}>🎥</Text>
            <Text style={styles.webCamTitle}>
              {Platform.OS === 'web'
                ? 'Chế độ mô phỏng Camera trên trình duyệt Web'
                : 'Chưa cấp quyền Camera / Microphone'}
            </Text>
            <Text style={styles.webCamDesc}>
              {Platform.OS === 'web'
                ? 'Khi Controller bấm REC / STOP, máy vẫn tự động sinh clip .mp4 và cắt chunk upload thật lên Server.'
                : 'Vui lòng cấp quyền Camera & Micro để quay video .mp4 trên điện thoại thật.'}
            </Text>
            {Platform.OS !== 'web' && (
              <TouchableOpacity
                style={styles.permBtn}
                onPress={async () => {
                  await requestCameraPermission();
                  await requestMicPermission();
                }}
              >
                <Text style={styles.permBtnText}>Cấp quyền Camera & Micro</Text>
              </TouchableOpacity>
            )}
          </View>
        )}

        {/* Overlay thông số góc trên */}
        <View style={styles.overlayTop}>
          <View style={styles.overlayChip}>
            <Text style={styles.overlayChipText}>
              📷 {cameraName} • 🔋 {batteryPercent}%
            </Text>
          </View>

          {isRecording ? (
            <View style={styles.recLiveChip}>
              <Text style={styles.recLiveText}>● REC {formatClock(recordSec)}</Text>
            </View>
          ) : (
            <View style={styles.standbyChip}>
              <Text style={styles.standbyText}>CHỜ LỆNH CONTROLLER</Text>
            </View>
          )}
        </View>
      </View>

      {/* Thanh tiến trình Auto-Upload Chunk 5MB + SHA-256 */}
      {uploadState && (
        <View style={styles.uploadBanner}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}>
            <Text style={styles.uploadBannerTitle}>AUTO-UPLOAD SERVER ({uploadState.percent}%)</Text>
            <Text style={styles.uploadBannerChunk}>
              {uploadState.uploadedChunks}/{uploadState.totalChunks} mảnh
            </Text>
          </View>
          <View style={styles.progressTrack}>
            <View
              style={[
                styles.progressFill,
                {
                  width: `${uploadState.percent}%`,
                  backgroundColor: uploadState.status === 'error' ? '#EF4444' : '#22C55E',
                },
              ]}
            />
          </View>
          <Text style={styles.uploadBannerMsg}>{uploadState.message}</Text>
        </View>
      )}

      {/* Cụm điều khiển cục bộ phía dưới */}
      <View style={styles.bottomControls}>
        <TouchableOpacity
          style={[styles.secondaryBtn, isRecording && { opacity: 0.4 }]}
          disabled={isRecording}
          onPress={() => setFacing((f) => (f === 'back' ? 'front' : 'back'))}
        >
          <Text style={styles.secondaryBtnText}>🔄 Lật Cam ({facing === 'back' ? 'Sau' : 'Trước'})</Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.leaveBtn} onPress={handleLeaveRoom}>
          <Text style={styles.leaveBtnText}>Rời phòng</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#0B0D10',
  },
  joinScroll: {
    flexGrow: 1,
    justifyContent: 'center',
    padding: 18,
    maxWidth: 480,
    width: '100%',
    alignSelf: 'center',
  },
  joinCard: {
    backgroundColor: '#14181F',
    borderRadius: 16,
    padding: 20,
    borderWidth: 1,
    borderColor: '#262C36',
  },
  roleTag: {
    color: '#F97316',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1,
    marginBottom: 4,
  },
  joinTitle: {
    color: '#F9FAFB',
    fontSize: 20,
    fontWeight: '800',
    marginBottom: 6,
  },
  joinDesc: {
    color: '#9CA3AF',
    fontSize: 13,
    lineHeight: 19,
    marginBottom: 14,
  },
  errorBox: {
    backgroundColor: '#3F1518',
    borderColor: '#EF4444',
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    marginBottom: 12,
  },
  errorText: {
    color: '#FCA5A5',
    fontSize: 12,
    fontWeight: '600',
  },
  fieldLabel: {
    color: '#9CA3AF',
    fontSize: 11,
    fontWeight: '700',
    marginTop: 8,
    marginBottom: 6,
    letterSpacing: 0.6,
  },
  input: {
    backgroundColor: '#0B0D10',
    borderWidth: 1,
    borderColor: '#2E3644',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
    color: '#F9FAFB',
    fontSize: 14,
    marginBottom: 8,
  },
  codeInput: {
    backgroundColor: '#0B0D10',
    borderWidth: 1.5,
    borderColor: '#F97316',
    borderRadius: 12,
    paddingVertical: 14,
    color: '#F9FAFB',
    fontSize: 26,
    fontWeight: '900',
    textAlign: 'center',
    letterSpacing: 8,
    marginBottom: 14,
  },
  consentRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: '#111827',
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#1F2937',
    marginBottom: 16,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: '#6B7280',
    marginRight: 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  checkboxChecked: {
    backgroundColor: '#F97316',
    borderColor: '#F97316',
  },
  checkmark: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '900',
  },
  consentText: {
    color: '#D1D5DB',
    fontSize: 12,
    flex: 1,
    lineHeight: 18,
  },
  joinBtn: {
    backgroundColor: '#F97316',
    paddingVertical: 14,
    borderRadius: 10,
    alignItems: 'center',
  },
  joinBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
  uploadCard: {
    marginTop: 16,
    backgroundColor: '#14181F',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#262C36',
  },
  uploadTitle: {
    color: '#F9FAFB',
    fontSize: 13,
    fontWeight: '700',
  },
  uploadFile: {
    color: '#9CA3AF',
    fontSize: 12,
    marginVertical: 4,
  },
  uploadMsg: {
    color: '#22C55E',
    fontSize: 12,
    marginTop: 6,
    fontWeight: '600',
  },
  cameraScreen: {
    flex: 1,
    backgroundColor: '#000000',
  },
  remoteBanner: {
    backgroundColor: '#DC2626',
    paddingVertical: 8,
    paddingHorizontal: 12,
    alignItems: 'center',
  },
  remoteBannerText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  viewfinderWrap: {
    flex: 1,
    position: 'relative',
    backgroundColor: '#090B0E',
  },
  cameraView: {
    flex: 1,
  },
  webCameraFallback: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  webCamIcon: {
    fontSize: 42,
    marginBottom: 12,
  },
  webCamTitle: {
    color: '#F9FAFB',
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center',
    marginBottom: 8,
  },
  webCamDesc: {
    color: '#9CA3AF',
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
    maxWidth: 360,
  },
  permBtn: {
    marginTop: 16,
    backgroundColor: '#F97316',
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 8,
  },
  permBtnText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 13,
  },
  overlayTop: {
    position: 'absolute',
    top: 12,
    left: 12,
    right: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  overlayChip: {
    backgroundColor: 'rgba(17, 24, 39, 0.82)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  overlayChipText: {
    color: '#F9FAFB',
    fontSize: 12,
    fontWeight: '700',
  },
  recLiveChip: {
    backgroundColor: '#DC2626',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
  },
  recLiveText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '900',
    fontVariant: ['tabular-nums'],
  },
  standbyChip: {
    backgroundColor: 'rgba(31, 41, 55, 0.85)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  standbyText: {
    color: '#D1D5DB',
    fontSize: 11,
    fontWeight: '700',
  },
  uploadBanner: {
    backgroundColor: '#14181F',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: '#262C36',
  },
  uploadBannerTitle: {
    color: '#F9FAFB',
    fontSize: 11,
    fontWeight: '800',
  },
  uploadBannerChunk: {
    color: '#9CA3AF',
    fontSize: 11,
    fontWeight: '600',
  },
  progressTrack: {
    height: 6,
    backgroundColor: '#262C36',
    borderRadius: 3,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: '#22C55E',
  },
  uploadBannerMsg: {
    color: '#D1D5DB',
    fontSize: 11,
    marginTop: 4,
  },
  bottomControls: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#14181F',
    borderTopWidth: 1,
    borderTopColor: '#262C36',
  },
  secondaryBtn: {
    backgroundColor: '#1F2937',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#374151',
  },
  secondaryBtnText: {
    color: '#F9FAFB',
    fontSize: 13,
    fontWeight: '700',
  },
  leaveBtn: {
    backgroundColor: '#3F1518',
    borderWidth: 1,
    borderColor: '#EF4444',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
  },
  leaveBtnText: {
    color: '#FCA5A5',
    fontSize: 13,
    fontWeight: '700',
  },
});
