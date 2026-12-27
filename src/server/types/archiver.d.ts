declare module 'archiver' {
  import type { Transform } from 'node:stream';

  export class ZipArchive extends Transform {
    constructor(options?: { zlib?: { level?: number } });
    directory(dirPath: string, destPath: string): void;
    file(filePath: string, data: { name: string }): void;
    finalize(): Promise<void>;
    on(event: 'error', listener: (error: Error) => void): this;
  }
}
