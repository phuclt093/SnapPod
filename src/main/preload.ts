import { contextBridge, ipcRenderer } from 'electron';
import type { CaptureSourceItem, DisplaySummary, EditorPayload, OverlayPayload, RecordPayload, Rect, SnapSettings } from '../shared/types';
import type { UpdaterState } from '../shared/updater-utils';

export const api = {
  // Cài đặt
  getSettings: (): Promise<SnapSettings> => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch: Partial<SnapSettings>): Promise<SnapSettings> => ipcRenderer.invoke('settings:save', patch),
  getFailedShortcuts: (): Promise<string[]> => ipcRenderer.invoke('settings:failedShortcuts'),
  pickSaveDir: (): Promise<string | null> => ipcRenderer.invoke('settings:pickDir'),
  openSaveDir: (): Promise<void> => ipcRenderer.invoke('settings:openDir'),

  // Chụp màn hình & Hút màu
  captureRegion: (delaySec = 0): Promise<void> => ipcRenderer.invoke('capture:region', delaySec),
  captureFullscreen: (delaySec = 0, displayId?: number, interactive = false): Promise<void> =>
    ipcRenderer.invoke('capture:fullscreen', { delaySec, displayId, interactive }),
  captureWindow: (delaySec = 0): Promise<void> => ipcRenderer.invoke('capture:window', delaySec),
  getDisplays: (): Promise<DisplaySummary[]> => ipcRenderer.invoke('capture:displays'),
  captureActiveWindow: (): Promise<void> => ipcRenderer.invoke('capture:activeWindow'),
  captureWindowList: (): Promise<CaptureSourceItem[]> => ipcRenderer.invoke('capture:sources'),
  captureSourceById: (sourceId: string): Promise<void> => ipcRenderer.invoke('capture:source', sourceId),
  startColorPicker: (): Promise<void> => ipcRenderer.invoke('capture:color'),

  // Lớp phủ Overlay
  onOverlayInit: (fn: (p: OverlayPayload) => void) => {
    ipcRenderer.removeAllListeners('overlay:init');
    ipcRenderer.on('overlay:init', (_ev, payload: OverlayPayload) => fn(payload));
  },
  onOverlayActiveDisplay: (fn: (activeDisplayId: number) => void) => {
    ipcRenderer.removeAllListeners('overlay:activeDisplay');
    ipcRenderer.on('overlay:activeDisplay', (_ev, activeDisplayId: number) => fn(activeDisplayId));
  },
  focusOverlay: (): Promise<void> => ipcRenderer.invoke('overlay:focusSelf'),
  finishOverlayRegion: (rect: Rect, croppedDataUrl: string, displayId?: number): Promise<void> =>
    ipcRenderer.invoke('overlay:regionDone', { rect, croppedDataUrl, displayId }),
  finishOverlayWindow: (rect: Rect, croppedDataUrl: string, title: string, displayId?: number): Promise<void> =>
    ipcRenderer.invoke('overlay:windowDone', { rect, croppedDataUrl, title, displayId }),
  openWindowListFromOverlay: (): Promise<void> =>
    ipcRenderer.invoke('overlay:openWindowList'),
  finishOverlayRecordRegion: (
    rect: Rect,
    sourceId: string,
    displayWidth: number,
    displayHeight: number,
    displayId?: number,
  ): Promise<void> =>
    ipcRenderer.invoke('overlay:recordRegionDone', { rect, sourceId, displayWidth, displayHeight, displayId }),
  finishOverlayFullscreen: (dataUrl: string, displayId?: number, displayName?: string): Promise<void> =>
    ipcRenderer.invoke('overlay:fullscreenDone', { dataUrl, displayId, displayName }),
  confirmActiveOverlayFullscreen: (): Promise<void> =>
    ipcRenderer.invoke('overlay:confirmActiveFullscreen'),
  finishOverlayColor: (hex: string, rgb: string): Promise<void> =>
    ipcRenderer.invoke('overlay:colorDone', { hex, rgb }),
  cancelOverlay: (): Promise<void> => ipcRenderer.invoke('overlay:cancel'),

  // Trình chỉnh sửa ảnh (Editor)
  onEditorInit: (fn: (p: EditorPayload) => void) => {
    ipcRenderer.removeAllListeners('editor:init');
    ipcRenderer.on('editor:init', (_ev, payload: EditorPayload) => fn(payload));
  },
  copyImageDataUrl: (dataUrl: string): Promise<boolean> => ipcRenderer.invoke('editor:copy', dataUrl),
  saveImageDataUrl: (dataUrl: string, format: 'png' | 'jpeg', saveAs: boolean): Promise<string | null> =>
    ipcRenderer.invoke('editor:save', { dataUrl, format, saveAs }),

  // Quay video màn hình (Recorder)
  openRecorder: (): Promise<void> => ipcRenderer.invoke('recorder:open'),
  startRecordRegion: (): Promise<void> => ipcRenderer.invoke('recorder:pickRegion'),
  onRecorderInit: (fn: (p: RecordPayload | null) => void) => {
    ipcRenderer.removeAllListeners('recorder:init');
    ipcRenderer.on('recorder:init', (_ev, payload: RecordPayload | null) => fn(payload));
  },
  appendVideo: (buf: ArrayBuffer, mime: string): Promise<void> =>
    ipcRenderer.invoke('recorder:append', buf, mime),
  finishVideo: (): Promise<{ filePath: string; convertedMp4: boolean }> =>
    ipcRenderer.invoke('recorder:finish', false),
  abortVideo: (): Promise<void> => ipcRenderer.invoke('recorder:finish', true),
  revealFile: (filePath: string): Promise<void> => ipcRenderer.invoke('shell:reveal', filePath),
  openFile: (filePath: string): Promise<void> => ipcRenderer.invoke('shell:open', filePath),

  // Điều khiển cửa sổ
  resizeToolbar: (width: number, height: number): Promise<void> => ipcRenderer.invoke('window:resizeToolbar', { width, height }),
  startToolbarDrag: (): void => ipcRenderer.send('window:dragStart'),
  moveToolbarDrag: (): void => ipcRenderer.send('window:dragMove'),
  endToolbarDrag: (): void => ipcRenderer.send('window:dragEnd'),
  hideToolbar: (): Promise<void> => ipcRenderer.invoke('window:hideToolbar'),
  closeCurrentWindow: (): Promise<void> => ipcRenderer.invoke('window:closeSelf'),
  quitApp: (): Promise<void> => ipcRenderer.invoke('app:quit'),
  onToast: (fn: (msg: string) => void) => {
    ipcRenderer.removeAllListeners('ui:toast');
    ipcRenderer.on('ui:toast', (_ev, msg: string) => fn(msg));
  },

  // Tự cập nhật
  getUpdaterState: (): Promise<UpdaterState> => ipcRenderer.invoke('updater:getState'),
  checkForUpdates: (interactive = true): Promise<UpdaterState | undefined> => ipcRenderer.invoke('updater:check', interactive),
  installUpdate: (): Promise<{ ok: boolean; message?: string } | undefined> => ipcRenderer.invoke('updater:install'),
  onUpdaterStatus: (fn: (st: UpdaterState) => void) => {
    ipcRenderer.removeAllListeners('updater:status');
    ipcRenderer.on('updater:status', (_ev, st: UpdaterState) => fn(st));
  },
  onOpenSettings: (fn: () => void) => {
    ipcRenderer.removeAllListeners('ui:openSettings');
    ipcRenderer.on('ui:openSettings', () => fn());
  },
  onOpenWindowList: (fn: () => void) => {
    ipcRenderer.removeAllListeners('ui:openWindowList');
    ipcRenderer.on('ui:openWindowList', () => fn());
  },
};

contextBridge.exposeInMainWorld('snappod', api);
