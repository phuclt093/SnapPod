import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { app, BrowserWindow, dialog, Notification, shell } from 'electron';
import {
  compareVersions,
  formatBytes,
  selectSnapPodAsset,
  type GithubReleaseAssetRaw,
  type ReleaseCheckResult,
  type UpdaterState,
} from '../shared/updater-utils';

export const SNAPPOD_UPDATE_REPO = process.env.SNAPPOD_UPDATE_REPO || 'phuclt093/SnapPod';
export const SNAPPOD_DOWNLOAD_PAGE = 'https://snappod.pages.dev/download.html';
export const SNAPPOD_UPDATE_FEED = process.env.SNAPPOD_UPDATE_FEED || 'https://snappod.pages.dev/update.json';
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

interface UpdateMeta {
  lastUpdateCheckAt?: number;
  skippedVersion?: string;
}

interface GithubReleasePayload {
  tag_name?: string;
  html_url?: string;
  body?: string;
  published_at?: string;
  assets?: GithubReleaseAssetRaw[];
}

function metaFilePath(): string {
  return path.join(app.getPath('userData'), 'updater-meta.json');
}

function readMeta(): UpdateMeta {
  try {
    return JSON.parse(fs.readFileSync(metaFilePath(), 'utf-8')) as UpdateMeta;
  } catch {
    return {};
  }
}

async function writeMeta(patch: UpdateMeta): Promise<void> {
  try {
    const file = metaFilePath();
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const prev = readMeta();
    await fsp.writeFile(file, JSON.stringify({ ...prev, ...patch }, null, 2), 'utf-8');
  } catch {
    // ignore metadata write errors
  }
}

function summarizeNotes(body: string | undefined, maxLen = 460): string {
  const cleaned = String(body || '')
    .replace(/\r\n/g, '\n')
    .replace(/^#+\s*/gm, '')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen).trim()}…` : cleaned;
}

function commandExists(cmd: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile('which', [cmd], (err, stdout) => {
      resolve(!err && Boolean(String(stdout || '').trim()));
    });
  });
}

function runCommandAsync(cmd: string, args: string[]): Promise<{ ok: boolean; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { maxBuffer: 4 * 1024 * 1024 }, (err, _stdout, stderr) => {
      resolve({ ok: !err, stderr: String(stderr || '') });
    });
  });
}

function releaseFromPayload(data: GithubReleasePayload & { version?: string; notes?: string; url?: string; publishedAt?: string }, currentVersion: string): ReleaseCheckResult {
  const tagName = String(data.tag_name || data.version || '').trim();
  const latestVersion = tagName.replace(/^v/i, '');
  if (!latestVersion) {
    throw new Error('Không đọc được phiên bản phát hành mới nhất.');
  }
  const preferPortable = Boolean(process.env.PORTABLE_EXECUTABLE_FILE);
  const asset = selectSnapPodAsset(data.assets, process.platform, process.arch, preferPortable);
  return {
    currentVersion,
    latestVersion,
    tagName: tagName.startsWith('v') ? tagName : `v${latestVersion}`,
    updateAvailable: compareVersions(latestVersion, currentVersion) > 0,
    releaseUrl: data.html_url || data.url || SNAPPOD_DOWNLOAD_PAGE,
    releaseNotes: summarizeNotes(data.body || data.notes),
    publishedAt: data.published_at || data.publishedAt || '',
    asset,
  };
}

