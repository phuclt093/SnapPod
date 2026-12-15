export interface SnapSettings {
  saveDir: string;
  autoCopyAfterCapture: boolean;
  openEditorAfterCapture: boolean;
  autoStart: boolean;
  imageFormat: 'png' | 'jpeg';
  jpegQuality: number;
  countdownSeconds: number;
  recordFps: number;
  recordMic: boolean;
  shortcutRegion: string;
  shortcutFull: string;
  shortcutWindow: string;
  shortcutRecord: string;
  shortcutColor: string;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type OverlayMode =
  | 'capture-region'
  | 'capture-fullscreen'
  | 'capture-window'
  | 'record-region'
  | 'color-picker';

export interface WindowRectItem {
  id: string;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface OverlayPayload {
  mode: OverlayMode;
  dataUrl: string;
  displayId: number;
  displayName: string;
  displayIndex: number;
  displayCount: number;
  displayWidth: number;
  displayHeight: number;
  scaleFactor: number;
  sourceId: string;
  /** True nếu con trỏ chuột đang ở màn hình này ngay lúc mở overlay */
  initialCursorHere?: boolean;
  /** Nếu quay vùng trên virtual desktop gộp (Linux X11), crop offset theo tỷ lệ 0..1 */
  virtualOffset?: { xRatio: number; yRatio: number; wRatio: number; hRatio: number };
  /** Danh sách khung cửa sổ đang mở trên màn hình này (thứ tự từ trên xuống dưới theo Z-order, tọa độ DIP cục bộ) */
  windows?: WindowRectItem[];
}

export interface DisplaySummary {
  id: number;
  index: number;
  name: string;
  width: number;
  height: number;
  isPrimary: boolean;
  isCursorHere: boolean;
}

export interface CaptureSourceItem {
  id: string;
  name: string;
  kind: 'screen' | 'window';
  thumbnailDataUrl: string;
}

export interface EditorPayload {
  dataUrl: string;
  width: number;
  height: number;
  title?: string;
}

export interface RecordPayload {
  sourceId: string;
  sourceName: string;
  crop?: Rect;
  displayWidth?: number;
  displayHeight?: number;
}

export type ToolKind =
  | 'select'
  | 'arrow'
  | 'rect'
  | 'ellipse'
  | 'step'
  | 'text'
  | 'highlight'
  | 'blur'
  | 'pen'
  | 'crop';

export interface Annotation {
  id: string;
  kind: Exclude<ToolKind, 'select' | 'crop'>;
  color: string;
  strokeWidth: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  points?: Array<{ x: number; y: number }>;
  text?: string;
  stepNumber?: number;
  fontSize?: number;
}
