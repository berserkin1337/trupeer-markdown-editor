import { randomBytes, randomUUID } from 'node:crypto';
import { closeSync, linkSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { HTTPException } from 'hono/http-exception';
import type { CreateDoc, Doc, DocSummary, ImageEdits, UpdateDoc } from './contract.js';
import { imageMeta, type OriginalImage, type StoredImage as ImageRow } from './image.js';
import { referencedImages } from './markdown.js';
import { createExportQueue } from './exports/queue.js';
import { renderExportMarkup } from './exports/markup.js';

export type SeedDocument = {
  title: string;
  // Rewrites the sample's Markdown with the IDs assigned to its image files.
  markdown: (upload: (image: OriginalImage) => string) => string;
};

const IMAGE_ID = /^img_[A-Za-z0-9_-]{22}$/;
const DELETING_PREFIX = '.deleting-';

function newId(prefix: 'doc' | 'img'): string {
  return `${prefix}_${randomBytes(16).toString('base64url')}`;
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

export function openStore(dataDirectory: string) {
  const uploads = join(dataDirectory, 'uploads');
  mkdirSync(uploads, { recursive: true });
  const db = new Database(join(dataDirectory, 'folio.sqlite'), { timeout: 5000 });
  const imagePath = (id: string) => join(uploads, id);

  try {
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.exec(`
      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        markdown TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS documents_updated ON documents(updated_at DESC);
      CREATE TABLE IF NOT EXISTS images (
        id TEXT PRIMARY KEY,
        doc_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
        filename TEXT NOT NULL,
        mime TEXT NOT NULL,
        width INTEGER NOT NULL CHECK(width > 0),
        height INTEGER NOT NULL CHECK(height > 0),
        annotations TEXT NOT NULL DEFAULT '[]',
        crop TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS images_document ON images(doc_id);
      CREATE TABLE IF NOT EXISTS initialization (key TEXT PRIMARY KEY);
    `);

    const listDocs = db.prepare<[], DocSummary>(`
      SELECT id, title, updated_at AS updatedAt FROM documents ORDER BY updated_at DESC, rowid DESC
    `);
    const getDoc = db.prepare<[string], Doc>(`
      SELECT id, title, markdown, created_at AS createdAt, updated_at AS updatedAt FROM documents WHERE id = ?
    `);
    const addDoc = db.prepare<Doc>(`
      INSERT INTO documents (id, title, markdown, created_at, updated_at)
      VALUES (@id, @title, @markdown, @createdAt, @updatedAt)
    `);
    const updateDoc = db.prepare<{ id: string; title: string | null; markdown: string; now: string }, Doc>(`
      UPDATE documents SET title = coalesce(@title, title), markdown = @markdown, updated_at = @now
      WHERE id = @id RETURNING id, title, markdown, created_at AS createdAt, updated_at AS updatedAt
    `);
    const deleteDoc = db.prepare<[string]>('DELETE FROM documents WHERE id = ?');
    const getImage = db.prepare<[string], ImageRow>(`
      SELECT id, filename, mime, width, height, annotations, crop FROM images WHERE id = ?
    `);
    const addImage = db.prepare<Pick<ImageRow, 'id' | 'filename' | 'mime' | 'width' | 'height'> & { now: string }>(`
      INSERT INTO images (id, filename, mime, width, height, created_at)
      VALUES (@id, @filename, @mime, @width, @height, @now)
    `);
    const updateImage = db.prepare<{ id: string; annotations: string; crop: string | null }, ImageRow>(`
      UPDATE images SET annotations = @annotations, crop = @crop WHERE id = @id
      RETURNING id, filename, mime, width, height, annotations, crop
    `);
    const associateImage = db.prepare<[string, string]>('UPDATE images SET doc_id = ? WHERE id = ? AND doc_id IS NULL');
    const deleteImage = db.prepare<[string]>('DELETE FROM images WHERE id = ?');
    const initialized = db.prepare("SELECT 1 FROM initialization WHERE key = 'samples'");
    const markInitialized = db.prepare("INSERT INTO initialization (key) VALUES ('samples')");
    const hasDocs = db.prepare('SELECT 1 FROM documents LIMIT 1');
    const exportQueue = createExportQueue(db, dataDirectory);

    // Both recovery and image writes hold the SQLite writer lock so another server cannot
    // mistake a file from a still-in-progress transaction for an orphan.
    db.transaction(() => {
      for (const file of readdirSync(uploads, { withFileTypes: true })) {
        if (!file.isFile()) continue;
        if (file.name.startsWith(DELETING_PREFIX)) {
          const id = file.name.slice(DELETING_PREFIX.length);
          if (!IMAGE_ID.test(id)) continue;
          if (getImage.get(id)) renameSync(imagePath(file.name), imagePath(id));
          else rmSync(imagePath(file.name), { force: true });
        } else if (IMAGE_ID.test(file.name) && !getImage.get(file.name)) {
          rmSync(imagePath(file.name), { force: true });
        }
      }
    }).immediate();

    function addDocument(input: CreateDoc, now: string): Doc {
      const doc: Doc = {
        id: newId('doc'), title: input.title ?? 'Untitled document', markdown: input.markdown ?? '',
        createdAt: now, updatedAt: now,
      };
      addDoc.run(doc);
      for (const id of referencedImages(doc.markdown)) associateImage.run(doc.id, id);
      return doc;
    }

    function insertImage(original: OriginalImage, createdFiles: string[]): ImageRow {
      const { bytes, ...metadata } = original;
      const id = newId('img');
      const row: ImageRow = { id, ...metadata, annotations: '[]', crop: null };
      addImage.run({ ...row, now: new Date().toISOString() });
      const path = imagePath(id);
      const descriptor = openSync(path, 'wx');
      createdFiles.push(path);
      try {
        writeFileSync(descriptor, bytes);
      } finally {
        closeSync(descriptor);
      }
      return row;
    }

    function transactWithNewFiles<T>(write: (createdFiles: string[]) => T): T {
      const createdFiles: string[] = [];
      try {
        return db.transaction(() => write(createdFiles)).immediate();
      } catch (error) {
        for (const path of createdFiles) {
          try {
            rmSync(path, { force: true });
          } catch (cleanupError) {
            console.error('Could not clean up a rolled-back image:', cleanupError);
          }
        }
        throw error;
      }
    }

    const moveAndDelete = db.transaction((id: string, stageFile: () => void) => {
      if (!getImage.get(id)) return false;
      stageFile();
      return deleteImage.run(id).changes > 0;
    });

    const snapshotForExport = db.transaction((docId: string, jobId: string) => {
      const doc = getDoc.get(docId);
      if (!doc) return undefined;
      const directory = exportQueue.folder(jobId);
      mkdirSync(directory);
      const images = Array.from(renderExportMarkup(doc.markdown).imageIds, (id) => {
        const image = getImage.get(id);
        if (!image) throw new HTTPException(409, { message: 'A screenshot in this document is missing.' });
        try {
          linkSync(imagePath(id), join(directory, id));
        } catch (error) {
          if (isMissingFile(error)) throw new HTTPException(409, { message: 'A screenshot original is missing.' });
          throw error;
        }
        return imageMeta(image);
      });
      return exportQueue.enqueue(jobId, { title: doc.title, markdown: doc.markdown, images });
    });

    return {
      exportQueue,
      createExport(docId: string) {
        const jobId = `exp_${randomUUID()}`;
        try {
          return snapshotForExport.immediate(docId, jobId);
        } catch (error) {
          rmSync(exportQueue.folder(jobId), { recursive: true, force: true });
          throw error;
        }
      },
      listDocs: () => listDocs.all(),
      getDoc: (id: string) => getDoc.get(id),
      createDoc: db.transaction((input: CreateDoc) => addDocument(input, new Date().toISOString())).immediate,
      updateDoc: db.transaction((id: string, input: UpdateDoc) => {
        const doc = updateDoc.get({ id, title: input.title ?? null, markdown: input.markdown, now: new Date().toISOString() });
        if (doc) {
          for (const image of referencedImages(doc.markdown)) associateImage.run(doc.id, image);
        }
        return doc;
      }).immediate,
      deleteDoc: (id: string) => deleteDoc.run(id).changes > 0,
      getImage: (id: string) => getImage.get(id),
      imagePath,
      createImage: (image: OriginalImage) => transactWithNewFiles((files) => insertImage(image, files)),
      updateImage: (id: string, edits: ImageEdits) => updateImage.get({
        id,
        annotations: JSON.stringify(edits.annotations),
        crop: edits.crop === null ? null : JSON.stringify(edits.crop),
      }),
      deleteImage(id: string): boolean {
        const path = imagePath(id);
        const stagedPath = imagePath(`${DELETING_PREFIX}${id}`);
        let staged = false;
        let deleted: boolean;
        try {
          deleted = moveAndDelete.immediate(id, () => {
            try {
              renameSync(path, stagedPath);
              staged = true;
            } catch (error) {
              if (!isMissingFile(error)) throw error;
            }
          });
        } catch (error) {
          if (staged) renameSync(stagedPath, path);
          throw error;
        }
        if (staged) {
          try {
            rmSync(stagedPath, { force: true });
          } catch (error) {
            console.error('Could not remove the staged file for a deleted image:', error);
          }
        }
        return deleted;
      },
      seedIfNeeded(load: () => SeedDocument[]): void {
        transactWithNewFiles((files) => {
          if (initialized.get()) return;
          if (!hasDocs.get()) {
            const samples = load();
            const now = Date.now();
            for (const [index, sample] of samples.entries()) {
              const markdown = sample.markdown((image) => insertImage(image, files).id);
              addDocument({ title: sample.title, markdown }, new Date(now - index).toISOString());
            }
          }
          markInitialized.run();
        });
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

export type Store = ReturnType<typeof openStore>;
