import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import { VitePWA } from 'vite-plugin-pwa'
import path from 'node:path'
import fs from 'node:fs'
import { packAllBookI18n } from './scripts/packBookI18n.mjs'

function stripHeavyModelsForAppPlugin(enabled: boolean): Plugin {
  return {
    name: 'strip-heavy-models-for-app',
    apply: 'build',
    closeBundle() {
      if (!enabled) return
      const heavyDirs = [
        path.resolve(process.cwd(), 'dist/models/yourmt3'),
        path.resolve(process.cwd(), 'dist/models/demucs'),
      ]
      for (const dir of heavyDirs) {
        if (fs.existsSync(dir)) {
          fs.rmSync(dir, { recursive: true, force: true })
          console.log(`[strip-heavy-models] Removed ${path.relative(process.cwd(), dir)} from native app bundle.`)
        }
      }
    },
  }
}

function bookI18nZipPlugin(): Plugin {
  return {
    name: 'book-i18n-zip',
    buildStart() {
      packAllBookI18n(process.cwd())
    },
    configureServer(server) {
      const watchDir = path.resolve(process.cwd(), 'books-i18n')
      server.watcher.add(watchDir)
      const repack = (file: string) => {
        if (file.endsWith('.json') && path.resolve(file).startsWith(watchDir)) {
          try {
            packAllBookI18n(process.cwd())
          } catch (error) {
            console.error('[books-i18n] repack failed:', error)
          }
        }
      }
      server.watcher.on('add', repack)
      server.watcher.on('change', repack)
      server.watcher.on('unlink', repack)
    },
  }
}

export default defineConfig(({ mode }) => {
  const isDesktop = mode === 'electron' || mode === 'tauri'
  const isNativeApp = isDesktop || Boolean(process.env.TAURI_ENV_PLATFORM)

  return {
    base: isDesktop ? './' : '/',

    plugins: [
      bookI18nZipPlugin(),
      stripHeavyModelsForAppPlugin(isNativeApp),
      vue(),

      ...(!isDesktop
        ? [
            VitePWA({
              registerType: 'autoUpdate',
              injectRegister: 'auto',

              includeAssets: [
                'assets/*.woff2',
                'assets/*.js',
                'assets/*.css',
                'flags/*.png',
                'instruments/*.png',
                'keys/*.svg',
                'keys/*.png',
                'themes/*.jpg',
                'models/hands/*.glb',
                'sounds/*.mid',
                'favicon.ico',
              ],

              manifest: {
                name: 'Piano Game',
                short_name: 'Piano Game',
                description: 'Piano practice game',
                start_url: './',
                scope: './',
                display: 'standalone',
                background_color: '#202020',
                theme_color: '#202020',
                icons: [
                  {
                    src: 'icons/pwa-128x128.png',
                    sizes: '128x128',
                    type: 'image/png',
                  },
                  {
                    src: 'icons/pwa-256x256.png',
                    sizes: '256x256',
                    type: 'image/png',
                  },
                  {
                    src: 'icons/pwa-512x512.png',
                    sizes: '512x512',
                    type: 'image/png',
                    purpose: 'any maskable',
                  },
                ],
              },

              workbox: {
                skipWaiting: true,
                navigateFallback: 'index.html',
                globPatterns: [
                  '**/*.{js,css,html,ico,png,svg,mid,woff,woff2,glb}',
                ],
                maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
                runtimeCaching: [
                  {
                    urlPattern: /\/books\/.+\.(json|musicxml|zip|jpg|jpeg|png|webp)(\?.*)?$/i,
                    handler: 'StaleWhileRevalidate',
                    options: {
                      cacheName: 'book-curriculum-assets',
                      expiration: {
                        maxEntries: 500,
                        maxAgeSeconds: 60 * 60 * 24 * 30,
                      },
                      cacheableResponse: {
                        statuses: [0, 200],
                      },
                    },
                  },
                  {
                    urlPattern: /\.sf[23](\?.*)?$/i,
                    handler: 'CacheFirst',
                    options: {
                      cacheName: 'soundfont-assets',
                      expiration: {
                        maxEntries: 4,
                        maxAgeSeconds: 60 * 60 * 24 * 365,
                      },
                      cacheableResponse: {
                        statuses: [0, 200],
                      },
                    },
                  },
                  {
                    urlPattern: /\/models\/transkun\/.+\.(onnx|f32|i32|json)(\?.*)?$/i,
                    handler: 'CacheFirst',
                    options: {
                      cacheName: 'transkun-model-assets',
                      expiration: {
                        maxEntries: 12,
                        maxAgeSeconds: 60 * 60 * 24 * 365,
                      },
                      cacheableResponse: {
                        statuses: [0, 200],
                      },
                    },
                  },
                  {
                    urlPattern: /\/models\/yourmt3\/.+\.(onnx|part\d+|json)(\?.*)?$/i,
                    handler: 'CacheFirst',
                    options: {
                      cacheName: 'yourmt3-model-assets',
                      expiration: {
                        maxEntries: 12,
                        maxAgeSeconds: 60 * 60 * 24 * 365,
                      },
                      cacheableResponse: {
                        statuses: [0, 200],
                      },
                    },
                  },
                  {
                    urlPattern: /\/models\/demucs\/.+\.(onnx|part\d+|json)(\?.*)?$/i,
                    handler: 'CacheFirst',
                    options: {
                      cacheName: 'demucs-model-assets',
                      expiration: {
                        maxEntries: 12,
                        maxAgeSeconds: 60 * 60 * 24 * 365,
                      },
                      cacheableResponse: {
                        statuses: [0, 200],
                      },
                    },
                  },
                  {
                    urlPattern: /\/ort\/.+\.wasm(\?.*)?$/i,
                    handler: 'CacheFirst',
                    options: {
                      cacheName: 'ort-wasm-assets',
                      expiration: {
                        maxEntries: 4,
                        maxAgeSeconds: 60 * 60 * 24 * 365,
                      },
                      cacheableResponse: {
                        statuses: [0, 200],
                      },
                    },
                  },
                ],
              },
            }),
          ]
        : []),
    ],

    assetsInclude: ['**/*.mid', '**/*.sf2', '**/*.sf3', '**/*.glb'],

    clearScreen: false,

    server: {
      port: 1420,
      strictPort: true,
      watch: {
        ignored: ['**/src-tauri/**', '**/src-electron/**'],
      },
    },
  }
})