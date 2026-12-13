/**
 * Builds unique CSS selectors for DOM elements.
 * Prioritizes stable, semantic selectors over position-based ones.
 */

// Attributes to use for selectors (in priority order)
const SELECTOR_ATTRIBUTES = [
  'data-testid',
  'data-test-id',
  'data-test',
  'aria-label',
  'name',
  'id',
  'placeholder',
  'title',
  'alt',
  'role',
  'type',
];

/**
 * Build a unique CSS selector for an element.
 * Returns the shortest selector that uniquely identifies the element.
 */
export function buildSelector(element: Element): string {
  // Try simple strategies first
  const simple = trySimpleSelector(element);
  if (simple && isUnique(simple)) {
    return simple;
  }

  // Build path from element to root
  const path = buildSelectorPath(element);
  return path;
}

/**
 * Try to build a simple, single-part selector.
 */
function trySimpleSelector(element: Element): string | null {
  // Try ID (if it doesn't look auto-generated)
  const id = element.getAttribute('id');
  if (id && isStableId(id)) {
    return `#${escapeSelector(id)}`;
  }

  // Try data-testid
  for (const attr of ['data-testid', 'data-test-id', 'data-test']) {
    const value = element.getAttribute(attr);
    if (value) {
      return `[${attr}="${escapeSelector(value)}"]`;
    }
  }

  // Try unique aria-label
  const ariaLabel = element.getAttribute('aria-label');
  if (ariaLabel && isStableText(ariaLabel)) {
    const selector = `[aria-label="${escapeSelector(ariaLabel)}"]`;
    if (isUnique(selector)) {
      return selector;
    }
  }

  // Try unique name attribute
  const name = element.getAttribute('name');
  if (name) {
    const selector = `[name="${escapeSelector(name)}"]`;
    if (isUnique(selector)) {
      return selector;
    }
  }

  return null;
}

/**
 * Build a selector path from element up to a unique ancestor.
 */
function buildSelectorPath(element: Element): string {
  const parts: string[] = [];
  let current: Element | null = element;
  let attempts = 0;
  const maxAttempts = 10;

  while (current && attempts < maxAttempts) {
    const part = buildElementSelector(current);
    parts.unshift(part);

    // Check if current path is unique
    const selector = parts.join(' > ');
    if (isUnique(selector)) {
      return selector;
    }

    current = current.parentElement;
    attempts++;
  }

  // Fall back to full path if nothing is unique
  return parts.join(' > ');
}

/**
 * Build a selector for a single element.
 */
function buildElementSelector(element: Element): string {
  const tag = element.tagName.toLowerCase();

  // Try attribute-based selectors first
  for (const attr of SELECTOR_ATTRIBUTES) {
    const value = element.getAttribute(attr);
    if (value && isStableValue(attr, value)) {
      return `${tag}[${attr}="${escapeSelector(value)}"]`;
    }
  }

  // Try class-based selector
  const classes = getStableClasses(element);
  if (classes.length > 0) {
    const classSelector = classes.map(c => `.${escapeSelector(c)}`).join('');
    const fullSelector = `${tag}${classSelector}`;
    if (isUniqueAmongSiblings(element, fullSelector)) {
      return fullSelector;
    }
  }

  // Fall back to nth-of-type
  const index = getNthOfType(element);
  return `${tag}:nth-of-type(${index})`;
}

/**
 * Get the nth-of-type index for an element.
 */
function getNthOfType(element: Element): number {
  const parent = element.parentElement;
  if (!parent) {
    return 1;
  }

  const siblings = Array.from(parent.children).filter(
    child => child.tagName === element.tagName
  );

  return siblings.indexOf(element) + 1;
}

/**
 * Check if a selector is unique in the document.
 */
function isUnique(selector: string): boolean {
  try {
    const matches = document.querySelectorAll(selector);
    return matches.length === 1;
  } catch {
    return false;
  }
}

/**
 * Check if a selector is unique among siblings.
 */
