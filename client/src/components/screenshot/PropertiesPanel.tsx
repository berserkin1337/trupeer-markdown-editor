/** The right-hand panel: styles of the selection or the active tool, crop details and shortcuts. */
import type { CSSProperties, ReactNode } from 'react';
import { Pencil, RotateCcw, Trash2 } from 'lucide-react';
import type { Annotation, AnnotationType, ImageMeta } from '../../types';
import type { StyleDefaults } from '../../lib/geometry';
import { modShortcut } from '../../lib/platform';
import { STYLE_FIELDS, toolDef } from './tools';
import type { AnnotationStore } from './useAnnotations';

const COLORS: { value: string; name: string }[] = [
  { value: '#ef4444', name: 'Red' },
  { value: '#f97316', name: 'Orange' },
  { value: '#eab308', name: 'Yellow' },
  { value: '#22c55e', name: 'Green' },
  { value: '#3b82f6', name: 'Blue' },
  { value: '#8b5cf6', name: 'Violet' },
  { value: '#111827', name: 'Charcoal' },
  { value: '#ffffff', name: 'White' },
];

const STROKE_LABELS = ['Thin', 'Medium', 'Thick', 'Heavier'];
const FONT_LABELS = ['Small', 'Medium', 'Large', 'Huge'];
const BLUR_LABELS = ['Light', 'Medium', 'Strong', 'Maximum'];

/** The presets, plus the current value when it is not one of them. */
function presetOptions(presets: number[], current: number, labels: string[]): { value: number; label: string }[] {
  const values = presets.includes(current) ? presets : [...presets, current].sort((a, b) => a - b);
  return values.map((value, index) => ({ value, label: labels[index] ?? `${value}` }));
}

/** The current style of an annotation. Fields that its type does not have keep the default. */
function styleOf(annotation: Annotation, defaults: StyleDefaults): StyleDefaults {
  switch (annotation.type) {
    case 'rect':
    case 'ellipse':
      return { ...defaults, color: annotation.color, strokeWidth: annotation.strokeWidth, fill: annotation.fill ?? null };
    case 'arrow':
      return { ...defaults, color: annotation.color, strokeWidth: annotation.strokeWidth };
    case 'text':
      return { ...defaults, color: annotation.color, fontSize: annotation.fontSize };
    case 'blur':
      return { ...defaults, blurIntensity: annotation.intensity };
  }
}

type Props = {
  meta: ImageMeta;
  store: AnnotationStore;
  /** On narrow screens the panel is hidden until it is opened. */
  open: boolean;
  onEditText: () => void;
};

export default function PropertiesPanel({ meta, store, open, onEditText }: Props) {
  const { state, selected } = store;
  const { crop } = state;

  let panelTitle = 'Canvas';
  let panelSubtitle = 'Overview';
  if (selected) {
    panelTitle = toolDef(selected.type).label;
    panelSubtitle = 'Selected annotation';
  } else if (state.tool !== 'select') {
    panelTitle = toolDef(state.tool).label;
    panelSubtitle = state.tool === 'crop' ? 'Frame the visible area' : 'Style for new annotations';
  }

  return (
    <aside id="screenshot-properties" className={`editor-panel${open ? ' is-open' : ''}`} aria-label="Properties">
      <div className="panel-head">
        <h3>{panelTitle}</h3>
        <p>{panelSubtitle}</p>
      </div>
      <div className="panel-scroll">
        {selected ? (
          <StyleControls store={store} type={selected.type} style={styleOf(selected, store.defaults)} onEditText={onEditText} />
        ) : state.tool === 'crop' ? (
          <>
            <PanelSection title="Crop area">
              {crop ? (
                <div className="info-grid">
                  <div>
                    <span>Width</span>
                    <strong>{crop.w} px</strong>
                  </div>
                  <div>
                    <span>Height</span>
                    <strong>{crop.h} px</strong>
                  </div>
                  <div>
                    <span>Offset X</span>
                    <strong>{crop.x} px</strong>
                  </div>
                  <div>
                    <span>Offset Y</span>
                    <strong>{crop.y} px</strong>
                  </div>
                </div>
              ) : (
                <p className="panel-copy">
                  No crop applied. Drag a rectangle over the screenshot to keep just that region — the original image
                  is never modified.
                </p>
              )}
            </PanelSection>
            <p className="panel-copy">Drag the handles on the crop frame to fine-tune it, or drag anywhere else to draw a new crop.</p>
          </>
        ) : state.tool !== 'select' ? (
          <StyleControls store={store} type={state.tool} style={store.defaults} />
        ) : (
          <>
            <PanelSection title="Image">
              <div className="info-grid">
                <div>
                  <span>Dimensions</span>
                  <strong>
                    {meta.width} × {meta.height}
                  </strong>
                </div>
                <div>
                  <span>Annotations</span>
                  <strong>{state.annotations.length}</strong>
                </div>
                <div>
                  <span>Crop</span>
                  <strong>{crop ? `${crop.w} × ${crop.h}` : 'Full image'}</strong>
                </div>
                <div>
                  <span>Format</span>
                  <strong>{meta.mime.replace('image/', '').toUpperCase()}</strong>
                </div>
              </div>
            </PanelSection>
            <PanelSection title="Shortcuts">
              <ul className="shortcut-list">
                <li>
                  <span>Tools</span>
                  <kbd>V R O A T B C</kbd>
                </li>
                <li>
                  <span>Undo / Redo</span>
                  <kbd>
                    {modShortcut('z')} / {modShortcut('z', true)}
                  </kbd>
                </li>
                <li>
                  <span>Delete selection</span>
                  <kbd>Del</kbd>
                </li>
                <li>
                  <span>Deselect / back</span>
                  <kbd>Esc</kbd>
                </li>
                <li>
                  <span>Save</span>
                  <kbd>{modShortcut('s')}</kbd>
                </li>
              </ul>
            </PanelSection>
          </>
        )}
      </div>

      {selected ? (
        <div className="panel-footer panel-delete">
          <button type="button" className="btn btn-danger-ghost btn-block" onClick={store.deleteSelected}>
            <Trash2 size={15} aria-hidden="true" /> Delete annotation <kbd>Del</kbd>
          </button>
        </div>
      ) : state.tool === 'crop' || state.tool === 'select' ? (
        <div className="panel-footer">
          <button type="button" className="btn btn-secondary btn-block" onClick={store.resetCrop} disabled={!crop}>
            <RotateCcw size={14} aria-hidden="true" /> Reset crop
          </button>
        </div>
      ) : null}
    </aside>
  );
}