async function fetchLatestSnapPodRelease(currentVersion: string): Promise<ReleaseCheckResult> {
  const ua = `SnapPod/${currentVersion}`;
  const errors: string[] = [];
  try {
    const apiUrl = `https://api.github.com/repos/${SNAPPOD_UPDATE_REPO}/releases/latest`;
    const res = await fetch(apiUrl, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': ua,
      },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
    return releaseFromPayload((await res.json()) as GithubReleasePayload, currentVersion);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }
  try {
    const res = await fetch(SNAPPOD_UPDATE_FEED, {
      headers: { Accept: 'application/json', 'User-Agent': ua },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) throw new Error(`Update feed HTTP ${res.status}`);
    return releaseFromPayload((await res.json()) as GithubReleasePayload, currentVersion);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }
  throw new Error(errors.join(' | '));
}

async function downloadAsset(
  release: ReleaseCheckResult,
  onProgress: (info: { percent: number; received: number; total: number }) => void,
): Promise<string> {
  if (!release.asset) {
    throw new Error('Không có tệp cài đặt phù hợp cho hệ điều hành hiện tại.');
  }
  const safeName = path.basename(release.asset.name).replace(/[^a-zA-Z0-9._-]/g, '_');
  const destDir = path.join(os.tmpdir(), 'snappod-updates');
  await fsp.mkdir(destDir, { recursive: true });
  const destPath = path.join(destDir, safeName);
  const partPath = `${destPath}.part`;

  const res = await fetch(release.asset.downloadUrl, {
    headers: { 'User-Agent': 'SnapPod-Updater' },
    redirect: 'follow',
    signal: AbortSignal.timeout(10 * 60 * 1000),
  });
  if (!res.ok || !res.body) {
    throw new Error(`Tải bản cập nhật thất bại (HTTP ${res.status})`);
  }

  const total = Number(res.headers.get('content-length')) || release.asset.size || 0;
  let received = 0;

  const reader = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream);
  reader.on('data', (chunk: Buffer) => {
    received += chunk.length;
    const percent = total > 0 ? Math.min(1, received / total) : -1;
    onProgress({ percent, received, total });
  });

  await pipeline(reader, fs.createWriteStream(partPath));
  const st = await fsp.stat(partPath);
  if (st.size <= 0 || (total > 0 && st.size < total * 0.95)) {
    await fsp.rm(partPath, { force: true }).catch(() => {});
    throw new Error('Tệp tải về bị thiếu dung lượng. Vui lòng thử lại.');
  }
  await fsp.rename(partPath, destPath);
  return destPath;
}

export interface SnapPodUpdaterOptions {
  getIconPath: () => string;
  getParentWindow: () => BrowserWindow | null;
  onStateChanged: (state: UpdaterState) => void;
  onBeforeQuitForInstall: () => void;
}

