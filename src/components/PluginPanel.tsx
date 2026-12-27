import { useEffect, useRef, useState } from 'react';
import type { PluginView } from '../core/pluginHost';

/**
 * Render a plugin-provided sidebar view.
 * The plugin builds DOM inside the container it is handed; we own the wrapper
 * and force a re-render by keying on the view id.
 */
export function PluginViewHost({ view }: { view: PluginView }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    host.replaceChildren();
    setError(null);

    try {
      const result = view.render(host);
      if (result && typeof (result as Promise<void>).catch === 'function') {
        (result as Promise<void>).catch((err: Error) => setError(err.message));
      }
    } catch (err) {
      setError((err as Error).message);
    }
  }, [view]);

  return (
    <div>
      <div className="panel-header">{view.name}</div>
      <div ref={hostRef} className="plugin-view" />
      {error && (
        <div style={{ padding: '0 12px 8px', color: 'var(--danger)', fontSize: 11.5, fontFamily: 'var(--mono)' }}>
          {error}
        </div>
      )}
    </div>
  );
}
