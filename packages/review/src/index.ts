import { mountTahrirReview, registerTahrirReviewElement, TahrirReviewElement } from './component';
import type { TahrirReviewConfig } from './types';

export { mountTahrirReview, registerTahrirReviewElement, TahrirReviewElement };
export { DraftStore, draftKey, makeThreadId, hashText } from './storage';
export {
  matchTextToQmd,
  parseQmdBlocks,
  similarity,
  normalizeForMatch,
  tokenize,
  blockMatchText,
  headingSlug,
  qmdHeadingAnchor,
  qmdHeadingText,
} from './fuzzy';
export { buildIssueUrl, buildEditUrl, buildReviewPayload, makePatch } from './handoff';
export { parseNotebook, renderNotebook, renderMarkdownSafe, enhanceMathInElement, annotateHeadingAnchors, notebookMatchText } from './ipynb';
export { extractExecutableCodeBlocks, executableCodeBlocksEqual, buildMarkdownOnlyNotebook } from './markdown-preview';
export { GatewayClient, GatewayError } from './gateway';
export type {
  GatewayFork,
  GatewayForkResult,
  GatewayHealth,
  GatewayPulledFile,
  GatewayPullRequest,
  GatewayPullResult,
  GatewayRepositoryAccess,
  GatewaySession,
  GatewaySubmissionRequest,
  GatewaySubmissionResult,
} from './gateway';
export type * from './types';

declare global {
  interface Window {
    TahrirReviewConfig?: TahrirReviewConfig;
    TahrirReview?: {
      mount: typeof mountTahrirReview;
      register: typeof registerTahrirReviewElement;
    };
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.TahrirReview = { mount: mountTahrirReview, register: registerTahrirReviewElement };
  const boot = () => {
    if (window.TahrirReviewConfig) mountTahrirReview(window.TahrirReviewConfig);
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
}
