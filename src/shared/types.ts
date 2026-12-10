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
  shortcutRecord: string;
  shortcutColor: string;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type OverlayMode = 'capture-region' | 'record-region' | 'color-picker';

export interface OverlayPayload {
  mode: OverlayMode;
  dataUrl: string;
  displayId: number;
  displayWidth: number;
  displayHeight: number;
  scaleFactor: number;
  sourceId: string;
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
