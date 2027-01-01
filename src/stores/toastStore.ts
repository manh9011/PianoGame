import { defineStore } from 'pinia'

export type ToastType = 'loading' | 'success' | 'error' | 'info'

export interface ToastState {
  visible: boolean
  message: string
  type: ToastType
  progress: number
}

let dismissTimer: ReturnType<typeof setTimeout> | null = null

function clearDismissTimer() {
  if (dismissTimer !== null) {
    clearTimeout(dismissTimer)
    dismissTimer = null
  }
}

export const useToastStore = defineStore('toast', {
  state: (): ToastState => ({
    visible: false,
    message: '',
    type: 'info',
    progress: 0,
  }),
  actions: {
    show(message: string, type: ToastType = 'info', autoDismiss?: boolean, durationMs?: number) {
      clearDismissTimer()
      this.message = message
      this.type = type
      this.progress = type === 'success' ? 100 : 0
      this.visible = true
      const shouldAutoDismiss = autoDismiss ?? (type !== 'loading')
      const resolvedDuration = durationMs ?? (type === 'error' ? 5000 : 3000)
      if (shouldAutoDismiss && resolvedDuration > 0) {
        dismissTimer = setTimeout(() => {
          dismissTimer = null
          this.hide()
        }, resolvedDuration)
      }
    },
    showInfo(message: string, autoDismiss = true, durationMs = 3000) {
      this.show(message, 'info', autoDismiss, durationMs)
    },
    showLoading(message: string) {
      this.show(message, 'loading', false)
    },
    updateProgress(progress: number) {
      this.progress = Math.max(0, Math.min(100, progress))
    },
    showSuccess(message: string, autoDismiss = true, durationMs = 3000) {
      this.show(message, 'success', autoDismiss, durationMs)
    },
    showError(message: string, autoDismiss = true, durationMs = 5000) {
      this.show(message, 'error', autoDismiss, durationMs)
    },
    hide() {
      clearDismissTimer()
      this.visible = false
    },
  },
})
