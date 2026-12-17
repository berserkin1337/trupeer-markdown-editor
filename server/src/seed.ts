import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import type { SeedDocument } from './db.js';
import { readOriginalImage } from './image.js';

const SAMPLE_IMAGE = /(!\[(?:\\.|[^\]\\\r\n])*\]\(\s*)(<?)((?:\.\/)?images\/[^<>\s)]+)(>?)/g;

function sampleTitle(folder: string): string {
  return basename(folder).replace(/^\d+-/, '').split('-')
    .map((word) => word === 'sso' ? 'SSO' : word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export function readSamples(directory: string): SeedDocument[] {
  const samples = readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name === 'document.md')
    .map((entry) => entry.parentPath)
    .sort();

  return samples.map((folder) => ({
    title: sampleTitle(folder),
    markdown(upload) {
      const markdown = readFileSync(join(folder, 'document.md'), 'utf8');
      const uploaded = new Map<string, string>();
      return markdown.replace(SAMPLE_IMAGE, (_match, prefix: string, open: string, src: string, close: string) => {
        const imagesRoot = realpathSync(join(folder, 'images'));
        const path = realpathSync(resolve(folder, decodeURIComponent(src)));
        if (!path.startsWith(imagesRoot + sep)) throw new Error(`Sample image is outside its images folder: ${src}`);
        let id = uploaded.get(path);
        if (!id) {
          id = upload(readOriginalImage(readFileSync(path), basename(path)));
          uploaded.set(path, id);
        }
        return `${prefix}${open}/api/images/${id}${close}`;
      });
    },
  }));
}
