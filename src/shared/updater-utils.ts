export interface ReleaseAssetInfo {
  name: string;
  size: number;
  downloadUrl: string;
}

export interface ReleaseCheckResult {
  currentVersion: string;
  latestVersion: string;
  tagName: string;
  updateAvailable: boolean;
  releaseUrl: string;
  releaseNotes: string;
  publishedAt: string;
  asset: ReleaseAssetInfo | null;
}

export type UpdaterStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'up-to-date'
  | 'downloading'
  | 'installing'
  | 'error';

export interface UpdaterState {
  status: UpdaterStatus;
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  progress: number;
  message: string;
  release: ReleaseCheckResult | null;
}

export interface GithubReleaseAssetRaw {
  name?: string;
  size?: number;
  browser_download_url?: string;
}

export function normalizeVersion(raw: string): { major: number; minor: number; patch: number; pre: string } {
  const cleaned = String(raw || '').trim().replace(/^v/i, '').split('+')[0];
  const [core, pre = ''] = cleaned.split('-', 2);
  const parts = core.split('.').map((n) => {
    const parsed = Number.parseInt(n, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  });
  while (parts.length < 3) parts.push(0);
  return { major: parts[0], minor: parts[1], patch: parts[2], pre };
}

/** Trả về 1 nếu a > b, -1 nếu a < b, 0 nếu bằng nhau */
export function compareVersions(a: string, b: string): number {
  const va = normalizeVersion(a);
  const vb = normalizeVersion(b);
  if (va.major !== vb.major) return va.major > vb.major ? 1 : -1;
  if (va.minor !== vb.minor) return va.minor > vb.minor ? 1 : -1;
  if (va.patch !== vb.patch) return va.patch > vb.patch ? 1 : -1;
  if (va.pre === vb.pre) return 0;
  if (!va.pre) return 1;
  if (!vb.pre) return -1;
  return va.pre > vb.pre ? 1 : -1;
}

export function selectSnapPodAsset(
  assets: GithubReleaseAssetRaw[] | undefined,
  platform: NodeJS.Platform,
  arch: string,
  preferPortable = false,
): ReleaseAssetInfo | null {
  const list = Array.isArray(assets) ? assets : [];
  const pick = (pred: (lowerName: string) => boolean): ReleaseAssetInfo | null => {
    const found = list.find(
      (a) => a && typeof a.name === 'string' && typeof a.browser_download_url === 'string' && pred(a.name.toLowerCase()),
    );
    if (!found || !found.name || !found.browser_download_url) return null;
    return {
      name: found.name,
      size: Number(found.size) || 0,
      downloadUrl: found.browser_download_url,
    };
  };

  if (platform === 'win32') {
    if (preferPortable) {
      return (
        pick((n) => n.endsWith('.exe') && n.includes('portable')) ||
        pick((n) => n.endsWith('.exe') && n.includes('setup')) ||
        pick((n) => n.endsWith('.exe') && !n.includes('blockmap'))
      );
    }
    return (
      pick((n) => n.endsWith('.exe') && n.includes('setup')) ||
      pick((n) => n.endsWith('.exe') && n.includes('portable')) ||
      pick((n) => n.endsWith('.exe') && !n.includes('blockmap'))
    );
  }

  if (platform === 'linux') {
    const debArch = arch === 'arm64' ? 'arm64' : 'amd64';
    return (
      pick((n) => n.endsWith('.deb') && n.includes(debArch)) ||
      pick((n) => n.endsWith('.deb')) ||
      pick((n) => n.endsWith('.appimage'))
    );
  }

  if (platform === 'darwin') {
    return pick((n) => n.endsWith('.dmg')) || pick((n) => n.endsWith('.zip'));
  }

  return null;
}

export function formatBytes(bytes: number): string {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}
