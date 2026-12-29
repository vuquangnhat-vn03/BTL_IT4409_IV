import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Platform,
} from 'react-native';
import { useVideoPlayer, VideoView } from 'expo-video';
import {
  apiClient,
  ApiEnvelope,
  getErrorMessageByCode,
  getServerUrl,
  SessionData,
} from '../../api/client';
import { getSavedLocalClips, LocalClipMeta } from '../../utils/storage';

interface LibraryScreenProps {
  session: SessionData;
}

interface ServerVideoItem {
  video_id: string;
  room_id?: string;
  camera_name?: string;
  file_name: string;
  stored_name?: string;
  file_size: number;
  duration_sec?: number;
  stream_url: string;
  created_at: string;
  local_uri?: string;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function VideoPlayerModal({
  visible,
  videoUrl,
  title,
  onClose,
}: {
  visible: boolean;
  videoUrl: string;
  title: string;
  onClose: () => void;
}) {
  const player = useVideoPlayer(videoUrl, (p) => {
    p.loop = false;
    p.play();
  });

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.modalBackdrop}>
        <View style={styles.modalCard}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle} numberOfLines={1}>
              {title}
            </Text>
            <TouchableOpacity style={styles.closeModalBtn} onPress={onClose}>
              <Text style={styles.closeModalText}>Đóng ✕</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.playerBox}>
            <VideoView
              player={player}
              style={styles.videoView}
              nativeControls
              contentFit="contain"
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