type StyleControlsProps = {
  store: AnnotationStore;
  type: AnnotationType;
  style: StyleDefaults;
  /** Set when an annotation is selected, as opposed to choosing the style of the next one. */
  onEditText?: () => void;
};

function StyleControls({ store: { scale, applyStyle }, type, style, onEditText }: StyleControlsProps) {
  const presets = (title: string, field: 'strokeWidth' | 'fontSize' | 'blurIntensity', values: number[], labels: string[]) => (
    <PanelSection key={field} title={title}>
      <Segmented
        label={title}
        value={style[field]}
        options={presetOptions(values, style[field], labels)}
        onChange={(value) => applyStyle({ [field]: value })}
      />
    </PanelSection>
  );
  const controls: Record<keyof StyleDefaults, ReactNode> = {
    color: (
      <PanelSection key="color" title="Color">
        <Swatches value={style.color} onChange={(color) => color && applyStyle({ color })} />
      </PanelSection>
    ),
    fill: (
      <PanelSection key="fill" title="Fill">
        <Swatches value={style.fill} onChange={(fill) => applyStyle({ fill })} allowNone />
      </PanelSection>
    ),
    strokeWidth: presets('Stroke width', 'strokeWidth', scale.strokeWidths, STROKE_LABELS),
    fontSize: presets('Font size', 'fontSize', scale.fontSizes, FONT_LABELS),
    blurIntensity: presets('Blur strength', 'blurIntensity', scale.blurLevels, BLUR_LABELS),
  };
  return (
    <>
      {STYLE_FIELDS[type].map((field) => controls[field])}
      {type === 'text' && onEditText && (
        <PanelSection title="Content">
          <button type="button" className="btn btn-secondary btn-block" onClick={onEditText}>
            <Pencil size={14} aria-hidden="true" /> Edit text
          </button>
        </PanelSection>
      )}
      {type === 'blur' && (
        <p className="panel-copy">
          {onEditText
            ? 'Drag the handles to cover more or less of the screenshot. Stronger blur = larger mosaic cells.'
            : 'Sensitive pixels are replaced by a mosaic computed from the original image. Nothing is baked in — the blur stays adjustable and can be removed at any time.'}
        </p>
      )}
    </>
  );
}

function PanelSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="panel-section">
      <h4>{title}</h4>
      {children}
    </section>
  );
}

function Swatches({
  value,
  onChange,
  allowNone = false,
}: {
  value: string | null;
  onChange: (color: string | null) => void;
  allowNone?: boolean;
}) {
  return (
    <div className="swatches" role="group" aria-label="Color choices">
      {allowNone && (
        <button
          type="button"
          className={`swatch swatch-none${value === null ? ' is-active' : ''}`}
          onClick={() => onChange(null)}
          title="No fill"
          aria-label="No fill"
          aria-pressed={value === null}
        >
          <span />
        </button>
      )}
      {COLORS.map((color) => {
        const active = value?.toLowerCase() === color.value;
        return (
          <button
            key={color.value}
            type="button"
            className={`swatch${active ? ' is-active' : ''}${color.value === '#ffffff' ? ' is-light' : ''}`}
            style={{ '--swatch': color.value } as CSSProperties}
            onClick={() => onChange(color.value)}
            title={color.name}
            aria-label={color.name}
            aria-pressed={active}
          >
            <span />
          </button>
        );
      })}
    </div>
  );
}

function Segmented({
  options,
  value,
  onChange,
  label,
}: {
  options: { value: number; label: string }[];
  value: number;
  onChange: (value: number) => void;
  label: string;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            className={`segmented-btn${active ? ' is-active' : ''}`}
            onClick={() => onChange(option.value)}
            aria-pressed={active}
            title={`${option.label} (${option.value}px)`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
