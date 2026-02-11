import fs from 'fs';
import path from 'path';
import { privacyConfig } from './config';

function ensureCacheDirectory(): void {
  if (!fs.existsSync(privacyConfig.cacheDirectory)) {
    fs.mkdirSync(privacyConfig.cacheDirectory, { recursive: true });
  }
}

function getCacheFilePath(walletAddress: string): string {
  const safeKey = Buffer.from(walletAddress)
    .toString('base64')
    .replace(/[/+=]/g, '_');
  return path.join(privacyConfig.cacheDirectory, `${safeKey}.json`);
}

export class SharedStorage {
  private cacheFile: string;
  private data: Map<string, string>;

  constructor(walletAddress: string) {
    ensureCacheDirectory();
    this.cacheFile = getCacheFilePath(walletAddress);
    this.data = this.loadFromDisk();
  }

  private loadFromDisk(): Map<string, string> {
    try {
      if (fs.existsSync(this.cacheFile)) {
        const content = fs.readFileSync(this.cacheFile, 'utf-8');
        const parsed = JSON.parse(content) as Record<string, string>;
        return new Map(Object.entries(parsed));
      }
    } catch {
      return new Map();
    }
    return new Map();
  }

  private saveToDisk(): void {
    try {
      const obj = Object.fromEntries(this.data);
      fs.writeFileSync(this.cacheFile, JSON.stringify(obj), 'utf-8');
    } catch {
      return;
    }
  }

  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.data.set(key, value);
    this.saveToDisk();
  }

  removeItem(key: string): void {
    this.data.delete(key);
    this.saveToDisk();
  }

  clear(): void {
    this.data.clear();
    try {
      if (fs.existsSync(this.cacheFile)) {
        fs.unlinkSync(this.cacheFile);
      }
    } catch {
      return;
    }
  }

  static clearWallet(walletAddress: string): void {
    const cacheFile = getCacheFilePath(walletAddress);
    try {
      if (fs.existsSync(cacheFile)) {
        fs.unlinkSync(cacheFile);
      }
    } catch {
      return;
    }
  }

  static clearAll(): void {
    try {
      if (fs.existsSync(privacyConfig.cacheDirectory)) {
        const files = fs.readdirSync(privacyConfig.cacheDirectory);
        for (const file of files) {
          fs.unlinkSync(path.join(privacyConfig.cacheDirectory, file));
        }
      }
    } catch {
      return;
    }
  }
}
