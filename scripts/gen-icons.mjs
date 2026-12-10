// Tạo icon PNG sắc nét (512x512 cho app và 32x32 cho tray) bằng Node.js thuần + zlib (0 dependency ngoài)
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const body = Buffer.concat([t, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function drawSnapPodIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const setPx = (x, y, r, g, b, a) => {
    if (x < 0 || y < 0 || x >= size || y >= size || a <= 0) return;
    const i = (y * size + x) * 4;
    const alpha = a / 255;
    const inv = 1 - alpha;
    rgba[i] = Math.round(r * alpha + rgba[i] * inv);
    rgba[i + 1] = Math.round(g * alpha + rgba[i + 1] * inv);
    rgba[i + 2] = Math.round(b * alpha + rgba[i + 2] * inv);
    rgba[i + 3] = Math.min(255, Math.round(a + rgba[i + 3] * inv));
  };

  const pad = size * 0.06;
  const rad = size * 0.22;
  const cx = size / 2;
  const cy = size / 2;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Nền bo góc gradient xanh dương đậm -> xanh ngọc
      const dx = Math.max(pad + rad - x, 0, x - (size - pad - rad));
      const dy = Math.max(pad + rad - y, 0, y - (size - pad - rad));
      const dist = Math.hypot(dx, dy);
      if (dist <= rad + 0.8) {
        const cov = dist <= rad - 0.8 ? 1 : Math.max(0, Math.min(1, (rad + 0.8 - dist) / 1.6));
        const t = (x + y) / (2 * size);
        const r = Math.round(14 + t * 24);
        const g = Math.round(116 + t * 65);
        const b = Math.round(220 - t * 30);
        setPx(x, y, r, g, b, Math.round(255 * cov));
      }

      // 4 góc ngắm (viewfinder) màu trắng
      const margin = size * 0.22;
      const arm = size * 0.14;
      const thick = Math.max(2, size * 0.055);
      const inLeft = x >= margin && x <= margin + thick;
      const inRight = x >= size - margin - thick && x <= size - margin;
      const inTop = y >= margin && y <= margin + thick;
      const inBottom = y >= size - margin - thick && y <= size - margin;
      const nearTop = y >= margin && y <= margin + arm;
      const nearBottom = y >= size - margin - arm && y <= size - margin;
      const nearLeft = x >= margin && x <= margin + arm;
      const nearRight = x >= size - margin - arm && x <= size - margin;
      if ((inLeft && (nearTop || nearBottom)) || (inRight && (nearTop || nearBottom)) ||
          (inTop && (nearLeft || nearRight)) || (inBottom && (nearLeft || nearRight))) {
        setPx(x, y, 255, 255, 255, 245);
      }

      // Ống kính trung tâm (vòng trắng + chấm đỏ quay phim)
      const dc = Math.hypot(x - cx, y - cy);
      const outerR = size * 0.17;
      const innerR = size * 0.115;
      const dotR = size * 0.075;
      if (dc <= outerR && dc >= innerR) {
        setPx(x, y, 255, 255, 255, 255);
      } else if (dc <= dotR) {
        setPx(x, y, 239, 68, 68, 255);
      }
    }
  }
  return encodePng(size, size, rgba);
}

const outDir = path.resolve(process.cwd(), 'build');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon.png'), drawSnapPodIcon(512));
fs.writeFileSync(path.join(outDir, 'tray.png'), drawSnapPodIcon(32));
console.log('Generated build/icon.png (512x512) and build/tray.png (32x32)');
