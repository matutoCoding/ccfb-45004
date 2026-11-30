import { useEffect, useRef, useState, type ReactNode } from 'react';

/** 订阅 store 的 hook */
import { store, AppState } from '../state/store';

export function useStore<T>(sel: (s: AppState) => T, eq?: (a: T, b: T) => boolean): T {
  const [, force] = useState(0);
  const last = useRef<T>(sel(store.state));
  useEffect(() => {
    return store.subscribe((s) => {
      const v = sel(s);
      const same = eq ? eq(last.current, v) : Object.is(last.current, v);
      if (!same) {
        last.current = v;
        force((x) => x + 1);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return last.current;
}

export function useFullState(): AppState {
  const [, force] = useState(0);
  useEffect(() => store.subscribe(() => force((x) => x + 1)), []);
  return store.state;
}

/** Canvas 尺寸自适应 hook */
export function useResizeCanvas(ref: React.RefObject<HTMLCanvasElement | null>) {
  const [size, setSize] = useState({ w: 1, h: 1, dpr: 1 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setSize({ w: Math.max(1, Math.round(r.width)), h: Math.max(1, Math.round(r.height)), dpr: window.devicePixelRatio || 1 });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

export function Toast({ children, level }: { children: ReactNode; level?: 'ok' | 'error' }) {
  return <div className={`toast ${level ?? ''}`}>{children}</div>;
}

export function formatDepth(m: number): string {
  return m.toFixed(2);
}
