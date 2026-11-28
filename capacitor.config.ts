import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'com.ba9alino.app',
  appName: 'Ba9alino',
  webDir: 'dist',
  bundledWebRuntime: false,
  server: {
    // La racine du domaine sert la page vitrine (landing), pas l'application.
    // On entre directement sur la route de l'app.
    url: 'https://ba9alino.ma/login',
    cleartext: false,
  },
}

export default config
