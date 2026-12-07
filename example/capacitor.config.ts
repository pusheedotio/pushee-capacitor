import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  // Must match the iOS and Android apps in your Pushee project.
  appId: 'com.example.pushee',
  appName: 'Pushee example',
  webDir: 'dist',
  plugins: {
    // Optional: with appKey here the SDK starts natively before the web view loads, so the tap that
    // launched the app is always reported. Pushee.init() in main.ts then only adds the JS options.
    Pushee: {
      appKey: 'pk_your_public_app_key',
    },
  },
};

export default config;