export default function LibraryScreen({ session }: LibraryScreenProps) {
  const isController = session.account_role === 'controller';

  const [videos, setVideos] = useState<ServerVideoItem[]>([]);
  const [localClips, setLocalClips] = useState<LocalClipMeta[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [activeVideo, setActiveVideo] = useState<{ url: string; title: string } | null>(null);

  const loadLibrary = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const resp = await apiClient.get<ApiEnvelope<{ videos: ServerVideoItem[] }>>('/videos?page=1&limit=50');
      if (resp.data.code === '1000' && resp.data.data) {
        setVideos(resp.data.data.videos || []);
      } else if (resp.data.code === '9994') {
        setVideos([]);
      } else {
        setErrorMsg(getErrorMessageByCode(resp.data.code, resp.data.message));
      }

      if (!isController) {
        const saved = await getSavedLocalClips();
        setLocalClips(saved);
      }
    } catch {
      setErrorMsg('Không thể tải danh sách video từ Server LAN.');
    } finally {
      setLoading(false);
    }
  }, [isController]);

  useEffect(() => {
    void loadLibrary();
  }, [loadLibrary]);

  const resolveStreamUrl = (item: ServerVideoItem): string => {
    if (item.local_uri && !item.local_uri.startsWith('web://')) {
      return item.local_uri;
    }
    if (item.stream_url.startsWith('http')) return item.stream_url;
    return `${getServerUrl()}${item.stream_url}`;
  };

  // CHỈ Controller mới có chức năng tải video từ Server về máy (trang 5 & trang 22 PDF)
  const handleDownload = async (item: ServerVideoItem) => {
    if (!isController) return;
    if (downloadingId) {
      setErrorMsg(getErrorMessageByCode('4002'));
      return;
    }

    setDownloadingId(item.video_id);
    setErrorMsg('');
    try {
      const resp = await apiClient.get<ApiEnvelope<{ download_url: string; file_name: string }>>(
        `/videos/${encodeURIComponent(item.video_id)}/download`
      );

      if (resp.data.code !== '1000' || !resp.data.data) {
        setErrorMsg(getErrorMessageByCode(resp.data.code, resp.data.message));
        return;
      }

      const fullUrl = resp.data.data.download_url.startsWith('http')
        ? resp.data.data.download_url
        : `${getServerUrl()}${resp.data.data.download_url}`;

      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const a = document.createElement('a');
        a.href = fullUrl;
        a.download = item.file_name || 'video.mp4';
        a.target = '_blank';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      } else {
        await Linking.openURL(fullUrl);
      }
    } catch {
      setErrorMsg('Lỗi khi lấy đường dẫn tải video.');
    } finally {
      setDownloadingId(null);
    }
  };

  // CHỈ Controller mới có quyền xóa clip khỏi Server (API 27)
  const handleDelete = (item: ServerVideoItem) => {
    if (!isController) return;

    const confirmDelete = async () => {
      try {
        const resp = await apiClient.delete<ApiEnvelope>(
          `/videos/${encodeURIComponent(item.video_id)}`
        );
        if (resp.data.code === '1000') {
          setVideos((prev) => prev.filter((v) => v.video_id !== item.video_id));
        } else {
          setErrorMsg(getErrorMessageByCode(resp.data.code, resp.data.message));
        }
      } catch {
        setErrorMsg('Không thể xóa video trên Server.');
      }
    };

    if (Platform.OS === 'web') {
      if (window.confirm(`Xóa vĩnh viễn video "${item.file_name}" khỏi Server?`)) {
        void confirmDelete();
      }
    } else {
      Alert.alert('Xóa video', `Xóa vĩnh viễn video "${item.file_name}" khỏi Server?`, [
        { text: 'Huỷ', style: 'cancel' },
        { text: 'Xóa', style: 'destructive', onPress: confirmDelete },
      ]);
    }
  };

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <View>
          <Text style={styles.headerTag}>
            {isController ? 'SERVER VIDEO LIBRARY' : 'APP LIBRARY (CHẾ ĐỘ REMOTE)'}
          </Text>
          <Text style={styles.headerTitle}>
            {isController ? 'Video đã upload trên Server' : 'Video đã quay trên thiết bị'}
          </Text>
        </View>

        <TouchableOpacity style={styles.refreshBtn} onPress={loadLibrary}>
          <Text style={styles.refreshText}>↻ Làm mới</Text>
        </TouchableOpacity>
      </View>

      {!isController && (
        <View style={styles.noticeBar}>
          <Text style={styles.noticeText}>
            Theo quy định bảo mật dữ liệu: Máy Remote chỉ xem lại trong thư viện ứng dụng, không tải video từ Server về máy.
          </Text>
        </View>
      )}

      {errorMsg ? (
        <View style={styles.errorBar}>
          <Text style={styles.errorText}>{errorMsg}</Text>
        </View>
      ) : null}

      {loading ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color="#F97316" />
          <Text style={styles.mutedText}>Đang tải thư viện video...</Text>
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.listContent}>
          {videos.length === 0 && localClips.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyIcon}>🎬</Text>
              <Text style={styles.emptyTitle}>Chưa có video nào</Text>
              <Text style={styles.mutedText}>
                Khi dừng phiên quay đồng bộ, video .mp4 sẽ tự động upload và xuất hiện tại đây.
              </Text>
            </View>
          ) : null}

          {videos.map((item) => (
            <View key={item.video_id} style={styles.videoCard}>
              <TouchableOpacity
                style={styles.thumbBox}
                onPress={() =>
                  setActiveVideo({
                    url: resolveStreamUrl(item),
                    title: `${item.camera_name || 'Camera'} • ${item.file_name}`,
                  })
                }
              >
                <Text style={styles.playIcon}>▶</Text>
              </TouchableOpacity>

              <View style={styles.metaBox}>
                <Text style={styles.fileName} numberOfLines={1}>
                  {item.file_name}
                </Text>
                <Text style={styles.subMeta}>
                  📷 {item.camera_name || 'Remote Cam'} • {formatBytes(item.file_size)}
                </Text>
                <Text style={styles.dateMeta}>
                  {new Date(item.created_at).toLocaleString('vi-VN')}
                </Text>

                <View style={styles.actionRow}>
                  <TouchableOpacity
                    style={styles.playBtn}
                    onPress={() =>
                      setActiveVideo({
                        url: resolveStreamUrl(item),
                        title: `${item.camera_name || 'Camera'} • ${item.file_name}`,
                      })
                    }
                  >
                    <Text style={styles.playBtnText}>Xem clip</Text>
                  </TouchableOpacity>

                  {/* CHỈ hiển thị nút Tải về & Xóa cho tài khoản Controller */}
                  {isController && (
                    <>
                      <TouchableOpacity
                        style={styles.downloadBtn}
                        onPress={() => handleDownload(item)}
                        disabled={downloadingId === item.video_id}
                      >
                        <Text style={styles.downloadBtnText}>
                          {downloadingId === item.video_id ? 'Đang tải...' : '↓ Lưu về máy'}
                        </Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        style={styles.deleteBtn}
                        onPress={() => handleDelete(item)}
                      >
                        <Text style={styles.deleteBtnText}>Xoá</Text>
                      </TouchableOpacity>
                    </>
                  )}
                </View>
              </View>
            </View>
          ))}
        </ScrollView>
      )}

      {activeVideo && (
        <VideoPlayerModal
          visible={Boolean(activeVideo)}
          videoUrl={activeVideo.url}
          title={activeVideo.title}
          onClose={() => setActiveVideo(null)}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0B0D10',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#14181F',
    borderBottomWidth: 1,
    borderBottomColor: '#262C36',
  },
  headerTag: {
    color: '#F97316',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
  },
  headerTitle: {
    color: '#F9FAFB',
    fontSize: 17,
    fontWeight: '800',
    marginTop: 2,
  },
  refreshBtn: {
    backgroundColor: '#1F2937',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#374151',
  },
  refreshText: {
    color: '#F9FAFB',
    fontSize: 12,
    fontWeight: '700',
  },
  noticeBar: {
    backgroundColor: '#172554',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#1E3A8A',
  },
  noticeText: {
    color: '#BFDBFE',
    fontSize: 11,
    lineHeight: 16,
  },
  errorBar: {
    backgroundColor: '#3F1518',
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  errorText: {
    color: '#FCA5A5',
    fontSize: 12,
    fontWeight: '600',
  },
  centerBox: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  listContent: {
    padding: 14,
  },
  emptyBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 60,
    paddingHorizontal: 24,
  },
  emptyIcon: {
    fontSize: 40,
    marginBottom: 10,
  },
  emptyTitle: {
    color: '#F9FAFB',
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 6,
  },
  mutedText: {
    color: '#9CA3AF',
    fontSize: 13,
    textAlign: 'center',
    marginTop: 6,
    lineHeight: 19,
  },
  videoCard: {
    flexDirection: 'row',
    backgroundColor: '#14181F',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#262C36',
    padding: 12,
    marginBottom: 12,
  },
  thumbBox: {
    width: 84,
    height: 84,
    borderRadius: 10,
    backgroundColor: '#0B0D10',
    borderWidth: 1,
    borderColor: '#2E3644',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  playIcon: {
    color: '#F97316',
    fontSize: 24,
  },
  metaBox: {
    flex: 1,
    justifyContent: 'space-between',
  },
  fileName: {
    color: '#F9FAFB',
    fontSize: 14,
    fontWeight: '700',
  },
  subMeta: {
    color: '#D1D5DB',
    fontSize: 12,
    marginTop: 3,
  },
  dateMeta: {
    color: '#6B7280',
    fontSize: 11,
    marginTop: 2,
  },
  actionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 8,
  },
  playBtn: {
    backgroundColor: '#F97316',
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 6,
  },
  playBtnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  downloadBtn: {
    backgroundColor: '#1F2937',
    borderWidth: 1,
    borderColor: '#374151',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
  },
  downloadBtnText: {
    color: '#F9FAFB',
    fontSize: 12,
    fontWeight: '600',
  },
  deleteBtn: {
    backgroundColor: '#3F1518',
    borderWidth: 1,
    borderColor: '#EF4444',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
  },
  deleteBtnText: {
    color: '#FCA5A5',
    fontSize: 12,
    fontWeight: '700',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.86)',
    justifyContent: 'center',
    padding: 16,
  },
  modalCard: {
    backgroundColor: '#14181F',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#2E3644',
    overflow: 'hidden',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#262C36',
  },
  modalTitle: {
    color: '#F9FAFB',
    fontSize: 14,
    fontWeight: '700',
    flex: 1,
    marginRight: 10,
  },
  closeModalBtn: {
    backgroundColor: '#262C36',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
  },
  closeModalText: {
    color: '#F9FAFB',
    fontSize: 12,
    fontWeight: '700',
  },
  playerBox: {
    width: '100%',
    height: 300,
    backgroundColor: '#000000',
  },
  videoView: {
    width: '100%',
    height: '100%',
  },
});
