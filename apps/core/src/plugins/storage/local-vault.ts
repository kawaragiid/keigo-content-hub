import fs from 'node:fs/promises';
import path from 'node:path';
import type { StorageAdapter, StoragePutInput } from '@keigo/contracts';

export class LocalVaultStorage implements StorageAdapter {
  public readonly driver = 'local-vault';
  private readonly rootDir: string;

  constructor(vaultRootDir: string) {
    this.rootDir = path.resolve(vaultRootDir);
  }

  public resolveSafePath(pathOrKey: string): string {
    const candidate = path.isAbsolute(pathOrKey)
      ? path.resolve(pathOrKey)
      : path.resolve(this.rootDir, pathOrKey);
    const rootWithSep = this.rootDir.endsWith(path.sep) ? this.rootDir : this.rootDir + path.sep;
    if (candidate !== this.rootDir && !candidate.startsWith(rootWithSep)) {
      throw new Error(`Unsafe storage path outside vault root: ${pathOrKey}`);
    }
    return candidate;
  }

  async put(input: StoragePutInput): Promise<string> {
    const cleanRelative = input.relativePath.replace(/^[/\\]+/, '');
    const fullPath = this.resolveSafePath(cleanRelative);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, input.data);
    return cleanRelative.split(path.sep).join('/');
  }

  async get(pathOrKey: string): Promise<Buffer> {
    const fullPath = this.resolveSafePath(pathOrKey);
    return fs.readFile(fullPath);
  }

  async exists(pathOrKey: string): Promise<boolean> {
    try {
      const fullPath = this.resolveSafePath(pathOrKey);
      await fs.access(fullPath);
      return true;
    } catch {
      return false;
    }
  }

  async remove(pathOrKey: string): Promise<void> {
    const fullPath = this.resolveSafePath(pathOrKey);
    await fs.rm(fullPath, { force: true });
  }

  async getDiskUsageBytes(): Promise<number> {
    const walk = async (dir: string): Promise<number> => {
      let total = 0;
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return 0;
      }
      for (const entry of entries) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          total += await walk(p);
        } else if (entry.isFile()) {
          const st = await fs.stat(p);
          total += st.size;
        }
      }
      return total;
    };
    return walk(this.rootDir);
  }
}
