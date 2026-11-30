import { useCallback, useRef, useState, type SetStateAction } from 'react';
import type { Customization } from '../types';

export const HISTORY_LIMIT = 30;
export const HISTORY_IMAGE_BUDGET = 12_000_000;
interface Entry { value: Customization; group: string; time: number }
const imageSize = (value: Customization) => (value.textureDataUrl?.length ?? 0)
  + Object.values(value.plates).reduce((sum, plate) => sum + (plate.textureDataUrl?.length ?? 0), 0);
function bound(entries: Entry[]) {
  const result = entries.slice(-HISTORY_LIMIT);
  while (result.length && result.reduce((sum, entry) => sum + imageSize(entry.value), 0) > HISTORY_IMAGE_BUDGET) result.shift();
  return result;
}

export function useConfigurationHistory(value: Customization, commit: (update: SetStateAction<Customization>) => void) {
  const current = useRef(value);
  current.current = value;
  const [history, setHistory] = useState<{ past: Entry[]; future: Entry[]; last: Entry | null }>({ past: [], future: [], last: null });
  const change = useCallback((update: SetStateAction<Customization>, group = '') => {
    const previous = current.current;
    const next = typeof update === 'function' ? update(previous) : update;
    if (JSON.stringify(previous) === JSON.stringify(next)) return;
    const time = Date.now();
    setHistory((state) => ({
      past: group && state.last?.group === group && time - state.last.time < 700
        ? state.past : bound([...state.past, { value: previous, group, time }]),
      future: [], last: { value: next, group, time },
    }));
    current.current = next;
    commit(next);
  }, [commit]);
  const move = (redo: boolean) => {
    const stack = redo ? history.future : history.past;
    const entry = stack.at(-1);
    if (!entry) return;
    const replacement = { value: current.current, group: '', time: Date.now() };
    setHistory({
      past: redo ? bound([...history.past, replacement]) : history.past.slice(0, -1),
      future: redo ? history.future.slice(0, -1) : bound([...history.future, replacement]), last: null,
    });
    current.current = entry.value;
    commit(entry.value);
  };
  return { change, undo: () => move(false), redo: () => move(true), canUndo: history.past.length > 0, canRedo: history.future.length > 0 };
}
