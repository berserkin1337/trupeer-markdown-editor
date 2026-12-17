import { useEffect, useRef, useState } from 'react';
import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { Check, Copy } from 'lucide-react';
import { toast } from '../lib/toast';

export default function CodeBlockView({ node }: NodeViewProps) {
  const [copied, setCopied] = useState(false);
  const resetTimer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(resetTimer.current), []);

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(node.textContent);
      window.clearTimeout(resetTimer.current);
      setCopied(true);
      resetTimer.current = window.setTimeout(() => setCopied(false), 1_800);
    } catch {
      toast.error('Could not copy the code.');
    }
  }

  return (
    <NodeViewWrapper className="doc-code-block">
      <NodeViewContent<'pre'> as="pre" spellCheck={false} style={{ whiteSpace: 'pre' }} />
      <button
        type="button"
        className="doc-code-copy"
        contentEditable={false}
        aria-label="Copy code"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => void copyCode()}
      >
        {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      </button>
      <span className="doc-code-copy-status" role="status" contentEditable={false}>
        {copied ? 'Code copied' : ''}
      </span>
    </NodeViewWrapper>
  );
}
