import { createApp, type App } from 'vue';
import ReviewWindow from './ReviewWindow.vue';
import { styles } from './styles';
import type { TahrirReviewConfig, ReviewWindowApi } from './types';

export class ReviewWindowController {
  private readonly host: HTMLElement;
  private readonly app: App<Element>;
  private readonly api: ReviewWindowApi;

  constructor(host: HTMLElement, config: TahrirReviewConfig) {
    this.host = host;
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = styles;
    shadow.append(style);
    const mountPoint = document.createElement('div');
    mountPoint.className = 'tahrir-vue-root';
    shadow.append(mountPoint);
    const api: ReviewWindowApi = {
      open: () => {},
      close: () => {},
      init: () => Promise.resolve(),
      destroy: () => {},
    };
    const app = createApp(ReviewWindow, { config, api });
    app.mount(mountPoint);
    this.api = api;
    this.app = app;
  }

  init(): Promise<void> {
    return this.api.init();
  }

  open(): void {
    this.api.open();
  }

  close(): void {
    this.api.close();
  }

  destroy(): void {
    try {
      this.api.destroy();
    } finally {
      this.app.unmount();
    }
  }
}

export class TahrirReviewElement extends HTMLElement {
  private controller: ReviewWindowController | null = null;

  configure(config: TahrirReviewConfig): void {
    if (this.controller) return;
    this.controller = new ReviewWindowController(this, config);
    void this.controller.init();
  }

  open(): void {
    this.controller?.open();
  }

  close(): void {
    this.controller?.close();
  }

  disconnectedCallback(): void {
    if (this.controller) {
      this.controller.destroy();
      this.controller = null;
    }
  }
}

export function registerTahrirReviewElement(): void {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get('tahrir-review')) {
    customElements.define('tahrir-review', TahrirReviewElement);
  }
}

export function mountTahrirReview(config: TahrirReviewConfig): TahrirReviewElement {
  registerTahrirReviewElement();
  const existing = document.querySelector<TahrirReviewElement>('tahrir-review');
  if (existing) {
    existing.configure(config);
    return existing;
  }
  const host = document.createElement('tahrir-review') as TahrirReviewElement;
  document.body.append(host);
  host.configure(config);
  return host;
}
