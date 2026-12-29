import { Platform } from 'react-native';
import { File, FileMode } from 'expo-file-system';
import * as Crypto from 'expo-crypto';
import { apiClient, ApiEnvelope } from '../api/client';
import { saveLocalClipMeta } from '../utils/storage';

export const CHUNK_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB / chunk theo kế hoạch tối ưu
const MAX_CHUNK_RETRIES = 3; // Retry tối đa 3 lần khi gặp lỗi 1007 (trang 23 PDF)

export interface UploadProgressState {
  status: 'idle' | 'hashing' | 'uploading' | 'completing' | 'done' | 'error';
  fileName: string;
  percent: number;
  uploadedChunks: number;
  totalChunks: number;
  message: string;
  videoId?: string;
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let result = '';
  const len = bytes.length;
  let i = 0;

  while (i < len) {
    const a = bytes[i++];
    const hasB = i < len;
    const b = hasB ? bytes[i++] : 0;
    const hasC = i < len;
    const c = hasC ? bytes[i++] : 0;

    const triple = (a << 16) | (b << 8) | c;
    result += chars[(triple >> 18) & 0x3f];
    result += chars[(triple >> 12) & 0x3f];
    result += hasB ? chars[(triple >> 6) & 0x3f] : '=';
    result += hasC ? chars[triple & 0x3f] : '=';
  }

  return result;
}

function bufferToHex(buf: ArrayBuffer): string {
  const arr = new Uint8Array(buf);
  let hex = '';
  for (let i = 0; i < arr.length; i++) {
    hex += arr[i].toString(16).padStart(2, '0');
  }
  return hex;
}

async function computeSha256Bytes(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digestBuffer = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, copy);
  return bufferToHex(digestBuffer);
}

interface PreparedClipSource {
  fileSize: number;
  fullSha256: string;
  readChunkBase64: (chunkIndex: number, chunkSize: number) => Promise<{ base64: string; chunkSha256: string }>;
  close: () => void;
}

