/**
 * Tab management tool handlers: new_tab, list_tabs, switch_tab, send_to_back, close_tab.
 */
import { schemas } from '../schemas';
import type { HandlerContext, HandlerMap } from './types';

export function createTabHandlers(ctx: HandlerContext): HandlerMap {
  return {
    browser_new_tab: async (payload) => {
      const { url, switchTo, windowId } = schemas.browser_new_tab.parse(payload);
      const tabInfo = await ctx.tabManager.createTab(url, true, switchTo, windowId);
      return { tab: tabInfo };
    },

    browser_list_tabs: async () => {
      return ctx.tabManager.listTabs();
    },

    browser_switch_tab: async (payload) => {
      const { tabId } = schemas.browser_switch_tab.parse(payload);
      await ctx.tabManager.switchTab(tabId);
      return { switched: tabId };
    },

    browser_send_to_back: async (payload) => {
      const { tabId } = schemas.browser_send_to_back.parse(payload);
      const activatedTabId = await ctx.tabManager.sendTabToBack(tabId);
      return { sentToBack: tabId ?? ctx.tabManager.getConnectedTabId(), activatedTabId };
    },

    // Honour the requested id: explicit ids (0 included) are never replaced by the connected
    // tab, and unknown ids are rejected before any effect. The answer echoes the id actually
    // closed so callers can verify the effect.
    browser_close_tab: async (payload) => {
      const { tabId } = schemas.browser_close_tab.parse(payload ?? {});
      const closed = await ctx.tabManager.closeTab(tabId);
      return { closed: true, tabId: closed };
    },
  };
}
