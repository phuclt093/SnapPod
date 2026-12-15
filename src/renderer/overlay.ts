import { clampRect, normalizeRect, rgbToHex } from '../shared/annotations';
import { findWindowAtPoint } from '../shared/displays';
import type { OverlayPayload, WindowRectItem } from '../shared/types';

declare global {
  interface Window {
    snappod: typeof import('../main/preload').api;
  }
}

const cv = document.getElementById('ov') as HTMLCanvasElement;
const ctx = cv.getContext('2d')!;
const bannerEl = document.getElementById('banner') as HTMLDivElement;
const bannerScreen = document.getElementById('banner-screen') as HTMLSpanElement;
const bannerText = document.getElementById('banner-text') as HTMLSpanElement;
const bannerWinListBtn = document.getElementById('banner-winlist') as HTMLButtonElement;
const dim = document.getElementById('dim') as HTMLDivElement;
const loupe = document.getElementById('loupe') as HTMLDivElement;
const loupeCv = document.getElementById('loupe-cv') as HTMLCanvasElement;
const loupeCtx = loupeCv.getContext('2d')!;
const loupeDot = document.getElementById('loupe-dot') as HTMLSpanElement;
const loupeHex = document.getElementById('loupe-hex') as HTMLSpanElement;
const loupeRgb = document.getElementById('loupe-rgb') as HTMLDivElement;

let payload: OverlayPayload | null = null;
let bgImg: HTMLImageElement | null = null;
const srcCanvas = document.createElement('canvas');
const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true })!;

let dragging = false;
let pointerInside = false;
let hoverX = -1;
let hoverY = -1;
let hoveredWindow: WindowRectItem | null = null;
let x0 = 0;
let y0 = 0;
let x1 = 0;
let y1 = 0;

