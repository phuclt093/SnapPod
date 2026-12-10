# SnapPod — Công cụ Chụp màn hình, Ghi chú ảnh & Quay video đa nền tảng

**SnapPod** là công cụ thay thế FastStone Capture (FSCapture) mã nguồn mở theo giấy phép **MIT** — miễn phí vĩnh viễn cho cá nhân, doanh nghiệp và cơ quan trên **Windows, Linux và macOS**.

## Tính năng nổi bật
- **Thanh công cụ nổi nhỏ gọn + Khay hệ thống:** Kéo đặt ở bất kỳ góc nào trên màn hình, thu gọn xuống khay khi không dùng.
- **Chụp màn hình đa chế độ:**
  - Chụp **vùng chọn** (`Ctrl+Shift+S`), **toàn màn hình** (`Ctrl+Shift+F`), **chọn cửa sổ đang mở**, **hẹn giờ chụp** (3–15 giây).
- **Trình chỉnh sửa & ghi chú ảnh mở ngay sau khi chụp:**
  - Mũi tên (`A`), khung chữ nhật (`R`), khoanh tròn (`O`), **đánh số bước `① ② ③`** (`N`), chèn chữ (`T`), bút đánh dấu Highlight (`H`), **làm mờ / che mật khẩu & thông tin nhạy cảm kiểu Mosaic** (`B`), vẽ tự do (`P`), cắt ảnh (`C`), hoàn tác/làm lại (`Ctrl+Z`/`Ctrl+Y`).
  - **Chép ảnh 1 bấm (`Ctrl+C`)** để dán thẳng vào Zalo, Teams, Email hoặc lưu PNG/JPG (`Ctrl+S`).
- **Quay video màn hình gửi khách hàng (`Ctrl+Shift+R`):**
  - Quay toàn màn hình, cửa sổ cụ thể, hoặc **kéo khoanh vùng quay tự do**.
  - Tùy chọn ghi âm **Microphone**, Tạm dừng/Tiếp tục, tự chuyển sang **MP4 (H.264)** nếu máy có FFmpeg (không có vẫn lưu video chuẩn ngay trong app).
- **Hút màu màn hình (`Ctrl+Shift+K`):** Kính lúp phóng to 8× soi từng pixel, bấm chuột trái chép ngay mã `#HEX` vào Clipboard.
- **Tự khởi động cùng máy** trên Windows, Linux và macOS.

## Cài đặt nhấp đúp
- **Windows:** `SnapPod-Setup-1.0.0.exe` (hoặc `SnapPod-Portable-1.0.0.exe`).
- **macOS:** `SnapPod-1.0.0-macOS.dmg` (Universal Intel + Apple Silicon).
- **Linux (Ubuntu / Mint / Debian):** `snappod_1.0.0_amd64.deb`.

## Tự build từ mã nguồn
```bash
npm install
npm run typecheck
npm run build
npm test

# Chạy thử ngay
npm start

# Đóng gói bộ cài nhấp đúp
npm run dist:linux   # -> release/snappod_1.0.0_amd64.deb
npm run dist:win     # -> release/SnapPod-Setup-1.0.0.exe
npm run dist:mac     # -> release/SnapPod-1.0.0-macOS.dmg
```

## Giấy phép
[MIT License](LICENSE) — Miễn phí sử dụng, chỉnh sửa và phân phối.