function isUniqueAmongSiblings(element: Element, selector: string): boolean {
  const parent = element.parentElement;
  if (!parent) {
    return true;
  }

  try {
    const matches = parent.querySelectorAll(`:scope > ${selector}`);
    return matches.length === 1;
  } catch {
    return false;
  }
}

/**
 * Check if an ID looks stable (not auto-generated).
 */
function isStableId(id: string): boolean {
  // Skip IDs that look auto-generated
  if (/^[a-f0-9]{8,}$/i.test(id)) return false;
  if (/^(ember|react|vue|ng|_|:)/.test(id)) return false;
  if (/\d{5,}/.test(id)) return false;
  if (id.includes('--')) return false;
  return true;
}

/**
 * Check if text is stable (not likely to change).
 */
function isStableText(text: string): boolean {
  // Skip text with many numbers (likely dynamic)
  const numberCount = (text.match(/\d/g) || []).length;
  if (numberCount > 3) return false;

  // Skip very short text
  if (text.length < 2) return false;

  // Skip text that's too long
  if (text.length > 100) return false;

  return true;
}

/**
 * Check if an attribute value is stable.
 */
function isStableValue(attr: string, value: string): boolean {
  // data-test* values are always stable
  if (attr.startsWith('data-test')) {
    return true;
  }

  // IDs might be auto-generated
  if (attr === 'id') {
    return isStableId(value);
  }

  // Text attributes should be stable
  if (['aria-label', 'title', 'placeholder', 'alt'].includes(attr)) {
    return isStableText(value);
  }

  return true;
}

/**
 * Get stable CSS classes from an element.
 */
function getStableClasses(element: Element): string[] {
  const classes = Array.from(element.classList);

  return classes.filter(cls => {
    // Skip utility classes from frameworks
    if (/^(hover:|focus:|active:|sm:|md:|lg:|xl:)/.test(cls)) return false;

    // Skip classes with many numbers
    if (/\d{4,}/.test(cls)) return false;

    // Skip hash-like classes (CSS modules)
    if (/^[a-z]+_[a-zA-Z0-9]{5,}$/.test(cls)) return false;
    if (/^_[a-zA-Z0-9]{6,}$/.test(cls)) return false;

    // Skip single-letter classes
    if (cls.length === 1) return false;

    return true;
  }).slice(0, 3); // Limit to 3 classes
}

/**
 * Escape a string for use in a CSS selector.
 */