export function createSnapPodUpdater(opts: SnapPodUpdaterOptions) {
  let state: UpdaterState = {
    status: 'idle',
    currentVersion: app.getVersion(),
    latestVersion: app.getVersion(),
    updateAvailable: false,
    progress: 0,
    message: `Phiên bản hiện tại: v${app.getVersion()}`,
    release: null,
  };
  let busy = false;

  const emit = () => {
    opts.onStateChanged({ ...state });
  };

  async function installUpdate(release = state.release): Promise<{ ok: boolean; message?: string }> {
    if (!release) {
      return { ok: false, message: 'Chưa có thông tin bản cập nhật.' };
    }
    if (!release.asset) {
      await shell.openExternal(release.releaseUrl || SNAPPOD_DOWNLOAD_PAGE);
      return { ok: true };
    }

    busy = true;
    state = {
      ...state,
      status: 'downloading',
      progress: 0,
      message: `Đang tải SnapPod v${release.latestVersion} (${formatBytes(release.asset.size)})…`,
    };
    emit();

    let downloadedPath = '';
    try {
      downloadedPath = await downloadAsset(release, ({ percent, received, total }) => {
        const clamped = percent >= 0 ? Math.max(0.02, Math.min(0.99, percent)) : 0.5;
        state = {
          ...state,
          status: 'downloading',
          progress: clamped,
          message:
            total > 0
              ? `Đang tải v${release.latestVersion}: ${Math.round(clamped * 100)}% (${formatBytes(received)} / ${formatBytes(total)})`
              : `Đang tải v${release.latestVersion}: ${formatBytes(received)}`,
        };
        emit();
      });
    } catch (err) {
      busy = false;
      const msg = err instanceof Error ? err.message : String(err);
      state = { ...state, status: 'error', progress: 0, message: `Lỗi tải: ${msg}` };
      emit();
      const parent = opts.getParentWindow();
      const r = await (parent
        ? dialog.showMessageBox(parent, {
            type: 'warning',
            title: 'Tải cập nhật SnapPod thất bại',
            message: `Không tải được SnapPod v${release.latestVersion}.`,
            detail: `${msg}\n\nBạn có thể mở trang tải để tải trực tiếp.`,
            buttons: ['Mở trang tải về', 'Đóng'],
            defaultId: 0,
            cancelId: 1,
          })
        : dialog.showMessageBox({
            type: 'warning',
            title: 'Tải cập nhật SnapPod thất bại',
            message: `Không tải được SnapPod v${release.latestVersion}.`,
            detail: `${msg}\n\nBạn có thể mở trang tải để tải trực tiếp.`,
            buttons: ['Mở trang tải về', 'Đóng'],
            defaultId: 0,
            cancelId: 1,
          }));
      if (r.response === 0) await shell.openExternal(SNAPPOD_DOWNLOAD_PAGE);
      return { ok: false, message: msg };
    }

    state = {
      ...state,
      status: 'installing',
      progress: 1,
      message: `Đang cài đặt SnapPod v${release.latestVersion}…`,
    };
    emit();

    try {
      if (process.platform === 'win32') {
        const child = spawn(downloadedPath, [], { detached: true, stdio: 'ignore' });
        child.unref();
        opts.onBeforeQuitForInstall();
        app.quit();
        return { ok: true };
      }

      if (process.platform === 'linux' && downloadedPath.toLowerCase().endsWith('.deb')) {
        if (await commandExists('pkexec')) {
          const res = await runCommandAsync('pkexec', ['apt-get', 'install', '-y', downloadedPath]);
          if (res.ok) {
            await dialog.showMessageBox({
              type: 'info',
              title: 'Đã cập nhật SnapPod',
              message: `Cài đặt thành công SnapPod v${release.latestVersion}!`,
              detail: 'SnapPod sẽ tự khởi động lại ngay bây giờ.',
              buttons: ['Khởi động lại ngay'],
              defaultId: 0,
            });
            opts.onBeforeQuitForInstall();
            app.relaunch();
            app.quit();
            return { ok: true };
          }
        }
        const openErr = await shell.openPath(downloadedPath);
        if (openErr) shell.showItemInFolder(downloadedPath);
        busy = false;
        state = {
          ...state,
          status: 'available',
          progress: 0,
          message: `Đã tải gói .deb tại ${downloadedPath}. Hãy bấm Install để hoàn tất.`,
        };
        emit();
        return { ok: true };
      }

      const openErr = await shell.openPath(downloadedPath);
      if (openErr) shell.showItemInFolder(downloadedPath);
      busy = false;
      state = {
        ...state,
        status: 'available',
        progress: 0,
        message: `Đã tải bản cài đặt v${release.latestVersion}.`,
      };
      emit();
      return { ok: true };
    } catch (err) {
      busy = false;
      const msg = err instanceof Error ? err.message : String(err);
      state = { ...state, status: 'error', progress: 0, message: msg };
      emit();
      return { ok: false, message: msg };
    }
  }

  async function promptInstallDialog(release: ReleaseCheckResult, interactive: boolean): Promise<void> {
    const sizeInfo = release.asset?.size ? ` (${formatBytes(release.asset.size)})` : '';
    const notes = release.releaseNotes ? `\n\nGhi chú phiên bản:\n${release.releaseNotes}` : '';
    const buttons = interactive
      ? [`Tải & Cập nhật ngay${sizeInfo}`, 'Mở trang tải về', 'Để sau']
      : [`Tải & Cập nhật ngay${sizeInfo}`, 'Bỏ qua bản này', 'Để sau'];

    const parent = opts.getParentWindow();
    const boxOpts: Electron.MessageBoxOptions = {
      type: 'info',
      title: 'Có bản cập nhật SnapPod mới',
      message: `SnapPod v${release.latestVersion} đã sẵn sàng!`,
      detail: `Phiên bản hiện tại: v${release.currentVersion}\nPhiên bản mới: v${release.latestVersion}${notes}`,
      buttons,
      defaultId: 0,
      cancelId: 2,
    };
    const res = await (parent ? dialog.showMessageBox(parent, boxOpts) : dialog.showMessageBox(boxOpts));
    if (res.response === 0) {
      await installUpdate(release);
    } else if (res.response === 1) {
      if (interactive) {
        await shell.openExternal(release.releaseUrl || SNAPPOD_DOWNLOAD_PAGE);
      } else {
        await writeMeta({ skippedVersion: release.latestVersion });
      }
    }
  }

  async function checkForUpdates(interactive = false): Promise<UpdaterState> {
    if (busy) return { ...state };
    const currentVersion = app.getVersion();
    if (!interactive) {
      const meta = readMeta();
      if (Date.now() - (meta.lastUpdateCheckAt || 0) < CHECK_INTERVAL_MS) {
        return { ...state };
      }
    }

    busy = true;
    state = {
      ...state,
      status: 'checking',
      currentVersion,
      message: 'Đang kiểm tra bản cập nhật…',
    };
    emit();

    try {
      const release = await fetchLatestSnapPodRelease(currentVersion);
      await writeMeta({ lastUpdateCheckAt: Date.now() });
      busy = false;

      if (!release.updateAvailable) {
        state = {
          status: 'up-to-date',
          currentVersion,
          latestVersion: release.latestVersion,
          updateAvailable: false,
          progress: 0,
          message: `Đã là bản mới nhất (v${currentVersion})`,
          release,
        };
        emit();
        if (interactive) {
          const parent = opts.getParentWindow();
          const boxOpts: Electron.MessageBoxOptions = {
            type: 'info',
            title: 'Kiểm tra cập nhật SnapPod',
            message: `SnapPod đã là phiên bản mới nhất (v${currentVersion}).`,
            detail: 'Chưa có bản phát hành nào mới hơn.',
            buttons: ['Đóng'],
          };
          await (parent ? dialog.showMessageBox(parent, boxOpts) : dialog.showMessageBox(boxOpts));
        }
        return { ...state };
      }

      state = {
        status: 'available',
        currentVersion,
        latestVersion: release.latestVersion,
        updateAvailable: true,
        progress: 0,
        message: `Đã có bản mới v${release.latestVersion} (hiện tại v${currentVersion})`,
        release,
      };
      emit();

      if (interactive) {
        await promptInstallDialog(release, true);
      } else {
        const meta = readMeta();
        if (meta.skippedVersion !== release.latestVersion) {
          try {
            if (Notification.isSupported()) {
              const n = new Notification({
                title: `SnapPod v${release.latestVersion} đã sẵn sàng`,
                body: 'Bấm để tải và cập nhật tự động ngay bây giờ.',
                icon: opts.getIconPath(),
              });
              n.on('click', () => {
                void promptInstallDialog(release, false);
              });
              n.show();
            }
          } catch {
            // ignore notification errors
          }
        }
      }
      return { ...state };
    } catch (err) {
      busy = false;
      const msg = err instanceof Error ? err.message : String(err);
      state = {
        ...state,
        status: 'error',
        progress: 0,
        message: `Không kiểm tra được cập nhật (${msg})`,
      };
      emit();
      if (interactive) {
        const parent = opts.getParentWindow();
        const boxOpts: Electron.MessageBoxOptions = {
          type: 'warning',
          title: 'Không kiểm tra được cập nhật',
          message: 'Không kết nối được máy chủ cập nhật SnapPod.',
          detail: `${msg}\n\nBạn có thể mở trang tải để kiểm tra thủ công.`,
          buttons: ['Mở trang tải về', 'Đóng'],
          defaultId: 0,
          cancelId: 1,
        };
        const r = await (parent ? dialog.showMessageBox(parent, boxOpts) : dialog.showMessageBox(boxOpts));
        if (r.response === 0) await shell.openExternal(SNAPPOD_DOWNLOAD_PAGE);
      }
      return { ...state };
    }
  }

  return {
    getState: (): UpdaterState => ({ ...state }),
    checkForUpdates,
    installUpdate: () => installUpdate(state.release),
    scheduleBackgroundCheck: (delayMs = 10_000) => {
      if (process.env.SNAPPOD_DISABLE_AUTO_UPDATE === '1') return;
      const t = setTimeout(() => {
        void checkForUpdates(false);
      }, delayMs);
      t.unref?.();
    },
  };
}
