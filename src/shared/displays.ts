import type { Rect, WindowRectItem } from './types';

export interface DisplayLike {
  id: number;
  label?: string;
  bounds: { x: number; y: number; width: number; height: number };
  scaleFactor: number;
  internal?: boolean;
}

export interface ScreenSourceLike {
  id: string;
  name: string;
  display_id?: string;
}

export interface ScreenSourceMatch<T extends ScreenSourceLike> {
  source: T;
  /** True nếu desktopCapturer chỉ trả về 1 source gộp toàn bộ virtual desktop (hay gặp trên Linux X11) */
  isCombinedVirtualDesktop: boolean;
}

/**
 * Tìm màn hình đang chứa tọa độ con trỏ chuột (ưu tiên nằm trọn trong bounds,
 * fallback sang màn hình có khoảng cách hình học gần nhất).
 */
export function findDisplayAtPoint<T extends DisplayLike>(
  point: { x: number; y: number },
  displays: T[],
): T | null {
  if (!displays.length) return null;
  for (const d of displays) {
    const b = d.bounds;
    if (point.x >= b.x && point.x < b.x + b.width && point.y >= b.y && point.y < b.y + b.height) {
      return d;
    }
  }
  let best = displays[0];
  let bestDist = Infinity;
  for (const d of displays) {
    const b = d.bounds;
    const dx = point.x < b.x ? b.x - point.x : point.x >= b.x + b.width ? point.x - (b.x + b.width - 1) : 0;
    const dy = point.y < b.y ? b.y - point.y : point.y >= b.y + b.height ? point.y - (b.y + b.height - 1) : 0;
    const dist = dx * dx + dy * dy;
    if (dist < bestDist) {
      bestDist = dist;
      best = d;
    }
  }
  return best;
}

/**
 * Tìm màn hình chứa tọa độ con trỏ theo pixel vật lý (vd kết quả trực tiếp từ X11 XQueryPointer).
 * Tự quy đổi từng màn hình theo `scaleFactor` để hoạt động chính xác cả ở 100% lẫn HiDPI (125%/150%/200%).
 */
export function findDisplayAtPhysicalPoint<T extends DisplayLike>(
  physPoint: { x: number; y: number },
  displays: T[],
): T | null {
  if (!displays.length) return null;
  const scaled = displays.map((d) => {
    const sf = d.scaleFactor || 1;
    return {
      orig: d,
      bounds: {
        x: Math.round(d.bounds.x * sf),
        y: Math.round(d.bounds.y * sf),
        width: Math.max(1, Math.round(d.bounds.width * sf)),
        height: Math.max(1, Math.round(d.bounds.height * sf)),
      },
      scaleFactor: 1,
      id: d.id,
    };
  });
  const hit = findDisplayAtPoint(physPoint, scaled);
  return hit ? hit.orig : null;
}

/**
 * Parse tọa độ con trỏ từ chuỗi đầu ra của helper X11 (`"1920 540"` hoặc `X=1920\nY=540`).
 */
export function parseCursorPointOutput(raw: string): { x: number; y: number } | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;
  const plain = /^(-?\d+)\s+(-?\d+)$/.exec(trimmed);
  if (plain) {
    return { x: Number(plain[1]), y: Number(plain[2]) };
  }
  const xm = /\bX=(-?\d+)/i.exec(trimmed);
  const ym = /\bY=(-?\d+)/i.exec(trimmed);
  if (xm && ym) {
    return { x: Number(xm[1]), y: Number(ym[1]) };
  }
  return null;
}

/** Tính khung bao (virtual desktop bounds) chứa tất cả các màn hình */
export function computeVirtualBounds(displays: DisplayLike[]): Rect {
  if (!displays.length) return { x: 0, y: 0, w: 0, h: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const d of displays) {
    minX = Math.min(minX, d.bounds.x);
    minY = Math.min(minY, d.bounds.y);
    maxX = Math.max(maxX, d.bounds.x + d.bounds.width);
    maxY = Math.max(maxY, d.bounds.y + d.bounds.height);
  }
  return {
    x: minX,
    y: minY,
    w: Math.max(1, maxX - minX),
    h: Math.max(1, maxY - minY),
  };
}

/** Tính kích thước thumbnail vật lý tối ưu để chụp sắc nét các màn hình */
export function computeCaptureThumbnailSize(
  displays: DisplayLike[],
  sourceCount: number,
): { width: number; height: number } {
  if (!displays.length) return { width: 1920, height: 1080 };
  // Nếu chỉ có 1 source cho nhiều màn hình => X11 gộp toàn bộ virtual desktop
  if (sourceCount === 1 && displays.length > 1) {
    const vb = computeVirtualBounds(displays);
    const maxScale = Math.max(...displays.map((d) => d.scaleFactor || 1));
    return {
      width: Math.max(1, Math.round(vb.w * maxScale)),
      height: Math.max(1, Math.round(vb.h * maxScale)),
    };
  }
  let maxW = 1;
  let maxH = 1;
  for (const d of displays) {
    const sf = d.scaleFactor || 1;
    maxW = Math.max(maxW, Math.round(d.bounds.width * sf));
    maxH = Math.max(maxH, Math.round(d.bounds.height * sf));
  }
  return { width: maxW, height: maxH };
}

