/**
 * Zero-rewrite Capacitor native shell configuration for Lares Mobile Companion.
 *
 * Reuses the pure static SPA bundle at `../web/dist` without duplicating UI code.
 * Typed locally so the main monorepo stays free of heavy native build dependencies
 * until an operator explicitly runs `sync` / `ios` / `android` inside `apps/mobile-native/`.
 */

export interface LaresCapacitorConfig {
  appId: string
  appName: string
  webDir: string
  server: {
    url?: string
    androidScheme: 'https' | 'http'
    iosScheme: 'https' | 'capacitor'
    cleartext: boolean
    allowNavigation: string[]
  }
  ios: {
    scheme: string
    contentInset: 'automatic' | 'scrollableAxes' | 'never' | 'always'
    allowsLinkPreview: boolean
    scrollEnabled: boolean
    preferredContentMode: 'mobile' | 'desktop' | 'recommended'
  }
  android: {
    allowMixedContent: boolean
    captureInput: boolean
    webContentsDebuggingEnabled: boolean
    appendUserAgent: string
  }
  plugins: {
    App: {
      customUrlScheme: string
    }
    PushNotifications: {
      presentationOptions: Array<'badge' | 'sound' | 'alert'>
    }
    Keyboard: {
      resize: 'body' | 'ionic' | 'native' | 'none'
      resizeOnFullScreen: boolean
    }
    StatusBar: {
      overlaysWebView: boolean
    }
    SplashScreen: {
      launchAutoHide: boolean
      showSpinner: boolean
    }
  }
}

const devServerUrl =
  typeof process !== 'undefined' && process.env.LARES_CAPACITOR_SERVER_URL
    ? process.env.LARES_CAPACITOR_SERVER_URL.trim()
    : undefined

const config: LaresCapacitorConfig = {
  appId: 'dev.yeisme.lares.companion',
  appName: 'Lares',
  webDir: '../web/dist',
  server: {
    ...(devServerUrl ? { url: devServerUrl } : {}),
    androidScheme: 'https',
    iosScheme: 'https',
    cleartext: false,
    allowNavigation: ['localhost', '127.0.0.1', '*.local'],
  },
  ios: {
    scheme: 'lares',
    contentInset: 'always',
    allowsLinkPreview: false,
    scrollEnabled: true,
    preferredContentMode: 'mobile',
  },
  android: {
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
    appendUserAgent: 'LaresMobileNative/1.0',
  },
  plugins: {
    App: {
      customUrlScheme: 'lares',
    },
    PushNotifications: {
      presentationOptions: ['badge', 'sound', 'alert'],
    },
    Keyboard: {
      resize: 'body',
      resizeOnFullScreen: true,
    },
    StatusBar: {
      overlaysWebView: false,
    },
    SplashScreen: {
      launchAutoHide: true,
      showSpinner: false,
    },
  },
}

export default config