async function prepareClipSource(videoUri: string, fallbackBytes?: Uint8Array): Promise<PreparedClipSource> {
  if (fallbackBytes) {
    const fullSha256 = await computeSha256Bytes(fallbackBytes);
    return {
      fileSize: fallbackBytes.byteLength,
      fullSha256,
      readChunkBase64: async (chunkIndex: number, chunkSize: number) => {
        const start = chunkIndex * chunkSize;
        const end = Math.min(fallbackBytes.byteLength, start + chunkSize);
        const slice = fallbackBytes.subarray(start, end);
        const chunkSha256 = await computeSha256Bytes(slice);
        return { base64: uint8ToBase64(slice), chunkSha256 };
      },
      close: () => {},
    };
  }

  if (Platform.OS === 'web') {
    const response = await fetch(videoUri);
    const arrayBuf = await response.arrayBuffer();
    const allBytes = new Uint8Array(arrayBuf);
    return prepareClipSource(videoUri, allBytes);
  }

  // Trên Android / iOS: dùng Expo SDK 58 File + FileHandle đọc từng mảnh 5MB trực tiếp từ đĩa (không tràn RAM)
  const file = new File(videoUri);
  const fileSize = file.size;
  if (!fileSize || fileSize <= 0) {
    throw new Error('Không đọc được dung lượng file video vừa quay.');
  }

  const fullSha256 = await file.digest('SHA-256');
  const handle = file.open(FileMode.ReadOnly);

  return {
    fileSize,
    fullSha256,
    readChunkBase64: async (chunkIndex: number, chunkSize: number) => {
      const start = chunkIndex * chunkSize;
      const length = Math.min(chunkSize, fileSize - start);
      handle.offset = start;
      const chunkBytes = await handle.readBytes(length);
      const chunkSha256 = await computeSha256Bytes(chunkBytes);
      return { base64: uint8ToBase64(chunkBytes), chunkSha256 };
    },
    close: () => {
      try {
        handle.close();
      } catch {
        // ignore
      }
    },
  };
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Auto-Upload Engine (TV4 - Giáp): init_upload -> upload_chunk (retry x3) -> check missing -> complete_upload
export async function autoUploadRecordedVideo(params: {
  videoUri: string;
  roomId: string;
  deviceId: string;
  cameraName: string;
  durationSec: number;
  fallbackBytes?: Uint8Array;
  onProgress?: (state: UploadProgressState) => void;
}): Promise<{ ok: boolean; videoId?: string; error?: string }> {
  const timestamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  const fileName = `VID_${timestamp}.mp4`;
  const localUid = `loc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const emit = (patch: Partial<UploadProgressState>) => {
    if (params.onProgress) {
      params.onProgress({
        status: 'uploading',
        fileName,
        percent: 0,
        uploadedChunks: 0,
        totalChunks: 1,
        message: '',
        ...patch,
      });
    }
  };

  let source: PreparedClipSource | null = null;

  try {
    emit({ status: 'hashing', percent: 5, message: 'Đang kiểm tra dung lượng & tính SHA-256...' });
    source = await prepareClipSource(params.videoUri, params.fallbackBytes);

    await saveLocalClipMeta({
      local_uid: localUid,
      file_name: fileName,
      local_uri: params.videoUri,
      file_size: source.fileSize,
      duration_sec: params.durationSec,
      uploaded: false,
      created_at: new Date().toISOString(),
    });

    const totalChunks = Math.max(1, Math.ceil(source.fileSize / CHUNK_SIZE_BYTES));

    // Bước 1: POST /videos/uploads (init_upload)
    const initResp = await apiClient.post<
      ApiEnvelope<{ upload_id: string; chunk_size: number; total_chunks: number }>
    >('/videos/uploads', {
      room_id: params.roomId,
      device_id: params.deviceId,
      camera_name: params.cameraName,
      local_video_uid: localUid,
      file_name: fileName,
      file_size: source.fileSize,
      chunk_size: CHUNK_SIZE_BYTES,
      total_chunks: totalChunks,
      checksum_sha256: source.fullSha256,
      duration_sec: params.durationSec,
    });

    // Mã 3005: Video đã có sẵn trên server -> coi như hoàn tất (trang 24 PDF)
    if (initResp.data.code === '3005') {
      const existingId = (initResp.data.data as any)?.video_id;
      await saveLocalClipMeta({
        local_uid: localUid,
        video_id: existingId,
        file_name: fileName,
        local_uri: params.videoUri,
        file_size: source.fileSize,
        duration_sec: params.durationSec,
        uploaded: true,
        created_at: new Date().toISOString(),
      });
      emit({
        status: 'done',
        percent: 100,
        uploadedChunks: totalChunks,
        totalChunks,
        videoId: existingId,
        message: 'Video đã đồng bộ trên Server ✓',
      });
      return { ok: true, videoId: existingId };
    }

    if (initResp.data.code !== '1000' || !initResp.data.data?.upload_id) {
      throw new Error(initResp.data.message || `Lỗi khởi tạo phiên upload (${initResp.data.code})`);
    }

    const uploadId = initResp.data.data.upload_id;
    const serverChunkSize = initResp.data.data.chunk_size || CHUNK_SIZE_BYTES;
    const serverTotalChunks = initResp.data.data.total_chunks || totalChunks;

    const sendSingleChunk = async (chunkIndex: number) => {
      const { base64, chunkSha256 } = await source!.readChunkBase64(chunkIndex, serverChunkSize);
      let lastError = 'Lỗi tải mảnh dữ liệu';

      for (let attempt = 1; attempt <= MAX_CHUNK_RETRIES; attempt++) {
        try {
          const chunkResp = await apiClient.put<ApiEnvelope>(
            `/videos/uploads/${encodeURIComponent(uploadId)}/chunks/${chunkIndex}`,
            {
              chunk_base64: base64,
              chunk_checksum_sha256: chunkSha256,
            },
            { timeout: 30000 }
          );

          if (chunkResp.data.code === '1000') {
            return;
          }
          lastError = `${chunkResp.data.message} (${chunkResp.data.code})`;
        } catch (netErr: any) {
          lastError = netErr?.message || 'Mất kết nối mạng khi gửi chunk';
        }
        if (attempt < MAX_CHUNK_RETRIES) {
          await delay(600 * attempt);
        }
      }
      throw new Error(`Gửi mảnh ${chunkIndex + 1}/${serverTotalChunks} thất bại sau 3 lần thử: ${lastError}`);
    };

    // Bước 2: PUT /videos/uploads/:upload_id/chunks/:index
    for (let idx = 0; idx < serverTotalChunks; idx++) {
      emit({
        status: 'uploading',
        uploadedChunks: idx,
        totalChunks: serverTotalChunks,
        percent: Math.round(10 + (idx / serverTotalChunks) * 80),
        message: `Đang tự động tải mảnh ${idx + 1}/${serverTotalChunks}...`,
      });
      await sendSingleChunk(idx);
    }

    // Bước 3: POST /videos/uploads/:upload_id/complete (tự bù mảnh thiếu nếu gặp 3002)
    emit({
      status: 'completing',
      uploadedChunks: serverTotalChunks,
      totalChunks: serverTotalChunks,
      percent: 94,
      message: 'Đang ghép file .mp4 & đối chiếu SHA-256 trên Server...',
    });

    let completeResp = await apiClient.post<ApiEnvelope<{ video_id: string; stream_url: string }>>(
      `/videos/uploads/${encodeURIComponent(uploadId)}/complete`,
      { checksum_sha256: source.fullSha256 }
    );

    if (completeResp.data.code === '3002') {
      const statusResp = await apiClient.get<ApiEnvelope<{ missing_chunks: number[] }>>(
        `/videos/uploads/${encodeURIComponent(uploadId)}`
      );
      const missing = statusResp.data.data?.missing_chunks || [];
      for (const mIdx of missing) {
        await sendSingleChunk(mIdx);
      }
      completeResp = await apiClient.post<ApiEnvelope<{ video_id: string; stream_url: string }>>(
        `/videos/uploads/${encodeURIComponent(uploadId)}/complete`,
        { checksum_sha256: source.fullSha256 }
      );
    }

    if (completeResp.data.code !== '1000' || !completeResp.data.data) {
      throw new Error(completeResp.data.message || `Lỗi hoàn tất upload (${completeResp.data.code})`);
    }

    const finalVideoId = completeResp.data.data.video_id;
    await saveLocalClipMeta({
      local_uid: localUid,
      video_id: finalVideoId,
      file_name: fileName,
      local_uri: params.videoUri,
      stream_url: completeResp.data.data.stream_url,
      file_size: source.fileSize,
      duration_sec: params.durationSec,
      uploaded: true,
      created_at: new Date().toISOString(),
    });

    emit({
      status: 'done',
      percent: 100,
      uploadedChunks: serverTotalChunks,
      totalChunks: serverTotalChunks,
      videoId: finalVideoId,
      message: 'Đã tự động tải video lên Server thành công ✓',
    });

    return { ok: true, videoId: finalVideoId };
  } catch (err: any) {
    const msg = err?.message || 'Tự động tải video thất bại.';
    emit({
      status: 'error',
      percent: 0,
      message: msg,
    });
    return { ok: false, error: msg };
  } finally {
    if (source) source.close();
  }
}