/**
 * Tìm source màn hình tương ứng chính xác với `target` display từ danh sách `desktopCapturer.getSources`.
 * Khắc phục lỗi trên Windows/Linux khi `display_id` rỗng hoặc X11 chỉ trả 1 source gộp nhiều màn hình.
 */
export function matchScreenSourceForDisplay<T extends ScreenSourceLike>(
  target: DisplayLike,
  allDisplays: DisplayLike[],
  sources: T[],
  primaryDisplayId?: number,
): ScreenSourceMatch<T> | null {
  if (!sources.length) return null;

  // 1. Khớp trực tiếp theo display_id (chuẩn nhất khi OS cung cấp)
  const targetIdStr = String(target.id);
  const byDisplayId = sources.find((s) => s.display_id && String(s.display_id).trim() === targetIdStr);
  if (byDisplayId) {
    return { source: byDisplayId, isCombinedVirtualDesktop: false };
  }

  // 2. Trường hợp nhiều màn hình nhưng OS chỉ trả về 1 source gộp toàn bộ desktop (X11/Wayland)
  if (sources.length === 1 && allDisplays.length > 1) {
    return { source: sources[0], isCombinedVirtualDesktop: true };
  }

  // 3. Khớp theo tên nhãn màn hình (label) nếu có
  const label = (target.label || '').trim().toLowerCase();
  if (label) {
    const byLabel = sources.find((s) => (s.name || '').toLowerCase().includes(label));
    if (byLabel) {
      return { source: byLabel, isCombinedVirtualDesktop: false };
    }
  }

  // 4. Khớp theo thứ tự màn hình gốc của OS (screen.getAllDisplays khớp 1-1 với XRandR/EnumDisplayMonitors)
  // Không tự ý đảo primary lên đầu vì trên Linux X11/Windows màn primary có thể nằm ở vị trí thứ 2.
  const idx = Math.max(0, allDisplays.findIndex((d) => d.id === target.id));

  // Thử khớp theo vị trí mảng trực tiếp khi số lượng source khớp số lượng màn hình
  if (sources.length === allDisplays.length && sources[idx]) {
    return { source: sources[idx], isCombinedVirtualDesktop: false };
  }

  // Fallback: thử khớp số thứ tự trong tên: "Screen 1" / "Display 2" / "Màn hình 2" (1-based)
  const oneBased = idx + 1;
  const byNumberName = sources.find((s) => {
    const m = /(?:screen|display|monitor|màn hình)\s*(\d+)/i.exec(s.name || '');
    return m && Number(m[1]) === oneBased;
  });
  if (byNumberName) {
    return { source: byNumberName, isCombinedVirtualDesktop: false };
  }

  // Fallback: thử khớp theo chỉ số trong source.id dạng "screen:<n>:0"
  const bySourceIndex = sources.find((s) => {
    const m = /^screen:(\d+):/i.exec(s.id || '');
    return m && Number(m[1]) === idx;
  });
  if (bySourceIndex) {
    return { source: bySourceIndex, isCombinedVirtualDesktop: false };
  }

  // 5. Fallback cuối cùng theo vị trí mảng (ưu tiên primary nếu truyền vào)
  const orderedDisplays = [...allDisplays];
  if (typeof primaryDisplayId === 'number') {
    orderedDisplays.sort((a, b) => {
      if (a.id === primaryDisplayId) return -1;
      if (b.id === primaryDisplayId) return 1;
      return a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y;
    });
  }
  const fallbackIdx = Math.max(0, orderedDisplays.findIndex((d) => d.id === target.id));
  const byPos = sources[fallbackIdx] || sources[idx] || sources[0];
  return { source: byPos, isCombinedVirtualDesktop: false };
}

/**
 * Cắt tọa độ pixel của 1 màn hình từ ảnh chụp gộp toàn bộ virtual desktop.
 */
export function computeVirtualCropRect(
  target: DisplayLike,
  allDisplays: DisplayLike[],
  imageWidth: number,
  imageHeight: number,
): Rect {
  const vb = computeVirtualBounds(allDisplays);
  if (vb.w <= 0 || vb.h <= 0 || imageWidth <= 0 || imageHeight <= 0) {
    return { x: 0, y: 0, w: Math.max(1, imageWidth), h: Math.max(1, imageHeight) };
  }
  const sx = imageWidth / vb.w;
  const sy = imageHeight / vb.h;
  const x = Math.max(0, Math.min(imageWidth - 1, Math.round((target.bounds.x - vb.x) * sx)));
  const y = Math.max(0, Math.min(imageHeight - 1, Math.round((target.bounds.y - vb.y) * sy)));
  const x2 = Math.max(x + 1, Math.min(imageWidth, Math.round((target.bounds.x + target.bounds.width - vb.x) * sx)));
  const y2 = Math.max(y + 1, Math.min(imageHeight, Math.round((target.bounds.y + target.bounds.height - vb.y) * sy)));
  return { x, y, w: x2 - x, h: y2 - y };
}

