import { clampRect, normalizeRect, rgbToHex } from '../shared/annotations';
import type { OverlayPayload } from '../shared/types';

declare global {
  interface Window {
    snappod: typeof import('../main/preload').api;
  }
}

const cv = document.getElementById('ov') as HTMLCanvasElement;
const ctx = cv.getContext('2d')!;
const banner = document.getElementById('banner') as HTMLDivElement;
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
let x0 = 0;
let y0 = 0;
let x1 = 0;
let y1 = 0;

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

  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  ctx.fillRect(0, 0, w, h);

  if (dragging) {
    const r = normalizeRect(x0, y0, x1, y1);
    if (r.w > 2 && r.h > 2) {
      // Vẽ lại vùng chọn sáng rõ nguyên bản
      const sx = srcCanvas.width / w;
      const sy = srcCanvas.height / h;
      ctx.drawImage(bgImg, r.x * sx, r.y * sy, r.w * sx, r.h * sy, r.x, r.y, r.w, r.h);

      ctx.strokeStyle = payload?.mode === 'record-region' ? '#ef4444' : '#38bdf8';
      ctx.lineWidth = 2;
      ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w, r.h);

      dim.style.display = 'block';
      dim.textContent = `${Math.round(r.w * sx)} × ${Math.round(r.h * sy)} px`;
      dim.style.left = `${Math.min(w - 130, Math.max(8, r.x))}px`;
      dim.style.top = `${r.y > 32 ? r.y - 28 : r.y + 8}px`;
    }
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
  loupeCtx.strokeStyle = 'rgba(255,255,255,0.28)';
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
  if (p.mode === 'color-picker') {
    banner.textContent = 'Di chuột soi màu · Bấm chuột trái để chép mã #HEX · Esc để hủy';
  } else if (p.mode === 'record-region') {
    banner.textContent = 'Kéo chuột khoanh vùng cần QUAY VIDEO · Esc để hủy';
  } else {
    banner.textContent = 'Kéo chuột chọn vùng cần CHỤP ẢNH · Esc để hủy';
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

cv.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || !payload || !bgImg) return;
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
  if (payload.mode === 'color-picker') {
    updateColorLoupe(e.clientX, e.clientY);
    return;
  }
  if (!dragging) return;
  x1 = e.clientX;
  y1 = e.clientY;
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
    void window.snappod.finishOverlayRecordRegion(r, payload.sourceId, window.innerWidth, window.innerHeight);
    return;
  }

  const out = document.createElement('canvas');
  out.width = Math.max(1, phys.w);
  out.height = Math.max(1, phys.h);
  out.getContext('2d')!.drawImage(srcCanvas, phys.x, phys.y, phys.w, phys.h, 0, 0, out.width, out.height);
  void window.snappod.finishOverlayRegion(phys, out.toDataURL('image/png'));
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    void window.snappod.cancelOverlay();
  }
});
window.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  void window.snappod.cancelOverlay();
});
window.addEventListener('resize', draw);
