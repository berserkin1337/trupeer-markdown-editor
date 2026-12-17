import { imageSize } from 'image-size';
import { badRequest, type Annotation, type Crop, type ImageMeta, type ImageUpload } from './contract.js';

export type OriginalImage = Omit<ImageUpload, 'id' | 'url'> & { bytes: Uint8Array };
export type StoredImage = Omit<ImageUpload, 'url'> & { annotations: string; crop: string | null };

export function uploadResponse({ id, width, height, filename, mime }: StoredImage): ImageUpload {
  return { id, url: `/api/images/${id}/file`, width, height, filename, mime };
}

export function imageMeta(image: StoredImage): ImageMeta {
  return {
    ...uploadResponse(image),
    annotations: JSON.parse(image.annotations) as Annotation[],
    crop: image.crop === null ? null : JSON.parse(image.crop) as Crop,
  };
}

const MIME_BY_FORMAT: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

export function readOriginalImage(bytes: Uint8Array, originalName: string): OriginalImage {
  let size: ReturnType<typeof imageSize>;
  try {
    size = imageSize(bytes);
  } catch {
    badRequest('The file could not be read as an image.');
  }
  const mime = size.type && MIME_BY_FORMAT[size.type];
  if (!mime) badRequest('Use a PNG, JPG, WebP, or GIF image.');

  const rotated = Boolean(size.orientation && size.orientation >= 5 && size.orientation <= 8);
  const width = rotated ? size.height : size.width;
  const height = rotated ? size.width : size.height;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || !width || !height || width < 0 || height < 0) {
    badRequest('The image has invalid dimensions.');
  }
  const name = originalName.split(/[/\\]/).at(-1)?.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return { bytes, filename: name || `screenshot.${size.type}`, mime, width, height };
}
