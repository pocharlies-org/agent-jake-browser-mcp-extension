import { describe, expect, it, vi } from 'vitest';
import { createTabHandlers } from '@/background/tools/handlers/tabs';
import type { HandlerContext } from '@/background/tools/handlers/types';

/** A tab manager whose closeTab behaves like the real one: the given id, else the connected tab. */
function contextWith(connectedTabId: number) {
  const closeTab = vi.fn(async (tabId?: number) => {
    // Mirrors the real manager: explicit id honoured (0 included), connected tab only on omission.
    const target = tabId ?? connectedTabId;
    if (target !== 7 && target !== 42 && target !== 0) throw new Error(`Tab ${target} does not exist`);
    return target;
  });
  const listTabs = vi.fn(async () => [{ id: connectedTabId, url: 'https://a.example/', title: 'a', active: true, connected: true }]);
  const ctx = { tabManager: { closeTab, listTabs } } as unknown as HandlerContext;
  return { handlers: createTabHandlers(ctx), closeTab };
}

describe('browser_close_tab', () => {
  it('closes the tab it is given, not the connected one', async () => {
    const { handlers, closeTab } = contextWith(7);

    const answer = await handlers.browser_close_tab({ tabId: 42 });

    expect(closeTab).toHaveBeenCalledWith(42);
    expect(answer).toEqual({ closed: true, tabId: 42 });
  });

  it('closes the connected tab when no id is given, and says which', async () => {
    const { handlers, closeTab } = contextWith(7);

    const answer = await handlers.browser_close_tab({});

    expect(closeTab).toHaveBeenCalledWith(undefined);
    expect(answer).toEqual({ closed: true, tabId: 7 });
  });

  it('never substitutes the connected tab for an explicit id, existing or not', async () => {
    const { handlers, closeTab } = contextWith(7);

    // 0 is a real window id in chrome.tabs.remove: it must be honoured, not replaced by 7.
    await expect(handlers.browser_close_tab({ tabId: 0 })).resolves.toEqual({ closed: true, tabId: 0 });
    expect(closeTab).toHaveBeenCalledWith(0);

    await expect(handlers.browser_close_tab({ tabId: 99 })).rejects.toThrow('Tab 99 does not exist');
    expect(closeTab).toHaveBeenCalledWith(99);
  });

  it('rejects an id that is not a number', async () => {
    const { handlers, closeTab } = contextWith(7);

    await expect(handlers.browser_close_tab({ tabId: 'all' })).rejects.toThrow();
    expect(closeTab).not.toHaveBeenCalled();
  });
});

describe('browser_new_tab window target (INFRA-1726)', () => {
  it('passes the requested window to the manager', async () => {
    const createTab = vi.fn(async () => ({ id: 7, url: 'https://x.test/', title: '', active: false, connected: false, windowId: 42 }));
    const ctx = { tabManager: { createTab } } as unknown as HandlerContext;

    const answer = await createTabHandlers(ctx).browser_new_tab({ url: 'https://x.test/', windowId: 42 });

    expect(createTab).toHaveBeenCalledWith('https://x.test/', true, false, 42);
    expect(answer).toEqual({ tab: { id: 7, url: 'https://x.test/', title: '', active: false, connected: false, windowId: 42 } });
  });

  it('without a windowId the manager decides, as before', async () => {
    const createTab = vi.fn(async () => ({ id: 7, url: 'https://x.test/', title: '', active: false, connected: false, windowId: 1 }));
    const ctx = { tabManager: { createTab } } as unknown as HandlerContext;

    await createTabHandlers(ctx).browser_new_tab({ url: 'https://x.test/' });

    expect(createTab).toHaveBeenCalledWith('https://x.test/', true, false, undefined);
  });
});
