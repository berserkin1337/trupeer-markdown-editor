/** Image insertion: the toolbar picker, paste and drag-and-drop all funnel into `startUpload`. */
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type RefObject } from 'react';
import type { Editor as TiptapEditor } from '@tiptap/react';
import type { EditorProps as ViewProps, EditorView } from '@tiptap/pm/view';
import type { Slice } from '@tiptap/pm/model';
import * as api from '../../api';
import { errorMessage, type ImageUpload } from '../../types';
import { clearImagePosition, getImagePosition, trackImagePosition } from '../../extensions/imageUploadPositions';
import { toast } from '../../lib/toast';

export const ACCEPTED_IMAGES = 'image/png,image/jpeg,image/webp,image/gif';
const IMAGE_FILE_PATTERN = /\.(png|jpe?g|webp|gif)$/i;

function extractImageFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files: File[] = [];
  if (data.items && data.items.length > 0) {
    for (const item of Array.from(data.items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
  }
  if (files.length === 0 && data.files) {
    for (const file of Array.from(data.files)) {
      if (file.type.startsWith('image/')) files.push(file);
    }
  }
  return files;
}

function altFromFilename(filename: string): string {
  return filename
    .replace(/\.[^.]+$/, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

type Options = {
  editorRef: RefObject<TiptapEditor | null>;
  pendingUploadsRef: RefObject<Set<Promise<void>>>;
  /** True once the document is being deleted, when finished uploads must not be inserted. */
  isDiscarded: () => boolean;
};

export function useImageUploads({ editorRef, pendingUploadsRef, isDiscarded }: Options) {
  const [uploadingCount, setUploadingCount] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pickerPositionRef = useRef<symbol | null>(null);

  const uploadFiles = useCallback(async (files: File[], id: symbol): Promise<void> => {
    const images = files.filter((file) => file.type.startsWith('image/') || IMAGE_FILE_PATTERN.test(file.name));
    if (images.length === 0) {
      toast.error('Only image files (PNG, JPG, WebP, or GIF) can be inserted.');
      return;
    }
    setUploadingCount((count) => count + images.length);
    const uploaded: ImageUpload[] = [];
    let inserted = false;
    try {
      const results = await Promise.allSettled(images.map((file) => api.uploadImage(file)));
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          uploaded.push(result.value);
        } else {
          toast.error(`Couldn't upload “${images[index]?.name || 'image'}”: ${errorMessage(result.reason)}`);
        }
      });
      if (uploaded.length === 0) return;

      const instance = editorRef.current;
      if (!instance || instance.isDestroyed || isDiscarded()) return;
      const position = getImagePosition(instance.state, id);
      if (!position) return;
      const nodes = uploaded.map((image) => ({
        type: 'image',
        attrs: { src: `/api/images/${image.id}`, alt: altFromFilename(image.filename) },
      }));
      const before = instance.state.doc;
      inserted = instance.commands.insertContentAt(position, nodes, { updateSelection: false }) && instance.state.doc !== before;
      if (!inserted) toast.error('Could not insert the uploaded images.');
    } catch (error) {
      toast.error(`Could not insert the uploaded images: ${errorMessage(error)}`);
    } finally {
      if (!inserted) void Promise.allSettled(uploaded.map(({ id }) => api.deleteImage(id)));
      setUploadingCount((count) => Math.max(0, count - images.length));
    }
  }, [editorRef, isDiscarded]);

  const startUpload = useCallback((files: File[], id: symbol, view: EditorView) => {
    const task = uploadFiles(files, id).finally(() => {
      pendingUploadsRef.current.delete(task);
      clearImagePosition(view, id);
    });
    pendingUploadsRef.current.add(task);
  }, [pendingUploadsRef, uploadFiles]);

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const editor = editorRef.current;
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    const id = pickerPositionRef.current;
    pickerPositionRef.current = null;
    if (!id || !editor) return;
    if (files.length > 0) startUpload(files, id, editor.view);
    else clearImagePosition(editor.view, id);
  };

  const clearPickerPosition = useCallback(() => {
    const editor = editorRef.current;
    if (pickerPositionRef.current && editor) clearImagePosition(editor.view, pickerPositionRef.current);
    pickerPositionRef.current = null;
  }, [editorRef]);

  useEffect(() => {
    const input = fileInputRef.current;
    input?.addEventListener('cancel', clearPickerPosition);
    return () => input?.removeEventListener('cancel', clearPickerPosition);
  }, [clearPickerPosition]);

  const pickImages = () => {
    const editor = editorRef.current;
    if (!editor || !fileInputRef.current) return;
    clearPickerPosition();
    const { from, to } = editor.state.selection;
    pickerPositionRef.current = trackImagePosition(editor.view, { from, to });
    fileInputRef.current.click();
  };

  const viewProps: ViewProps = {
    handlePaste: (view: EditorView, event: ClipboardEvent): boolean => {
      const files = extractImageFiles(event.clipboardData);
      if (files.length === 0) return false;
      event.preventDefault();
      const from = view.state.selection.from;
      startUpload(files, trackImagePosition(view, { from, to: from }), view);
      return true;
    },
    handleDrop: (view: EditorView, event: DragEvent, _slice: Slice, moved: boolean): boolean => {
      if (moved) return false;
      const files = extractImageFiles(event.dataTransfer);
      if (files.length === 0) return false;
      event.preventDefault();
      const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
      const position = coords ? coords.pos : view.state.selection.from;
      startUpload(files, trackImagePosition(view, { from: position, to: position }), view);
      return true;
    },
    handleDOMEvents: {
      dragover: (_view: EditorView, event: DragEvent): boolean => {
        if (event.dataTransfer && Array.from(event.dataTransfer.types).includes('Files')) {
          event.preventDefault();
        }
        return false;
      },
    },
  };

  return { uploadingCount, fileInputRef, handleFileInputChange, pickImages, viewProps };
}
