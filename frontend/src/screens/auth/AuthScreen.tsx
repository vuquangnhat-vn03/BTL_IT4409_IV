import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import {
  apiClient,
  ApiEnvelope,
  checkServerHealth,
  getErrorMessageByCode,
  getServerUrl,
  persistSession,
  SessionData,
  setServerUrl,
} from '../../api/client';
import { getDeviceTypeCode, getOrCreateDeviceId } from '../../utils/storage';

interface AuthScreenProps {
  onAuthenticated: (session: SessionData) => void;
}

type AuthMode = 'login' | 'signup' | 'otp';

export default function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<AuthMode>('login');
  const [serverInput, setServerInput] = useState(getServerUrl());
  const [serverStatus, setServerStatus] = useState<string>('');
  const [serverOk, setServerOk] = useState<boolean | null>(null);
  const [showServerConfig, setShowServerConfig] = useState(false);

  // Login fields
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');

  // Signup fields (trang 27 PDF)
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [signupPassword, setSignupPassword] = useState('');

  // OTP fields (trang 28–29 PDF)
  const [otpTarget, setOtpTarget] = useState('');
  const [maskedTarget, setMaskedTarget] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [devOtpHint, setDevOtpHint] = useState('');
  const [cooldownSec, setCooldownSec] = useState(0);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    setServerInput(getServerUrl());
  }, []);

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const t = setInterval(() => {
      setCooldownSec((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(t);
  }, [cooldownSec]);

  const handleTestServer = async () => {
    setErrorMsg('');
    const normalized = await setServerUrl(serverInput);
    setServerInput(normalized);
    const res = await checkServerHealth(normalized);
    setServerOk(res.ok);
    setServerStatus(res.message);
  };

  const handleLogin = async () => {
    setErrorMsg('');
    if (!identifier.trim() || !password) {
      setErrorMsg('Vui lòng nhập đầy đủ Email/Số điện thoại và Mật khẩu.');
      return;
    }

    setLoading(true);
    try {
      await setServerUrl(serverInput);
      const deviceId = await getOrCreateDeviceId();
      const resp = await apiClient.post<ApiEnvelope<any>>('/auth/login', {
        email: identifier.trim(),
        password,
        device_id: deviceId,
        device_type: getDeviceTypeCode(),
        device_name: Platform.OS === 'web' ? 'Web Monitor' : `Cam ${Platform.OS.toUpperCase()}`,
      });

      if (resp.data.code !== '1000' || !resp.data.data) {
        setErrorMsg(getErrorMessageByCode(resp.data.code, resp.data.message));
        return;
      }

      const d = resp.data.data;
      const session: SessionData = {
        access_token: d.access_token,
        refresh_token: d.refresh_token,
        account_role: d.account_role,
        user: d.user,
        device: d.device,
      };
      await persistSession(session);
      onAuthenticated(session);
    } catch (err: any) {
      setErrorMsg(`Không kết nối được Server (${getServerUrl()}). Hãy mở mục Cấu hình IP LAN bên trên.`);
    } finally {
      setLoading(false);
    }
  };

  const requestVerifyCode = async (targetEmail: string) => {
    const resp = await apiClient.post<
      ApiEnvelope<{ expires_in: number; masked_target: string; code_verify?: string }>
    >('/auth/verify-code', {
      email: targetEmail,
      purpose: 'signup',
    });

    if (resp.data.code !== '1000' || !resp.data.data) {
      setErrorMsg(getErrorMessageByCode(resp.data.code, resp.data.message));
      return false;
    }

    setMaskedTarget(resp.data.data.masked_target || targetEmail);
    setDevOtpHint(resp.data.data.code_verify || '');
    setCooldownSec(120); // Đếm ngược 120s theo trang 28 PDF
    return true;
  };

  const handleSignup = async () => {
    setErrorMsg('');
    const cleanPhone = phone.trim();
    const cleanEmail = email.trim().toLowerCase();

    if (!firstName.trim() || !cleanEmail || !cleanPhone || !signupPassword) {
      setErrorMsg('Vui lòng điền đủ Họ, Tên, Email, Số điện thoại và Mật khẩu.');
      return;
    }
    if (!/^0\d{9}$/.test(cleanPhone)) {
      setErrorMsg('Số điện thoại phải gồm đúng 10 chữ số và bắt đầu bằng số 0.');
      return;
    }
    if (!/^[A-Za-z0-9]{6,20}$/.test(signupPassword) || signupPassword === cleanPhone) {
      setErrorMsg('Mật khẩu cần 6–20 ký tự chữ/số, không ký tự đặc biệt và không trùng số điện thoại.');
      return;
    }

    setLoading(true);
    try {
      await setServerUrl(serverInput);
      const resp = await apiClient.post<ApiEnvelope>('/auth/signup', {
        first_name: firstName.trim(),
        last_name: lastName.trim(),
        email: cleanEmail,
        phone: cleanPhone,
        password: signupPassword,
      });

      if (resp.data.code !== '1000') {
        setErrorMsg(getErrorMessageByCode(resp.data.code, resp.data.message));
        return;
      }

      setOtpTarget(cleanEmail);
      setOtpCode('');
      await requestVerifyCode(cleanEmail);
      setMode('otp');
    } catch {
      setErrorMsg(`Không kết nối được Server (${getServerUrl()}).`);
    } finally {
      setLoading(false);
    }
  };

  const handleCheckOtp = async () => {
    setErrorMsg('');
    if (!/^\d{6}$/.test(otpCode.trim())) {
      setErrorMsg('Vui lòng nhập đủ mã xác thực gồm 6 chữ số.');
      return;
    }

    setLoading(true);
    try {
      const deviceId = await getOrCreateDeviceId();
      const resp = await apiClient.post<ApiEnvelope<any>>('/auth/verify-code/check', {
        email: otpTarget,
        code_verify: otpCode.trim(),
        device_id: deviceId,
        device_type: getDeviceTypeCode(),
        device_name: `Cam ${firstName.trim() || 'Remote'}`,
      });

      if (resp.data.code !== '1000' || !resp.data.data) {
        setErrorMsg(getErrorMessageByCode(resp.data.code, resp.data.message));
        setOtpCode('');
        return;
      }

      const d = resp.data.data;
      const session: SessionData = {
        access_token: d.access_token,
        refresh_token: d.refresh_token,
        account_role: d.account_role || 'remote',
        user: d.user || {
          id: d.user_id,
          user_id: d.user_id,
          first_name: firstName.trim(),
          last_name: lastName.trim(),
          email: otpTarget,
          phone: phone.trim(),
        },
        device: d.device,
      };
      await persistSession(session);
      onAuthenticated(session);
    } catch {
      setErrorMsg('Lỗi mạng khi xác thực mã OTP.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        {/* Header Logo giống mockup trang 36 */}
        <View style={styles.brandBox}>
          <View style={styles.cameraIconBox}>
            <Text style={styles.cameraIconText}>◉</Text>
          </View>
          <Text style={styles.title}>Multi-Cam Recorder</Text>
          <View style={styles.badge}>
            <Text style={styles.badgeText}>PRO MONITOR SYSTEM • IT4409</Text>
          </View>
        </View>

        {/* Thanh cấu hình nhanh IP LAN Server để test trên điện thoại thật */}
        <View style={styles.serverCard}>
          <TouchableOpacity
            style={styles.serverHeaderRow}
            onPress={() => setShowServerConfig((v) => !v)}
          >
            <Text style={styles.serverLabel}>Máy chủ LAN: {serverInput}</Text>
            <Text style={styles.serverToggleText}>{showServerConfig ? 'Thu gọn ▲' : 'Đổi IP ▼'}</Text>
          </TouchableOpacity>

          {showServerConfig && (
            <View style={styles.serverBody}>
              <TextInput
                style={styles.input}
                value={serverInput}
                onChangeText={setServerInput}
                placeholder="VD: http://192.168.1.15:3000"
                placeholderTextColor="#6B7280"
                autoCapitalize="none"
              />
              <TouchableOpacity style={styles.testServerBtn} onPress={handleTestServer}>
                <Text style={styles.testServerBtnText}>Lưu & Kiểm tra kết nối LAN</Text>
              </TouchableOpacity>
              {serverStatus ? (
                <Text style={[styles.serverStatusText, { color: serverOk ? '#22C55E' : '#EF4444' }]}>
                  {serverStatus}
                </Text>
              ) : null}
            </View>
          )}
        </View>

        {errorMsg ? (
          <View style={styles.errorBanner}>
            <Text style={styles.errorText}>{errorMsg}</Text>
          </View>
        ) : null}

        {mode === 'login' && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Đăng nhập hệ thống</Text>

            <Text style={styles.fieldLabel}>EMAIL HOẶC SỐ ĐIỆN THOẠI</Text>
            <TextInput
              style={styles.input}
              value={identifier}
              onChangeText={setIdentifier}
              placeholder="admin@hust.edu.vn hoặc 0912345678"
              placeholderTextColor="#6B7280"
              autoCapitalize="none"
            />

            <Text style={styles.fieldLabel}>MẬT KHẨU</Text>
            <TextInput
              style={styles.input}
              value={password}
              onChangeText={setPassword}
              placeholder="••••••••"
              placeholderTextColor="#6B7280"
              secureTextEntry
            />

            <TouchableOpacity
              style={[styles.primaryBtn, loading && styles.disabledBtn]}
              onPress={handleLogin}
              disabled={loading}
            >
              {loading ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <Text style={styles.primaryBtnText}>Đăng nhập</Text>
              )}
            </TouchableOpacity>

            <View style={styles.quickFillRow}>
              <TouchableOpacity
                style={styles.quickChip}
                onPress={() => {
                  setIdentifier('admin@hust.edu.vn');
                  setPassword('123456');
                }}
              >
                <Text style={styles.quickChipText}>Điền nhanh TK Controller mẫu</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.footerRow}>
              <Text style={styles.mutedText}>Máy quay mới chưa có tài khoản? </Text>
              <TouchableOpacity
                onPress={() => {
                  setErrorMsg('');
                  setMode('signup');
                }}
              >
                <Text style={styles.linkText}>Đăng ký Remote Camera</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}

        {mode === 'signup' && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Tạo tài khoản Remote Camera</Text>
            <Text style={styles.subNote}>
              Mọi tài khoản đăng ký mới hoạt động ở vai trò máy quay Remote Camera.
            </Text>

            <View style={styles.row2}>
              <View style={{ flex: 1 }}>
                <Text style={styles.fieldLabel}>TÊN (FIRST NAME)</Text>
                <TextInput
                  style={styles.input}
                  value={firstName}
                  onChangeText={setFirstName}
                  placeholder="Giáp"
                  placeholderTextColor="#6B7280"
                />
              </View>
              <View style={{ width: 10 }} />
              <View style={{ flex: 1 }}>
                <Text style={styles.fieldLabel}>HỌ (LAST NAME)</Text>
                <TextInput
                  style={styles.input}
                  value={lastName}
                  onChangeText={setLastName}
                  placeholder="Nguyễn"
                  placeholderTextColor="#6B7280"
                />
              </View>
            </View>

            <Text style={styles.fieldLabel}>SỐ ĐIỆN THOẠI (10 SỐ BẮT ĐẦU BẰNG 0)</Text>
            <TextInput
              style={styles.input}
              value={phone}
              onChangeText={setPhone}
              placeholder="0912345678"
              placeholderTextColor="#6B7280"
              keyboardType="phone-pad"
              maxLength={10}
            />

            <Text style={styles.fieldLabel}>EMAIL</Text>
            <TextInput
              style={styles.input}
              value={email}
              onChangeText={setEmail}
              placeholder="giap.nq@sis.hust.edu.vn"
              placeholderTextColor="#6B7280"
              autoCapitalize="none"
              keyboardType="email-address"
            />

            <Text style={styles.fieldLabel}>MẬT KHẨU (6–20 KÝ TỰ CHỮ & SỐ)</Text>
            <TextInput
              style={styles.input}
              value={signupPassword}
              onChangeText={setSignupPassword}
              placeholder="Tối thiểu 6 ký tự chữ/số"
              placeholderTextColor="#6B7280"
              secureTextEntry
            />

            <TouchableOpacity
              style={[styles.primaryBtn, loading && styles.disabledBtn]}
              onPress={handleSignup}
              disabled={loading}
            >
              {loading ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <Text style={styles.primaryBtnText}>Tạo tài khoản</Text>
              )}
            </TouchableOpacity>

            <View style={styles.footerRow}>
              <Text style={styles.mutedText}>Đã có tài khoản? </Text>
              <TouchableOpacity
                onPress={() => {
                  setErrorMsg('');
                  setMode('login');
                }}
              >
                <Text style={styles.linkText}>Quay lại Đăng nhập</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}

        {mode === 'otp' && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Nhập mã xác thực 6 số</Text>
            <Text style={styles.subNote}>
              Mã xác thực đã được cấp cho tài khoản {maskedTarget || otpTarget}.
            </Text>

            {devOtpHint ? (
              <TouchableOpacity
                style={styles.otpHintBox}
                onPress={() => setOtpCode(devOtpHint)}
              >
                <Text style={styles.otpHintText}>
                  Mã OTP từ Server (chạm để điền nhanh): <Text style={{ fontWeight: '800' }}>{devOtpHint}</Text>
                </Text>
              </TouchableOpacity>
            ) : null}

            <TextInput
              style={styles.otpInput}
              value={otpCode}
              onChangeText={(t) => setOtpCode(t.replace(/[^0-9]/g, '').slice(0, 6))}
              placeholder="000000"
              placeholderTextColor="#4B5563"
              keyboardType="number-pad"
              maxLength={6}
            />

            <TouchableOpacity
              style={[styles.primaryBtn, loading && styles.disabledBtn]}
              onPress={handleCheckOtp}
              disabled={loading}
            >
              {loading ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <Text style={styles.primaryBtnText}>Xác nhận & Vào ứng dụng</Text>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.resendBtn, cooldownSec > 0 && { opacity: 0.45 }]}
              disabled={cooldownSec > 0 || loading}
              onPress={() => requestVerifyCode(otpTarget)}
            >
              <Text style={styles.resendText}>
                {cooldownSec > 0 ? `Gửi lại mã sau ${cooldownSec}s` : 'Gửi lại mã xác thực'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={{ marginTop: 12, alignItems: 'center' }}
              onPress={() => {
                setErrorMsg('');
                setMode('login');
              }}
            >
              <Text style={styles.mutedText}>← Quay về màn Đăng nhập</Text>
            </TouchableOpacity>
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#0B0D10',
  },
  scroll: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 20,
    paddingVertical: 28,
    maxWidth: 480,
    width: '100%',
    alignSelf: 'center',
  },
  brandBox: {
    alignItems: 'center',
    marginBottom: 20,
  },
  cameraIconBox: {
    width: 56,
    height: 56,
    borderRadius: 14,
    backgroundColor: '#1C1917',
    borderWidth: 1,
    borderColor: '#F97316',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  cameraIconText: {
    color: '#F97316',
    fontSize: 26,
    fontWeight: '700',
  },
  title: {
    color: '#F9FAFB',
    fontSize: 24,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  badge: {
    marginTop: 6,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: '#1F2937',
  },
  badgeText: {
    color: '#9CA3AF',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
  },
  serverCard: {
    backgroundColor: '#14181F',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#262C36',
    padding: 12,
    marginBottom: 14,
  },
  serverHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  serverLabel: {
    color: '#D1D5DB',
    fontSize: 12,
    fontWeight: '600',
    flex: 1,
  },
  serverToggleText: {
    color: '#F97316',
    fontSize: 12,
    fontWeight: '700',
    marginLeft: 8,
  },
  serverBody: {
    marginTop: 10,
  },
  testServerBtn: {
    marginTop: 8,
    backgroundColor: '#1F2937',
    paddingVertical: 9,
    borderRadius: 8,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#374151',
  },
  testServerBtnText: {
    color: '#F9FAFB',
    fontSize: 13,
    fontWeight: '600',
  },
  serverStatusText: {
    marginTop: 6,
    fontSize: 12,
    fontWeight: '600',
  },
  errorBanner: {
    backgroundColor: '#3F1518',
    borderWidth: 1,
    borderColor: '#EF4444',
    borderRadius: 10,
    padding: 12,
    marginBottom: 14,
  },
  errorText: {
    color: '#FCA5A5',
    fontSize: 13,
    fontWeight: '600',
  },
  card: {
    backgroundColor: '#14181F',
    borderRadius: 16,
    padding: 20,
    borderWidth: 1,
    borderColor: '#262C36',
  },
  cardTitle: {
    color: '#F9FAFB',
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 6,
  },
  subNote: {
    color: '#9CA3AF',
    fontSize: 13,
    marginBottom: 12,
    lineHeight: 18,
  },
  row2: {
    flexDirection: 'row',
  },
  fieldLabel: {
    color: '#9CA3AF',
    fontSize: 11,
    fontWeight: '700',
    marginTop: 12,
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
  },
  primaryBtn: {
    marginTop: 18,
    backgroundColor: '#F97316',
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: 'center',
  },
  disabledBtn: {
    opacity: 0.6,
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
  quickFillRow: {
    marginTop: 12,
    alignItems: 'center',
  },
  quickChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: '#1F2937',
    borderWidth: 1,
    borderColor: '#374151',
  },
  quickChipText: {
    color: '#D1D5DB',
    fontSize: 12,
    fontWeight: '600',
  },
  footerRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    marginTop: 16,
  },
  mutedText: {
    color: '#9CA3AF',
    fontSize: 13,
  },
  linkText: {
    color: '#F97316',
    fontSize: 13,
    fontWeight: '700',
  },
  otpHintBox: {
    backgroundColor: '#1E293B',
    borderColor: '#38BDF8',
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    marginBottom: 14,
  },
  otpHintText: {
    color: '#BAE6FD',
    fontSize: 13,
    textAlign: 'center',
  },
  otpInput: {
    backgroundColor: '#0B0D10',
    borderWidth: 1,
    borderColor: '#F97316',
    borderRadius: 12,
    paddingVertical: 14,
    color: '#F9FAFB',
    fontSize: 26,
    fontWeight: '800',
    textAlign: 'center',
    letterSpacing: 10,
  },
  resendBtn: {
    marginTop: 14,
    alignItems: 'center',
    paddingVertical: 8,
  },
  resendText: {
    color: '#F97316',
    fontSize: 13,
    fontWeight: '700',
  },
});