function escapeSelector(str: string): string {
  return str.replace(/["\\]/g, '\\$&');
}

/**
 * querySelector that pierces OPEN shadow roots (INFRA-1751): Home Assistant's login
 * keeps its inputs inside one and document.querySelector never sees them. The light
 * DOM is searched first, so every selector that matched before keeps its first match;
 * then each shadow root is searched in document order, recursively. Closed roots are
 * unreadable by any script — nothing to do there.
 */
export function querySelectorDeep(selector: string, root: ParentNode = document): Element | null {
  const direct = root.querySelector(selector);
  if (direct) return direct;

  for (const el of Array.from(root.querySelectorAll('*'))) {
    if (!el.shadowRoot) continue;
    const found = querySelectorDeep(selector, el.shadowRoot);
    if (found) return found;
  }

  return null;
}

/**
 * Find an element using a selector with retry.
 */
export async function findElement(
  selector: string,
  options: {
    timeout?: number;
    visible?: boolean;
    clickable?: boolean;
  } = {}
): Promise<Element> {
  const { timeout = 5000, visible = false, clickable = false } = options;
  const startTime = Date.now();

  while (Date.now() - startTime < timeout) {
    const element = querySelectorDeep(selector);

    if (element) {
      if (visible && !isElementVisible(element)) {
        await sleep(100);
        continue;
      }

      if (clickable && !isElementClickable(element)) {
        await sleep(100);
        continue;
      }

      return element;
    }

    await sleep(100);
  }

  throw new Error(`Element not found: ${selector}`);
}

/**
 * Check if an element is visible.
 */
export function isElementVisible(element: Element): boolean {
  if (!(element instanceof HTMLElement)) {
    return true;
  }

  const style = window.getComputedStyle(element);

  if (style.display === 'none') return false;
  if (style.visibility === 'hidden') return false;
  if (style.opacity === '0') return false;

  const rect = element.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return false;

  return true;
}

/**
 * Check if an element is clickable (not covered by another element).
 */
export function isElementClickable(element: Element): boolean {
  if (!isElementVisible(element)) {
    return false;
  }

  const rect = element.getBoundingClientRect();
  const centerX = rect.left + rect.width / 2;
  const centerY = rect.top + rect.height / 2;

  // elementFromPoint retargets to the shadow host, so a click that really lands on an
  // element inside a shadow root would look "covered by another element" without this.
  // Each step is checked: the target may be the hit element or an ancestor of it, in
  // the light DOM (a host whose shadow content took the point) or inside one shadow tree.
  let topElement = document.elementFromPoint(centerX, centerY);
  while (topElement) {
    if (element === topElement || element.contains(topElement)) {
      return true;
    }
    const inner = topElement.shadowRoot?.elementFromPoint(centerX, centerY);
    if (!inner || inner === topElement) break;
    topElement = inner;
  }

  return false;
}

/**
 * Get the center coordinates of an element.
 */
export function getElementCenter(element: Element): { x: number; y: number; exact: boolean } {
  const rect = element.getBoundingClientRect();
  const offset = frameViewportOffset();
  return {
    x: Math.round(rect.left + rect.width / 2 + offset.x),
    y: Math.round(rect.top + rect.height / 2 + offset.y),
    exact: offset.exact,
  };
}

/**
 * Offset of THIS frame's viewport inside the top frame.
 *
 * getBoundingClientRect() returns coordinates of the frame the content script runs in,
 * but CDP's Input.dispatchMouseEvent wants them in the top frame: without this sum a
 * click inside an iframe lands somewhere else entirely (on nothing, if we are lucky).
 * The chain can only be walked while it stays SAME-ORIGIN — window.frameElement throws
 * across origins. When it breaks, `exact: false` tells the caller to fall back to the
 * programmatic click instead of firing coordinates blind.
 */
export function frameViewportOffset(): { x: number; y: number; exact: boolean } {
  let x = 0;
  let y = 0;
  let win: Window = window;

  while (win !== win.top) {
    let owner: Element | null = null;
    try {
      owner = win.frameElement;
    } catch {
      return { x, y, exact: false };
    }
    if (!owner) return { x, y, exact: false };

    const rect = owner.getBoundingClientRect();
    const style = getComputedStyle(owner);
    x += rect.left + parseFloat(style.borderLeftWidth || '0') + parseFloat(style.paddingLeft || '0');
    y += rect.top + parseFloat(style.borderTopWidth || '0') + parseFloat(style.paddingTop || '0');

    const parent: Window | null = win.parent;
    if (!parent || parent === win) return { x, y, exact: false };
    win = parent;
  }

  return { x, y, exact: true };
}

/**
 * Scroll an element into view.
 */
export async function scrollIntoView(element: Element): Promise<void> {
  element.scrollIntoView({
    behavior: 'smooth',
    block: 'center',
    inline: 'center',
  });

  // Inside an iframe this is not enough: the element ends up centered in ITS viewport
  // while the iframe itself may stay off-screen in the parent. Walk up the chain while
  // it is same-origin; across origins it cannot be done, so it is left as it is.
  let win: Window = window;
  while (win !== win.top) {
    let owner: Element | null = null;
    try {
      owner = win.frameElement;
    } catch {
      break;
    }
    if (!owner) break;
    owner.scrollIntoView({ block: 'center', inline: 'center' });
    const parent: Window | null = win.parent;
    if (!parent || parent === win) break;
    win = parent;
  }

  // Wait for scroll to complete
  await sleep(300);
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