export interface ActiveWindowHint {
  /** XID (Linux X11) hoặc HWND (Windows) dạng số nguyên thập phân */
  nativeId?: string | number | null;
  /** Tiêu đề cửa sổ / tên ứng dụng đang focus (dùng cho macOS hoặc fallback) */
  title?: string | null;
}

const IGNORED_WINDOW_NAMES = new Set(['desktop', 'program manager', 'xfdesktop', 'nemo-desktop', '']);

/**
 * Chọn đúng nguồn cửa sổ đang focus từ danh sách `desktopCapturer.getSources({ types: ['window'] })`.
 * Ưu tiên khớp native window ID (X11 XID / Win32 HWND) trong `window:<id>:0`, sau đó khớp tiêu đề,
 * cuối cùng fallback sang cửa sổ đầu tiên theo z-order không thuộc SnapPod.
 */
export function matchActiveWindowSource<T extends ScreenSourceLike>(
  sources: T[],
  hint: ActiveWindowHint | null | undefined,
): T | null {
  const candidates = sources.filter((s) => {
    const name = (s.name || '').trim();
    const low = name.toLowerCase();
    if (low.startsWith('snappod')) return false;
    if (IGNORED_WINDOW_NAMES.has(low)) return false;
    return true;
  });
  if (!candidates.length) return null;

  const rawId = hint?.nativeId != null ? String(hint.nativeId).trim() : '';
  if (rawId && /^\d+$/.test(rawId) && rawId !== '0') {
    const byId = candidates.find((s) => {
      const m = /^window:(\d+):/i.exec(s.id || '');
      return m && m[1] === rawId;
    });
    if (byId) return byId;
  }

  const rawTitle = (hint?.title || '').trim().toLowerCase();
  if (rawTitle && !rawTitle.startsWith('snappod')) {
    const exact = candidates.find((s) => (s.name || '').trim().toLowerCase() === rawTitle);
    if (exact) return exact;
    const partial = candidates.find((s) => {
      const n = (s.name || '').trim().toLowerCase();
      return n.includes(rawTitle) || rawTitle.includes(n);
    });
    if (partial) return partial;
  }

  return candidates[0];
}

export interface RawDesktopWindow {
  id: string | number;
  title?: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Chuẩn hóa danh sách khung cửa sổ toàn màn hình (theo pixel vật lý, thứ tự Z-order từ trên xuống dưới)
 * sang tọa độ cục bộ (DIP) của từng màn hình, lọc bỏ SnapPod/Desktop và các phần nằm ngoài màn hình.
 */
export function normalizeWindowRectsForDisplay(
  rawWindows: RawDesktopWindow[],
  display: DisplayLike,
): WindowRectItem[] {
  const sf = display.scaleFactor || 1;
  const dx = Math.round(display.bounds.x * sf);
  const dy = Math.round(display.bounds.y * sf);
  const dw = Math.max(1, Math.round(display.bounds.width * sf));
  const dh = Math.max(1, Math.round(display.bounds.height * sf));

  const out: WindowRectItem[] = [];
  for (const w of rawWindows) {
    if (!Number.isFinite(w.x) || !Number.isFinite(w.y) || !Number.isFinite(w.w) || !Number.isFinite(w.h)) {
      continue;
    }
    if (w.w < 24 || w.h < 24) continue;
    const title = (w.title || '').trim();
    const low = title.toLowerCase();
    if (low.startsWith('snappod')) continue;
    if (low && IGNORED_WINDOW_NAMES.has(low)) continue;

    const ix1 = Math.max(dx, Math.round(w.x));
    const iy1 = Math.max(dy, Math.round(w.y));
    const ix2 = Math.min(dx + dw, Math.round(w.x + w.w));
    const iy2 = Math.min(dy + dh, Math.round(w.y + w.h));
    const iw = ix2 - ix1;
    const ih = iy2 - iy1;
    if (iw < 24 || ih < 24) continue;

    const lx = Math.max(0, Math.round((ix1 - dx) / sf));
    const ly = Math.max(0, Math.round((iy1 - dy) / sf));
    const lw = Math.min(display.bounds.width - lx, Math.max(1, Math.round(iw / sf)));
    const lh = Math.min(display.bounds.height - ly, Math.max(1, Math.round(ih / sf)));
    if (lw < 24 || lh < 24) continue;

    out.push({
      id: String(w.id),
      title: title || 'Cửa sổ ứng dụng',
      x: lx,
      y: ly,
      w: lw,
      h: lh,
    });
  }
  return out;
}

/** Tìm cửa sổ trên cùng (theo Z-order) đang chứa tọa độ con trỏ (x, y) trong không gian cục bộ của màn hình */
export function findWindowAtPoint(
  windows: WindowRectItem[] | null | undefined,
  x: number,
  y: number,
): WindowRectItem | null {
  if (!windows || !windows.length) return null;
  for (const w of windows) {
    if (x >= w.x && x < w.x + w.w && y >= w.y && y < w.y + w.h) {
      return w;
    }
  }
  return null;
}
