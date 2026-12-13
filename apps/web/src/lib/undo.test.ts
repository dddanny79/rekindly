import { describe, expect, it } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { dismissUndo, offerUndo, useUndoOffer } from './undo';

describe('undo offer', () => {
  it('shows the newest deletion and is dismissed only for that one', () => {
    const { result } = renderHook(() => useUndoOffer());
    const undo = () => Promise.resolve();
    act(() => offerUndo({ name: 'Jana Berger', undo }));
    const first = result.current!.id;
    act(() => offerUndo({ name: 'Ben Okafor', undo }));
    expect(result.current?.name).toBe('Ben Okafor');
    // The timer of the first notice must not hide the second.
    act(() => dismissUndo(first));
    expect(result.current?.name).toBe('Ben Okafor');
    act(() => dismissUndo(result.current!.id));
    expect(result.current).toBeNull();
  });
});
