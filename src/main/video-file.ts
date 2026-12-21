import * as fs from 'node:fs/promises';

/** A .part file is kept if capture is interrupted. The recorder awaits each write. */
export class VideoFile {
  private started = false;
  constructor(private readonly destination: string) {}

  async append(data: ArrayBuffer): Promise<void> {
    await fs.writeFile(this.destination + '.part', new Uint8Array(data), {
      flag: this.started ? 'a' : 'wx',
    });
    this.started = true;
  }

  async finish(): Promise<string> {
    if (!this.started) throw new Error('Không có dữ liệu video');
    await fs.rename(this.destination + '.part', this.destination);
    return this.destination;
  }
}
