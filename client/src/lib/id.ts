const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** URL-safe random id, nanoid-style (21 chars ≈ 126 bits of entropy). */
export function newId(size = 21): string {
  const bytes = new Uint8Array(size);
  crypto.getRandomValues(bytes);
  let id = '';
  for (let i = 0; i < size; i += 1) {
    id += ALPHABET[bytes[i]! % ALPHABET.length];
  }
  return id;
}

export function newDocId(): string {
  return newId(16);
}

export function newImageId(): string {
  return newId(16);
}

export function newAnnotationId(): string {
  return newId(10);
}
