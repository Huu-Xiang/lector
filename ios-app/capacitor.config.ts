import type { CapacitorConfig } from '@capacitor/cli';

const legacy = process.env.LECTOR_IOS_LEGACY_SHELL === '1';

const config: CapacitorConfig = {
  appId: 'app.readfox.ios',
  appName: 'Readfox',
  webDir: legacy ? 'launcher' : 'www',
  server: legacy
    ? { allowNavigation: ['readfox.app'] }
    : { iosScheme: 'capacitor', hostname: 'localhost' },
  ios: {
    appendUserAgent: 'ReadfoxApp/1',
    contentInset: 'never',
    backgroundColor: '#fbf8f1',
    limitsNavigationsToAppBoundDomains: false,
  },
  plugins: {
    // The page hides the splash on first paint. The timeout covers a page that never does.
    SplashScreen: {
      launchAutoHide: true,
      launchShowDuration: legacy ? 4000 : 10000,
      backgroundColor: '#fbf8f1',
    },
  },
};

export default config;
