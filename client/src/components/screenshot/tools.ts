import { ArrowUpRight, Circle, Crop, EyeOff, MousePointer2, Square, Type, type LucideIcon } from 'lucide-react';
import type { AnnotationType } from '../../types';
import type { Tool } from '../../lib/editorState';
import type { StyleDefaults } from '../../lib/geometry';

type ToolDef = { id: Tool; label: string; shortcut: string; icon: LucideIcon; hint: string };

/** Every tool in the rail, in order. Annotation types use the label of the tool that draws them. */
export const TOOLS: ToolDef[] = [
  { id: 'select', label: 'Select & move', shortcut: 'v', icon: MousePointer2, hint: '' },
  { id: 'rect', label: 'Rectangle', shortcut: 'r', icon: Square, hint: 'Drag on the screenshot to draw a rectangle' },
  { id: 'ellipse', label: 'Ellipse', shortcut: 'o', icon: Circle, hint: 'Drag on the screenshot to draw an ellipse' },
  { id: 'arrow', label: 'Arrow', shortcut: 'a', icon: ArrowUpRight, hint: 'Drag from the tail to the tip to draw an arrow' },
  { id: 'text', label: 'Text', shortcut: 't', icon: Type, hint: 'Click anywhere to place a text label' },
  { id: 'blur', label: 'Blur / redact', shortcut: 'b', icon: EyeOff, hint: 'Drag over sensitive information to pixelate it' },
  { id: 'crop', label: 'Crop', shortcut: 'c', icon: Crop, hint: 'Drag a rectangle to crop — drag its handles to fine-tune' },
];

export function toolDef(id: Tool): ToolDef {
  return TOOLS.find((tool) => tool.id === id)!;
}

/** The style controls offered for each kind of annotation, in order. */
export const STYLE_FIELDS: Record<AnnotationType, (keyof StyleDefaults)[]> = {
  rect: ['color', 'fill', 'strokeWidth'],
  ellipse: ['color', 'fill', 'strokeWidth'],
  arrow: ['color', 'strokeWidth'],
  text: ['color', 'fontSize'],
  blur: ['blurIntensity'],
};
