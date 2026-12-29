import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Platform,
} from 'react-native';
import * as Battery from 'expo-battery';
import {
  apiClient,
  checkServerHealth,
  clearSession,
  getServerUrl,
  SessionData,
  setServerUrl,
} from '../../api/client';
import { getItem, getOrCreateDeviceId, KEYS } from '../../utils/storage';

async function readDeviceBatteryPercent(): Promise<number> {
  try {
    if (Platform.OS === 'web') return 100;
    const lv = await Battery.getBatteryLevelAsync();
    return lv >= 0 && lv <= 1 ? Math.round(lv * 100) : 100;
  } catch {
    return 100;
  }
}

interface SettingsScreenProps {
  session: SessionData;
  onLoggedOut: () => void;
}

export default function SettingsScreen({ session, onLoggedOut }: SettingsScreenProps) {
  const [serverInput, setServerInput] = useState(getServerUrl());
  const [pingResult, setPingResult] = useState<string>('');
  const [pingOk, setPingOk] = useState<boolean | null>(null);
  const [deviceId, setDeviceId] = useState<string>('');
  const [battery, setBattery] = useState<number>(100);
  const [loggingOut, setLoggingOut] = useState<boolean>(false);

  useEffect(() => {
    (async () => {
      const id = await getOrCreateDeviceId();
      setDeviceId(id);
      const bat = await readDeviceBatteryPercent();
      setBattery(bat);
    })();
  }, []);

  const handleSaveAndPing = async () => {
    const normalized = await setServerUrl(serverInput);
    setServerInput(normalized);
    const res = await checkServerHealth(normalized);
    setPingOk(res.ok);
    setPingResult(res.message);
  };

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      const refreshToken = await getItem(KEYS.REFRESH_TOKEN);
      await apiClient.post('/auth/logout', { refresh_token: refreshToken });
    } catch {
      // Vẫn cho phép xóa phiên cục bộ nếu mất mạng
    } finally {
      await clearSession();
      setLoggingOut(false);
      onLoggedOut();
    }
  };

  const isController = session.account_role === 'controller';

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      {/* Hồ sơ tài khoản giống mockup trang 42 */}
      <View style={styles.profileCard}>
        <View style={styles.avatarCircle}>
          <Text style={styles.avatarText}>
            {(session.user?.first_name || 'U').charAt(0).toUpperCase()}
          </Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.userName}>
            {session.user?.first_name} {session.user?.last_name}
          </Text>
          <View
            style={[
              styles.roleBadge,
              { backgroundColor: isController ? '#7C2D12' : '#1E3A8A' },
            ]}
          >
            <Text style={styles.roleBadgeText}>
              {isController ? 'CONTROLLER SERVER' : 'REMOTE CAMERA'}
            </Text>
          </View>
        </View>
      </View>

      <Text style={styles.sectionTitle}>KẾT NỐI MÁY CHỦ LAN</Text>
      <View style={styles.card}>
        <Text style={styles.label}>Địa chỉ IP LAN Backend (Cổng 3000)</Text>
        <TextInput
          style={styles.input}
          value={serverInput}
          onChangeText={setServerInput}
          placeholder="http://192.168.1.15:3000"
          placeholderTextColor="#6B7280"
          autoCapitalize="none"
        />
        <TouchableOpacity style={styles.saveBtn} onPress={handleSaveAndPing}>
          <Text style={styles.saveBtnText}>Lưu địa chỉ & Kiểm tra Ping</Text>
        </TouchableOpacity>
        {pingResult ? (
          <Text style={[styles.pingText, { color: pingOk ? '#22C55E' : '#EF4444' }]}>
            {pingResult}
          </Text>
        ) : null}
      </View>

      <Text style={styles.sectionTitle}>THÔNG TIN THIẾT BỊ & TÀI KHOẢN</Text>
      <View style={styles.card}>
        <View style={styles.infoRow}>
          <Text style={styles.infoKey}>Email</Text>
          <Text style={styles.infoVal}>{session.user?.email}</Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.infoRow}>
          <Text style={styles.infoKey}>Số điện thoại</Text>
          <Text style={styles.infoVal}>{session.user?.phone || '0900000000'}</Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.infoRow}>
          <Text style={styles.infoKey}>Mã thiết bị (UUID)</Text>
          <Text style={styles.infoVal}>{deviceId}</Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.infoRow}>
          <Text style={styles.infoKey}>Mức pin hiện tại</Text>
          <Text style={styles.infoVal}>🔋 {battery}%</Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.infoRow}>
          <Text style={styles.infoKey}>Chuẩn quay & Upload</Text>
          <Text style={styles.infoVal}>720p MP4 • Chunk 5MB (SHA-256)</Text>
        </View>
      </View>

      <TouchableOpacity
        style={styles.logoutBtn}
        onPress={handleLogout}
        disabled={loggingOut}
      >
        <Text style={styles.logoutText}>
          {loggingOut ? 'Đang đăng xuất...' : 'Đăng xuất khỏi tài khoản'}
        </Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#0B0D10',
  },
  content: {
    padding: 16,
    maxWidth: 540,
    width: '100%',
    alignSelf: 'center',
  },
  profileCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#14181F',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#262C36',
    marginBottom: 18,
  },
  avatarCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: '#F97316',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 14,
  },
  avatarText: {
    color: '#FFFFFF',
    fontSize: 22,
    fontWeight: '900',
  },
  userName: {
    color: '#F9FAFB',
    fontSize: 18,
    fontWeight: '800',
  },
  roleBadge: {
    alignSelf: 'flex-start',
    marginTop: 5,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 6,
  },
  roleBadgeText: {
    color: '#F9FAFB',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  sectionTitle: {
    color: '#9CA3AF',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.8,
    marginBottom: 8,
    marginLeft: 2,
  },
  card: {
    backgroundColor: '#14181F',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#262C36',
    marginBottom: 18,
  },
  label: {
    color: '#D1D5DB',
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 8,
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
  },
  saveBtn: {
    marginTop: 10,
    backgroundColor: '#F97316',
    paddingVertical: 11,
    borderRadius: 8,
    alignItems: 'center',
  },
  saveBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
  pingText: {
    marginTop: 8,
    fontSize: 12,
    fontWeight: '600',
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
  },
  infoKey: {
    color: '#9CA3AF',
    fontSize: 13,
  },
  infoVal: {
    color: '#F9FAFB',
    fontSize: 13,
    fontWeight: '600',
  },
  divider: {
    height: 1,
    backgroundColor: '#262C36',
  },
  logoutBtn: {
    backgroundColor: '#3F1518',
    borderWidth: 1,
    borderColor: '#EF4444',
    paddingVertical: 14,
    borderRadius: 10,
    alignItems: 'center',
    marginBottom: 24,
  },
  logoutText: {
    color: '#FCA5A5',
    fontSize: 14,
    fontWeight: '800',
  },
});
