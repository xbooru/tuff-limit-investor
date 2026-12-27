import { useCallback, useEffect, useRef, useState } from 'react';
import { EditorView } from '@codemirror/view';
import { Bold, Italic, Link, List, ListOrdered } from 'lucide-react';
import { applyTextFormat, type TextFormatKind } from '../core/textFormat';

interface BarPosition {
  left: number;
  top: number;
}

const BAR_HEIGHT = 48;

/**
 * Core text-formatting bar shown when a non-empty selection is made in the
 * editable Markdown note. The browser owns the native selection handles; this
 * bar is the Lava-owned formatting layer.
 */
export function SelectionFormatBar({
  active = true,
  onActiveChange,
}: {
  active?: boolean;
  onActiveChange?: (active: boolean) => void;
}) {
  const [position, setPosition] = useState<BarPosition | null>(null);
  const viewRef = useRef<EditorView | null>(null);

  const update = useCallback(() => {
    if (!active) {
      setPosition(null);
      return;
    }
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      setPosition(null);
      return;
    }
    const range = selection.getRangeAt(0);
    const node = range.commonAncestorContainer;
    const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    const editor = element?.closest('.lava-editor-host:not(.is-reading) .cm-editor') as HTMLElement | null;
    const content = editor?.querySelector('.cm-content');
    if (!editor || !content || content.getAttribute('contenteditable') !== 'true') {
      setPosition(null);
      return;
    }
    const view = EditorView.findFromDOM(editor);
    if (!view || view.state.selection.main.empty) {
      setPosition(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setPosition(null);
      return;
    }
    viewRef.current = view;
    const viewport = window.visualViewport;
    const width = viewport?.width ?? window.innerWidth;
    const height = viewport?.height ?? window.innerHeight;
    const half = 112;
    const left = Math.min(Math.max(rect.left + rect.width / 2, half), Math.max(half, width - half));
    let top = rect.bottom + 10;
    if (top + BAR_HEIGHT > height - 8) top = Math.max(8, rect.top - BAR_HEIGHT - 10);
    setPosition((previous) => (previous && previous.left === left && previous.top === top ? previous : { left, top }));
  }, [active]);

  useEffect(() => {
    let frame = 0;
    const schedule = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(update);
    };
    document.addEventListener('selectionchange', schedule);
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    window.visualViewport?.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('scroll', schedule);
    update();
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('selectionchange', schedule);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
      window.visualViewport?.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('scroll', schedule);
    };
  }, [update]);

  const format = (kind: TextFormatKind) => {
    const view = viewRef.current;
    if (!view) return;
    const selection = view.state.selection.main;
    const change = applyTextFormat(view.state.doc.toString(), selection.from, selection.to, kind);
    if (!change) return;
    view.dispatch({
      changes: { from: change.from, to: change.to, insert: change.insert },
      selection: { anchor: change.anchor, head: change.head },
      scrollIntoView: true,
    });
    view.focus();
    window.requestAnimationFrame(update);
  };

  const barVisible = position !== null;
  useEffect(() => {
    onActiveChange?.(barVisible);
  }, [barVisible, onActiveChange]);

  if (!barVisible) return null;

  const buttons: { kind: TextFormatKind; label: string; Icon: typeof Bold }[] = [
    { kind: 'bold', label: 'Жирный', Icon: Bold },
    { kind: 'italic', label: 'Курсив', Icon: Italic },
    { kind: 'link', label: 'Добавить ссылку', Icon: Link },
    { kind: 'bullet-list', label: 'Маркированный список', Icon: List },
    { kind: 'ordered-list', label: 'Нумерованный список', Icon: ListOrdered },
  ];
  return (
    <div
      className="selection-format-bar"
      role="toolbar"
      aria-label="Форматирование выделенного текста"
      style={{ left: position.left, top: position.top }}
      onPointerDown={(event) => event.preventDefault()}
    >
      {buttons.map(({ kind, label, Icon }) => (
        <button
          key={kind}
          type="button"
          className="selection-format-bar__button"
          data-format={kind}
          aria-label={label}
          title={label}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => format(kind)}
        >
          <Icon size={21} strokeWidth={2} aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}