function truncateLabel(text: string, maxLen = 40): string {
  const clean = (text || '').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function captureWindowRect(winItem: WindowRectItem): void {
  if (!payload || !bgImg) return;
  const sx = srcCanvas.width / window.innerWidth;
  const sy = srcCanvas.height / window.innerHeight;
  const phys = clampRect(
    { x: winItem.x * sx, y: winItem.y * sy, w: winItem.w * sx, h: winItem.h * sy },
    srcCanvas.width,
    srcCanvas.height,
  );
  const out = document.createElement('canvas');
  out.width = Math.max(1, phys.w);
  out.height = Math.max(1, phys.h);
  out.getContext('2d')!.drawImage(srcCanvas, phys.x, phys.y, phys.w, phys.h, 0, 0, out.width, out.height);
  void window.snappod.finishOverlayWindow(phys, out.toDataURL('image/png'), winItem.title, payload.displayId);
}

function draw() {
  if (!bgImg) return;
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (cv.width !== w || cv.height !== h) {
    cv.width = w;
    cv.height = h;
  }
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(bgImg, 0, 0, w, h);

  if (payload?.mode === 'color-picker') return;

  if (payload?.mode === 'capture-fullscreen') {
    if (pointerInside) {
      // Màn hình đang có con trỏ: giữ sáng rõ 100% và vẽ khung viền xanh dương nổi bật
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 8;
      ctx.strokeRect(4, 4, w - 8, h - 8);
      ctx.strokeStyle = '#0284c7';
      ctx.lineWidth = 4;
      ctx.strokeRect(3, 3, w - 6, h - 6);
      bannerEl.classList.add('active-screen');
      bannerEl.classList.remove('inactive');
      bannerText.textContent = 'Bấm chuột trái (hoặc Enter) để CHỤP TOÀN MÀN HÌNH này · Esc hủy';
    } else {
      // Màn hình khác: phủ tối mờ để phân biệt rõ ràng
      ctx.fillStyle = 'rgba(15, 23, 42, 0.52)';
      ctx.fillRect(0, 0, w, h);
      bannerEl.classList.remove('active-screen');
      bannerEl.classList.add('inactive');
      bannerText.textContent = 'Di con trỏ chuột sang màn hình này để chọn chụp toàn màn hình';
    }
    return;
  }

  if (payload?.mode === 'capture-window') {
    ctx.fillStyle = 'rgba(15, 23, 42, 0.44)';
    ctx.fillRect(0, 0, w, h);

    if (pointerInside) {
      if (hoverX >= 0 && hoverY >= 0) {
        hoveredWindow = findWindowAtPoint(payload.windows, hoverX, hoverY);
      } else if (payload.windows?.length) {
        hoveredWindow = payload.windows[0];
      } else {
        hoveredWindow = null;
      }
      bannerEl.classList.add('active-screen');
      bannerEl.classList.remove('inactive');
    } else {
      hoveredWindow = null;
      bannerEl.classList.remove('active-screen');
      bannerEl.classList.add('inactive');
    }

    if (hoveredWindow) {
      const r = hoveredWindow;
      const sx = srcCanvas.width / w;
      const sy = srcCanvas.height / h;
      ctx.drawImage(bgImg, r.x * sx, r.y * sy, r.w * sx, r.h * sy, r.x, r.y, r.w, r.h);

      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 5;
      ctx.strokeRect(r.x + 2, r.y + 2, Math.max(1, r.w - 4), Math.max(1, r.h - 4));
      ctx.strokeStyle = '#0284c7';
      ctx.lineWidth = 3;
      ctx.strokeRect(r.x + 2, r.y + 2, Math.max(1, r.w - 4), Math.max(1, r.h - 4));

      const pw = Math.round(r.w * sx);
      const ph = Math.round(r.h * sy);
      dim.style.display = 'block';
      dim.textContent = `${truncateLabel(r.title)} · ${pw} × ${ph} px`;
      const badgeX = Math.min(w - 280, Math.max(10, r.x + 10));
      const badgeY = r.y > 42 ? r.y - 34 : r.y + 12;
      dim.style.left = `${badgeX}px`;
      dim.style.top = `${badgeY}px`;
    } else {
      dim.style.display = 'none';
    }
    return;
  }

  // Lớp phủ tối dịu để nổi bật vùng chọn
  ctx.fillStyle = 'rgba(15, 23, 42, 0.34)';
  ctx.fillRect(0, 0, w, h);

  if (dragging) {
    const r = normalizeRect(x0, y0, x1, y1);
    if (r.w > 2 && r.h > 2) {
      // Vẽ lại vùng chọn sáng rõ nguyên bản
      const sx = srcCanvas.width / w;
      const sy = srcCanvas.height / h;
      ctx.drawImage(bgImg, r.x * sx, r.y * sy, r.w * sx, r.h * sy, r.x, r.y, r.w, r.h);

      const accent = payload?.mode === 'record-region' ? '#ef4444' : '#0284c7';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3;
      ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w, r.h);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w, r.h);

      dim.style.display = 'block';
      dim.textContent = `${Math.round(r.w * sx)} × ${Math.round(r.h * sy)} px`;
      dim.style.left = `${Math.min(w - 140, Math.max(8, r.x))}px`;
      dim.style.top = `${r.y > 36 ? r.y - 32 : r.y + 10}px`;
    }
  } else if (pointerInside && hoverX >= 0 && hoverY >= 0) {
    // Đường gióng chữ thập mảnh giúp căn mép chụp siêu chuẩn
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(0, hoverY + 0.5);
    ctx.lineTo(w, hoverY + 0.5);
    ctx.moveTo(hoverX + 0.5, 0);
    ctx.lineTo(hoverX + 0.5, h);
    ctx.stroke();
    ctx.restore();
  }
}

