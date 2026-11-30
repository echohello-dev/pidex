import '@testing-library/jest-dom/vitest';

// Use jsdom storage even when Node exposes its own localStorage accessor.
// Node 24 and later define that accessor on the global, and Vitest only
// copies window properties across when the key is missing from the Node
// global, so reading window.localStorage there returns undefined. The jsdom
// window is still reachable and its storage works on every Node version.
const jsdomWindow = (globalThis as unknown as { jsdom?: { window: Window } }).jsdom
  ?.window;

Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: jsdomWindow?.localStorage ?? window.localStorage,
});
