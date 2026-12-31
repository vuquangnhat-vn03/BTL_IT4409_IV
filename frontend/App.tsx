import React, { useState, useEffect } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ActivityIndicator } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import {
  loadInitialClientConfig,
  onSessionExpired,
  SessionData,
} from './src/api/client';
import AuthScreen from './src/screens/auth/AuthScreen';
import ControllerRoomScreen from './src/screens/controller/ControllerRoomScreen';
import LibraryScreen from './src/screens/library/LibraryScreen';
import SettingsScreen from './src/screens/settings/SettingsScreen'; 

type MainTab = 'room' | 'library' | 'settings';

function MainAppContent() {
  const [booting, setBooting] = useState(true);
  const [session, setSession] = useState<SessionData | null>(null);
  const [activeTab, setActiveTab] = useState<MainTab>('room');

  useEffect(() => {
    (async () => {
      const restored = await loadInitialClientConfig();
      if (restored) {
        setSession(restored);
      }
      setBooting(false);
    })();

    onSessionExpired(() => {
      setSession(null);
      setActiveTab('room');
    });

    return () => {
      onSessionExpired(null);
    };
  }, []);

  if (booting) {
    return (
      <SafeAreaView style={styles.bootBox}>
        <StatusBar style="light" />
        <ActivityIndicator size="large" color="#F97316" />
      </SafeAreaView>
    );
  }

  if (!session) {
    return (
      <SafeAreaView style={styles.safeRoot}>
        <StatusBar style="light" />
        <AuthScreen
          onAuthenticated={(newSession) => {
            setSession(newSession);
            setActiveTab('room');
          }}
        />
      </SafeAreaView>
    );
  }

  const isController = session.account_role === 'controller';

  return (
    <SafeAreaView style={styles.safeRoot} edges={['top', 'bottom', 'left', 'right']}>
      <StatusBar style="light" />

      <View style={styles.screenArea}>
        {activeTab === 'room' &&
          (isController ? (
            <ControllerRoomScreen />
          ) : (
            <View style={styles.bootBox}>
              <Text style={{ color: '#F9FAFB', fontSize: 15, fontWeight: '700' }}>
                Chế độ Remote Camera (TV4 - Giáp • nhánh fe/remote-cam-giap)
              </Text>
            </View>
          ))}

        {activeTab === 'library' && <LibraryScreen session={session} />}

        {activeTab === 'settings' && (
          <SettingsScreen
            session={session}
            onLoggedOut={() => {
              setSession(null);
              setActiveTab('room');
            }}
          />
        )}
      </View>

      {/* Bottom Tab Bar 3 mục chuẩn mockup trang 39–42 */}
      <View style={styles.tabBar}>
        <TouchableOpacity
          style={styles.tabItem}
          onPress={() => setActiveTab('room')}
        >
          <Text style={[styles.tabIcon, activeTab === 'room' && styles.tabActive]}>
            {isController ? '🎛️' : '📷'}
          </Text>
          <Text style={[styles.tabLabel, activeTab === 'room' && styles.tabActive]}>
            Phòng
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.tabItem}
          onPress={() => setActiveTab('library')}
        >
          <Text style={[styles.tabIcon, activeTab === 'library' && styles.tabActive]}>
            📁
          </Text>
          <Text style={[styles.tabLabel, activeTab === 'library' && styles.tabActive]}>
            Thư viện
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.tabItem}
          onPress={() => setActiveTab('settings')}
        >
          <Text style={[styles.tabIcon, activeTab === 'settings' && styles.tabActive]}>
            ⚙️
          </Text>
          <Text style={[styles.tabLabel, activeTab === 'settings' && styles.tabActive]}>
            Cài đặt
          </Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <MainAppContent />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safeRoot: {
    flex: 1,
    backgroundColor: '#0B0D10',
  },
  bootBox: {
    flex: 1,
    backgroundColor: '#0B0D10',
    justifyContent: 'center',
    alignItems: 'center',
  },
  screenArea: {
    flex: 1,
  },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: '#14181F',
    borderTopWidth: 1,
    borderTopColor: '#262C36',
    paddingVertical: 8,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabIcon: {
    fontSize: 18,
    color: '#6B7280',
    marginBottom: 2,
  },
  tabLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#6B7280',
  },
  tabActive: {
    color: '#F97316',
  },
});