function updateColorLoupe(mx: number, my: number): { hex: string; rgb: string } {
  const sx = srcCanvas.width / window.innerWidth;
  const sy = srcCanvas.height / window.innerHeight;
  const px = Math.max(0, Math.min(srcCanvas.width - 1, Math.round(mx * sx)));
  const py = Math.max(0, Math.min(srcCanvas.height - 1, Math.round(my * sy)));
  const data = srcCtx.getImageData(px, py, 1, 1).data;
  const hex = rgbToHex(data[0], data[1], data[2]);
  const rgb = `rgb(${data[0]}, ${data[1]}, ${data[2]})`;

  // Vẽ kính lúp 15x15 pixel phóng 8x
  loupeCtx.imageSmoothingEnabled = false;
  loupeCtx.clearRect(0, 0, 120, 120);
  loupeCtx.drawImage(srcCanvas, px - 7, py - 7, 15, 15, 0, 0, 120, 120);
  loupeCtx.strokeStyle = 'rgba(15, 23, 42, 0.18)';
  loupeCtx.lineWidth = 1;
  for (let i = 0; i <= 15; i++) {
    const p = i * 8;
    loupeCtx.beginPath(); loupeCtx.moveTo(p, 0); loupeCtx.lineTo(p, 120); loupeCtx.stroke();
    loupeCtx.beginPath(); loupeCtx.moveTo(0, p); loupeCtx.lineTo(120, p); loupeCtx.stroke();
  }
  loupeCtx.strokeStyle = '#ef4444';
  loupeCtx.lineWidth = 2;
  loupeCtx.strokeRect(56, 56, 8, 8);

  loupeDot.style.background = hex;
  loupeHex.textContent = hex;
  loupeRgb.textContent = rgb;
  loupe.style.display = 'flex';
  const lx = mx + 24 + 150 > window.innerWidth ? mx - 165 : mx + 24;
  const ly = my + 24 + 180 > window.innerHeight ? my - 190 : my + 24;
  loupe.style.left = `${lx}px`;
  loupe.style.top = `${ly}px`;
  return { hex, rgb };
}

window.snappod.onOverlayInit((p) => {
  payload = p;
  pointerInside = Boolean(p.initialCursorHere);
  hoveredWindow = null;
  document.body.classList.toggle('mode-fullscreen', p.mode === 'capture-fullscreen');
  document.body.classList.toggle('mode-window', p.mode === 'capture-window');
  bannerWinListBtn.style.display = p.mode === 'capture-window' ? 'inline-flex' : 'none';

  if (p.displayCount > 1) {
    bannerScreen.textContent = p.displayName;
    bannerScreen.style.display = 'inline-block';
  } else {
    bannerScreen.style.display = 'none';
  }

  if (p.mode === 'color-picker') {
    bannerText.textContent = 'Di chuột soi màu · Bấm chuột trái để chép mã #HEX · Esc hủy';
  } else if (p.mode === 'capture-fullscreen') {
    bannerText.textContent = pointerInside
      ? 'Bấm chuột trái (hoặc Enter) để CHỤP TOÀN MÀN HÌNH này · Esc hủy'
      : 'Di con trỏ chuột sang màn hình này để chọn chụp toàn màn hình';
  } else if (p.mode === 'capture-window') {
    bannerText.textContent = 'Di chuột chọn cửa sổ đang mở · Bấm chuột trái để chụp · Esc hủy';
  } else if (p.mode === 'record-region') {
    bannerText.textContent = 'Kéo chuột khoanh vùng cần QUAY VIDEO · Esc hoặc chuột phải để hủy';
  } else {
    bannerText.textContent = 'Kéo chuột chọn vùng cần CHỤP ẢNH · Esc hoặc chuột phải để hủy';
  }

  const img = new Image();
  img.onload = () => {
    bgImg = img;
    srcCanvas.width = img.naturalWidth;
    srcCanvas.height = img.naturalHeight;
    srcCtx.drawImage(img, 0, 0);
    draw();
  };
  img.src = p.dataUrl;
});

window.snappod.onOverlayActiveDisplay((activeDisplayId) => {
  if (!payload) return;
  const isHere = payload.displayId === activeDisplayId;
  if (pointerInside === isHere) return;
  pointerInside = isHere;
  if (!pointerInside && payload.mode === 'color-picker') {
    loupe.style.display = 'none';
  }
  if (!dragging) draw();
});

cv.addEventListener('mouseenter', () => {
  pointerInside = true;
  // Khi di chuột sang màn hình khác, tự động focus overlay màn hình đó để Esc/Enter luôn hoạt động
  void window.snappod.focusOverlay();
  draw();
});

cv.addEventListener('mouseleave', () => {
  pointerInside = false;
  if (payload?.mode === 'color-picker') {
    loupe.style.display = 'none';
  }
  if (!dragging) draw();
});

cv.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || !payload || !bgImg) return;
  if (payload.mode === 'capture-fullscreen') {
    void window.snappod.finishOverlayFullscreen(payload.dataUrl, payload.displayId, payload.displayName);
    return;
  }
  if (payload.mode === 'capture-window') {
    const target = findWindowAtPoint(payload.windows, e.clientX, e.clientY) || hoveredWindow;
    if (target) {
      captureWindowRect(target);
    }
    return;
  }
  if (payload.mode === 'color-picker') {
    const { hex, rgb } = updateColorLoupe(e.clientX, e.clientY);
    void window.snappod.finishOverlayColor(hex, rgb);
    return;
  }
  dragging = true;
  x0 = x1 = e.clientX;
  y0 = y1 = e.clientY;
  draw();
});

cv.addEventListener('mousemove', (e) => {
  if (!payload || !bgImg) return;
  pointerInside = true;
  hoverX = e.clientX;
  hoverY = e.clientY;
  if (payload.mode === 'color-picker') {
    updateColorLoupe(e.clientX, e.clientY);
    return;
  }
  if (dragging) {
    x1 = e.clientX;
    y1 = e.clientY;
  }
  draw();
});

cv.addEventListener('mouseup', (e) => {
  if (!dragging || !payload || !bgImg) return;
  dragging = false;
  x1 = e.clientX;
  y1 = e.clientY;
  const r = normalizeRect(x0, y0, x1, y1);
  if (r.w < 6 || r.h < 6) {
    dim.style.display = 'none';
    draw();
    return;
  }

  const sx = srcCanvas.width / window.innerWidth;
  const sy = srcCanvas.height / window.innerHeight;
  const phys = clampRect({ x: r.x * sx, y: r.y * sy, w: r.w * sx, h: r.h * sy }, srcCanvas.width, srcCanvas.height);

  if (payload.mode === 'record-region') {
    if (payload.virtualOffset) {
      // Quy đổi tọa độ từ màn hình phụ sang hệ tọa độ toàn bộ virtual desktop (Linux X11)
      const vo = payload.virtualOffset;
      const totalW = window.innerWidth / vo.wRatio;
      const totalH = window.innerHeight / vo.hRatio;
      const virtualRect = {
        x: vo.xRatio * totalW + r.x,
        y: vo.yRatio * totalH + r.y,
        w: r.w,
        h: r.h,
      };
      void window.snappod.finishOverlayRecordRegion(virtualRect, payload.sourceId, totalW, totalH, payload.displayId);
      return;
    }
    void window.snappod.finishOverlayRecordRegion(r, payload.sourceId, window.innerWidth, window.innerHeight, payload.displayId);
    return;
  }

  const out = document.createElement('canvas');
  out.width = Math.max(1, phys.w);
  out.height = Math.max(1, phys.h);
  out.getContext('2d')!.drawImage(srcCanvas, phys.x, phys.y, phys.w, phys.h, 0, 0, out.width, out.height);
  void window.snappod.finishOverlayRegion(phys, out.toDataURL('image/png'), payload.displayId);
});

bannerWinListBtn.addEventListener('mousedown', (e) => {
  e.stopPropagation();
});
bannerWinListBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  void window.snappod.openWindowListFromOverlay();
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    void window.snappod.cancelOverlay();
  } else if (e.key === 'Tab' && payload?.mode === 'capture-window') {
    e.preventDefault();
    void window.snappod.openWindowListFromOverlay();
  } else if ((e.key === 'Enter' || e.key === ' ') && payload?.mode === 'capture-window' && hoveredWindow) {
    e.preventDefault();
    captureWindowRect(hoveredWindow);
  } else if ((e.key === 'Enter' || e.key === ' ') && payload?.mode === 'capture-fullscreen') {
    e.preventDefault();
    void window.snappod.confirmActiveOverlayFullscreen();
  }
});
window.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  void window.snappod.cancelOverlay();
});
window.addEventListener('resize', draw);
