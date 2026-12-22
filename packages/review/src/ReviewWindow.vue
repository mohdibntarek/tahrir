<script setup lang="ts">
import { computed, getCurrentInstance, reactive, ref } from 'vue';
import { buildEditUrl, buildIssueUrl, buildReviewPayload } from './handoff';
import {
  headingSlug,
  lineStartOffset,
  matchTextToQmd,
  parseQmdBlocks,
  qmdHeadingAnchor,
  qmdHeadingText,
  similarity,
  tokenize,
} from './fuzzy';
import {
  GatewayClient,
  GatewayError,
  type GatewayFork,
  type GatewayRepositoryAccess,
  type GatewaySession,
  type GatewaySubmissionRequest,
  type GatewaySubmissionResult,
} from './gateway';
import { notebookMatchText, parseNotebook, renderNotebook, sanitizePreviewMarkup } from './ipynb';
import { buildMarkdownOnlyNotebook, executableCodeBlocksEqual } from './markdown-preview';
import { highlightQmd } from './qmd-highlight';
import { DraftStore, draftDatabaseName, draftKey, makeThreadId } from './storage';
import type {
  ChapterRef,
  TahrirReviewConfig,
  MatchResult,
  NotebookDocument,
  QmdBlock,
  RepoConfig,
  ReviewDraft,
  ReviewManifest,
  ReviewWindowApi,
  SubmissionMode,
  SubmissionRef,
} from './types';

type StatusKindLocal = 'info' | 'success' | 'error';

interface StatusLink {
  href: string;
  label: string;
}

interface SubmissionPreview {
  kind: 'gateway' | 'manual-issue';
  heading: string;
  confirmLabel: string;
  meta: Array<{ label: string; value: string }>;
  title: string;
  body: string;
  diff?: string;
  request?: GatewaySubmissionRequest;
  localMode?: SubmissionMode;
  targetRepo?: RepoConfig;
  labels?: string[];
}

interface ViewState {
  isOpen: boolean;
  title: string;
  subtitle: string;
  manifest: ReviewManifest | null;
  chapter: ChapterRef | null;
  draft: ReviewDraft | null;
  baseQmd: string;
  previewBaseQmd: string;
  qmdText: string;
  previewHtml: string;
  previewStale: boolean;
  bannerHidden: boolean;
  loadingChapter: boolean;
  editorDisabled: boolean;
  editorPlaceholder: string;
  editorInfo: string;
  previewInfo: string;
  previewAvailable: boolean;
  hasGateway: boolean;
  gatewayChecked: boolean;
  gatewayAvailable: boolean;
  gatewayOAuthConfigured: boolean;
  session: GatewaySession | null;
  localPreviewAvailable: boolean;
  selectedPreviewProvider: string;
  repoAccess: GatewayRepositoryAccess | null;
  creatingFork: boolean;
  pullingPr: boolean;
  submitBusy: boolean;
  statusMessage: string;
  statusKind: StatusKindLocal;
  statusLink: StatusLink | null;
  resultLink: StatusLink | null;
  pendingSubmission: SubmissionPreview | null;
  submittingPreview: boolean;
  previewTitleError: string;
  previewBodyError: string;
  previewError: string;
  previewFallbackUrl: string;
  previewConfirmLabel: string;
  previewTitleText: string;
  previewBodyText: string;
  prMenuOpen: boolean;
  moreMenuOpen: boolean;
  localHelpOpen: boolean;
  loadError: string;
  mobilePane: 'source' | 'preview';
  selectedQmdText: string;
}

const AUTO_PREVIEW_MS = 10_000;
const TAHRIR_REPO: RepoConfig = { owner: 'mohdibntarek', name: 'tahrir', defaultBranch: 'main' };

const props = defineProps<{
  config: TahrirReviewConfig;
  api: ReviewWindowApi;
}>();

const config = props.config;
const api = props.api;

const vueInstance = getCurrentInstance();

let inertedSiblings: HTMLElement[] = [];
let previousBodyOverflow: string | null = null;

function hostElement(): HTMLElement | null {
  const root = winEl.value?.getRootNode();
  return root instanceof ShadowRoot && root.host instanceof HTMLElement ? root.host : null;
}

function setPageBackgroundInert(active: boolean): void {
  const host = hostElement();
  if (!host) return;
  const parent = host.parentElement;
  if (!parent) return;
  if (active) {
    if (inertedSiblings.length > 0) return;
    for (const child of Array.from(parent.children)) {
      if (child === host || !(child instanceof HTMLElement)) continue;
      if (child.hasAttribute('inert')) continue;
      child.setAttribute('inert', '');
      child.dataset.tahrirInert = 'true';
      inertedSiblings.push(child);
    }
    if (document.body && previousBodyOverflow === null) {
      previousBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
  } else {
    for (const child of inertedSiblings) {
      if (child.dataset.tahrirInert === 'true') {
        child.removeAttribute('inert');
        delete child.dataset.tahrirInert;
      }
    }
    inertedSiblings = [];
    if (document.body && previousBodyOverflow !== null) {
      document.body.style.overflow = previousBodyOverflow;
      previousBodyOverflow = null;
    }
  }
}

function flushView(): void {
  const instance = vueInstance as unknown as { update?: () => void } | null;
  if (instance && typeof instance.update === 'function') instance.update();
  syncEditorScroll();
  syncSubmissionScroll();
  const activeDialog = s.pendingSubmission ? dialogEl.value : s.localHelpOpen ? localHelpEl.value : null;
  if (fabEl.value) fabEl.value.toggleAttribute('inert', s.isOpen);
  if (winEl.value) winEl.value.toggleAttribute('inert', Boolean(activeDialog));
  if (localHelpEl.value) {
    localHelpEl.value.toggleAttribute('inert', Boolean(activeDialog) && activeDialog !== localHelpEl.value);
  }
  if (dialogEl.value) dialogEl.value.toggleAttribute('inert', Boolean(activeDialog) && activeDialog !== dialogEl.value);
  setPageBackgroundInert(s.isOpen);
}

function shadowActiveElement(): HTMLElement | null {
  const root = winEl.value?.getRootNode();
  if (root instanceof ShadowRoot) return root.activeElement as HTMLElement | null;
  return document.activeElement instanceof HTMLElement ? document.activeElement : null;
}

function isLoopbackUrl(value: string): boolean {
  try {
    const url = new URL(value, window.location.href);
    if (!['http:', 'https:'].includes(url.protocol)) return false;
    if (url.username || url.password) return false;
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

function normalizePreviewEndpoint(raw: string | null | undefined, gatewayOrigin: string | null): string | null {
  if (!raw || !gatewayOrigin) return null;
  try {
    const url = new URL(raw, window.location.href);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    if (url.origin !== gatewayOrigin) return null;
    if (!isLoopbackUrl(url.href)) return null;
    return url.href;
  } catch {
    return null;
  }
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

function safeGitHubUrl(raw: string | undefined | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'github.com') return null;
    if (url.port || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

function validRepoName(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_.-]+$/.test(value) && value !== '.' && value !== '..';
}

function validRelativePath(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 500 ||
    value.startsWith('/') ||
    value.startsWith('\\') ||
    value.includes('\\') ||
    value.includes('//') ||
    !/^[A-Za-z0-9._/-]+$/.test(value)
  ) {
    return false;
  }
  return value.split('/').every((segment) => segment && segment !== '.' && segment !== '..' && !segment.startsWith('.'));
}

function validBranchName(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 200) return false;
  if (
    value.startsWith('-') ||
    value.startsWith('/') ||
    value.endsWith('/') ||
    value.endsWith('.') ||
    value.includes('..') ||
    value.includes('//') ||
    value.includes('@{') ||
    /[\x00-\x20\x7f~^:?*\[\\]/.test(value)
  ) {
    return false;
  }
  return value
    .split('/')
    .every((segment) => segment && segment !== '.' && segment !== '..' && !segment.startsWith('.') && !segment.endsWith('.lock') && !segment.endsWith('.'));
}

const DRAFT_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_DRAFT_CHARS = 5_000_000;
const SUBMISSION_MODES = new Set(['create_pr', 'update_pr', 'stacked_pr', 'issue']);

interface DraftExpectation {
  projectId: string;
  chapterId: string;
  qmdPath: string;
  key: string;
}

function safeDraft(value: ReviewDraft | null, expected?: DraftExpectation): ReviewDraft | null {
  if (!value || typeof value !== 'object') return null;
  if (typeof value.text !== 'string' || typeof value.baseText !== 'string') return null;
  if (value.text.length > MAX_DRAFT_CHARS || value.baseText.length > MAX_DRAFT_CHARS) return null;
  if (typeof value.threadId !== 'string' || !/^[A-Za-z0-9_-]{4,80}$/.test(value.threadId)) return null;
  if (typeof value.projectId !== 'string' || typeof value.chapterId !== 'string') return null;
  if (typeof value.updatedAt !== 'string') return null;
  const updatedAt = Date.parse(value.updatedAt);
  if (!Number.isFinite(updatedAt)) return null;
  const now = Date.now();
  if (updatedAt > now + 24 * 60 * 60 * 1000 || now - updatedAt > DRAFT_TTL_MS) return null;
  if (!validRelativePath(value.qmdPath)) return null;
  if (
    expected &&
    (value.projectId !== expected.projectId ||
      value.chapterId !== expected.chapterId ||
      value.qmdPath !== expected.qmdPath ||
      value.key !== expected.key)
  ) {
    return null;
  }
  if (!Array.isArray(value.submissions) || value.submissions.length > 500) return null;
  let submittedChars = 0;
  const submissions: SubmissionRef[] = [];
  for (const raw of value.submissions) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Partial<SubmissionRef>;
    if (typeof item.id !== 'string' || item.id.length > 120 || typeof item.mode !== 'string' || !SUBMISSION_MODES.has(item.mode)) continue;
    if (typeof item.createdAt !== 'string' || !Number.isFinite(Date.parse(item.createdAt))) continue;
    const entry: SubmissionRef = {
      id: item.id,
      mode: item.mode,
      createdAt: item.createdAt,
    };
    if (item.placement === 'upstream' || item.placement === 'fork') entry.placement = item.placement;
    if (validRepoName(item.owner ?? '')) entry.owner = item.owner;
    if (validRepoName(item.repo ?? '')) entry.repo = item.repo;
    if (validBranchName(item.branch)) entry.branch = item.branch;
    if (validBranchName(item.baseBranch)) entry.baseBranch = item.baseBranch;
    if (typeof item.prNumber === 'number' && Number.isSafeInteger(item.prNumber) && item.prNumber > 0 && item.prNumber <= 2_000_000_000) entry.prNumber = item.prNumber;
    if (typeof item.issueNumber === 'number' && Number.isSafeInteger(item.issueNumber) && item.issueNumber > 0 && item.issueNumber <= 2_000_000_000) entry.issueNumber = item.issueNumber;
    const prUrl = safeGitHubUrl(item.prUrl);
    if (prUrl) entry.prUrl = prUrl;
    const issueUrl = safeGitHubUrl(item.issueUrl);
    if (issueUrl) entry.issueUrl = issueUrl;
    if (typeof item.submittedText === 'string' && item.submittedText.length <= 1_000_000) {
      submittedChars += item.submittedText.length;
      if (submittedChars <= 2_000_000) entry.submittedText = item.submittedText;
    }
    submissions.push(entry);
  }
  const draft: ReviewDraft = {
    key: typeof value.key === 'string' && value.key === draftKey(value.projectId, value.chapterId) ? value.key : draftKey(value.projectId, value.chapterId),
    projectId: value.projectId,
    chapterId: value.chapterId,
    qmdPath: value.qmdPath,
    text: value.text,
    baseText: value.baseText,
    updatedAt: value.updatedAt,
    threadId: value.threadId,
    submissions,
  };
  if (typeof value.login === 'string' && /^[A-Za-z0-9_.-]{1,100}$/.test(value.login)) draft.login = value.login;
  return draft;
}

function focusableIn(root: HTMLElement): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>('button, [href], select, textarea, input, [tabindex]:not([tabindex="-1"])'),
  ).filter((el) => {
    if (el.hasAttribute('disabled') || el.closest('[hidden]') || el.closest('[inert]') || el.tabIndex === -1) return false;
    if (typeof getComputedStyle === 'function') {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
    }
    return true;
  });
}

function restoreFocus(target: HTMLElement | null): void {
  const fallback = fabEl.value;
  const usable =
    target && target.isConnected && target !== document.body && target !== document.documentElement ? target : fallback;
  try {
    (usable ?? fallback)?.focus({ preventScroll: true });
  } catch {
    try {
      fallback?.focus({ preventScroll: true });
    } catch {
      // Ignore focus restoration failures.
    }
  }
}

function syncEditorScroll(): void {
  const editor = editorEl.value;
  const highlight = highlightEl.value;
  if (!editor || !highlight) return;
  highlight.scrollTop = editor.scrollTop;
  highlight.scrollLeft = editor.scrollLeft;
}

function syncSubmissionScroll(): void {
  const title = titleInputEl.value;
  const titleHighlight = titleHighlightEl.value;
  if (title && titleHighlight) titleHighlight.scrollLeft = title.scrollLeft;
  const body = bodyInputEl.value;
  const bodyHighlight = bodyHighlightEl.value;
  if (body && bodyHighlight) {
    bodyHighlight.scrollTop = body.scrollTop;
    bodyHighlight.scrollLeft = body.scrollLeft;
  }
}

const fabEl = ref<HTMLButtonElement | null>(null);
const winEl = ref<HTMLElement | null>(null);
const dialogEl = ref<HTMLDivElement | null>(null);
const editorEl = ref<HTMLTextAreaElement | null>(null);
const highlightEl = ref<HTMLElement | null>(null);
const previewEl = ref<HTMLDivElement | null>(null);
const titleInputEl = ref<HTMLInputElement | null>(null);
const bodyInputEl = ref<HTMLTextAreaElement | null>(null);
const titleHighlightEl = ref<HTMLElement | null>(null);
const bodyHighlightEl = ref<HTMLElement | null>(null);
const confirmEl = ref<HTMLButtonElement | null>(null);
const cancelEl = ref<HTMLButtonElement | null>(null);
const localHelpEl = ref<HTMLDivElement | null>(null);
const localHelpCloseEl = ref<HTMLButtonElement | null>(null);

const s = reactive<ViewState>({
  isOpen: false,
  title: 'Review this book',
  subtitle: 'Read-only preview generated from qmd',
  manifest: null,
  chapter: null,
  draft: null,
  baseQmd: '',
  previewBaseQmd: '',
  qmdText: '',
  previewHtml: '',
  previewStale: false,
  bannerHidden: false,
  loadingChapter: false,
  editorDisabled: true,
  editorPlaceholder: 'Loading qmd source…',
  editorInfo: '',
  previewInfo: '',
  previewAvailable: false,
  hasGateway: false,
  gatewayChecked: false,
  gatewayAvailable: false,
  gatewayOAuthConfigured: true,
  session: null,
  localPreviewAvailable: false,
  selectedPreviewProvider: '',
  repoAccess: null,
  creatingFork: false,
  pullingPr: false,
  submitBusy: false,
  statusMessage: '',
  statusKind: 'info',
  statusLink: null,
  resultLink: null,
  pendingSubmission: null,
  submittingPreview: false,
  previewTitleError: '',
  previewBodyError: '',
  previewError: '',
  previewFallbackUrl: '',
  previewConfirmLabel: 'Confirm & submit',
  previewTitleText: '',
  previewBodyText: '',
  prMenuOpen: false,
  moreMenuOpen: false,
  localHelpOpen: false,
  loadError: '',
  mobilePane: 'source',
  selectedQmdText: '',
});

const store = new DraftStore(draftDatabaseName(typeof config.projectId === 'string' ? config.projectId : 'invalid'));
let configError: string | null = null;
if (typeof config.projectId !== 'string' || !/^[A-Za-z0-9._:-]{1,200}$/.test(config.projectId)) {
  configError = 'Tahrir projectId must be a non-empty identifier';
}
let manifestUrl = window.location.href;
try {
  const resolvedManifest = new URL(config.manifestUrl, window.location.href);
  if (!['http:', 'https:'].includes(resolvedManifest.protocol) || resolvedManifest.username || resolvedManifest.password) {
    throw new Error('protocol');
  }
  if (resolvedManifest.origin !== window.location.origin) throw new Error('origin');
  manifestUrl = resolvedManifest.toString();
} catch {
  configError ??= 'Tahrir manifestUrl must resolve to the same origin as the book page';
}
let previewEndpoint: string | null = config.previewEndpoint ? String(config.previewEndpoint) : null;
let gateway: GatewayClient | null = null;
let notebook: NotebookDocument | null = null;
let initialized = false;
let initPromise: Promise<void> | null = null;
let activeCellIndex: number | null = null;
let candidates: Array<{ block: QmdBlock; score: number }> = [];
let saveTimer: number | null = null;
let previewTimer: number | null = null;
let previewRefreshInFlight: Promise<void> | null = null;
let lastEditorSelection = '';
let previousFocus: HTMLElement | null = null;
let failedChapterId: string | null = null;
let localHelpOpener: HTMLElement | null = null;
let submissionOpener: HTMLElement | null = null;
let chapterVersion = 0;
let activeLoadId = 0;
let chapterAbort: AbortController | null = null;
let previewRunId = 0;

const repo = computed<RepoConfig | null>(() => config.repo ?? s.manifest?.repo ?? null);
const expectedBranch = computed(() => {
  const branch = repo.value?.defaultBranch;
  return branch && validBranchName(branch) ? branch : 'master';
});
const sourceRelease = computed(() => {
  const release = s.manifest?.release;
  return typeof release === 'string' && release ? release : '';
});
const sourceBranch = computed(() => {
  const branch = s.manifest?.branch;
  if (typeof branch === 'string' && branch) return branch;
  return expectedBranch.value;
});
const reviewSourceBlockMessage = computed(() => {
  if (sourceRelease.value) {
    return `This review page is from release ${sourceRelease.value}. Switch to ${expectedBranch.value} first before making a PR.`;
  }
  if (sourceBranch.value !== expectedBranch.value) {
    return `This review page is from branch ${sourceBranch.value}. Switch to ${expectedBranch.value} first before making a PR.`;
  }
  return '';
});
const reviewSourceBlocked = computed(() => Boolean(reviewSourceBlockMessage.value));
const chapterOptions = computed(() => s.manifest?.chapters ?? []);
const showChapterSelect = computed(() => chapterOptions.value.length > 1);
const hasLocalPreview = computed(
  () => s.localPreviewAvailable && Boolean(previewEndpoint) && Boolean(s.session?.authenticated && s.session.csrfToken),
);
const hasLocalChanges = computed(() => s.qmdText !== s.baseQmd);
const canSubmit = computed(() =>
  Boolean(s.chapter && s.draft && !s.loadingChapter && hasLocalChanges.value),
);
const latestPr = computed<SubmissionRef | undefined>(() => {
  const submissions = s.draft?.submissions ?? [];
  for (let i = submissions.length - 1; i >= 0; i -= 1) {
    const item = submissions[i];
    if (item.prNumber && item.branch && item.mode !== 'issue') return item;
  }
  return undefined;
});
const canUpdatePr = computed(() =>
  Boolean(canSubmit.value && latestPr.value && latestPr.value.submittedText !== s.qmdText),
);
const submitDisabled = computed(() => s.submitBusy || !canSubmit.value);
const updateDisabled = computed(() => s.submitBusy || !canUpdatePr.value);
const visibleStatusLink = computed(() => {
  if (!s.statusLink) return null;
  if (s.statusLink.href === s.resultLink?.href) return null;
  return s.statusLink;
});
const forkUrl = computed(() => {
  const fork = s.repoAccess?.fork;
  if (!fork) return '';
  return (
    safeGitHubUrl(fork.htmlUrl) ??
    (fork.fullName?.split('/').every(validRepoName) ? `https://github.com/${fork.fullName}` : '')
  );
});
const editUrl = computed(() => {
  const target = repo.value;
  if (!target || !s.chapter || !validRepoName(target.owner) || !validRepoName(target.name)) return '#';
  const branch = validBranchName(target.defaultBranch) ? target.defaultBranch : 'main';
  return buildEditUrl({ ...target, defaultBranch: branch }, s.chapter.qmdPath);
});
const localHelpRepo = computed(() => {
  const target = repo.value;
  return target && validRepoName(target.owner) && validRepoName(target.name)
    ? `${target.owner}/${target.name}`
    : '';
});
const localHelpFolder = computed(() => {
  const candidate = s.manifest?.bookFolder || (() => {
    const qmdPath = s.chapter?.qmdPath ?? '';
    const slash = qmdPath.lastIndexOf('/');
    return slash > 0 ? qmdPath.slice(0, slash) : '';
  })();
  return candidate && validRelativePath(candidate) ? candidate : '';
});
const localHelpCommand = computed(() => {
  const repoName = localHelpRepo.value || 'owner/book';
  const folder = localHelpFolder.value ? ` --folder ${shellQuote(localHelpFolder.value)}` : '';
  return `bun run local:review -- --repo ${shellQuote(repoName)}${folder}`;
});
const localHelpExecutionCommand = computed(() => `${localHelpCommand.value} --local-execution`);
const repoUrl = computed(() => {
  const target = repo.value;
  return target && validRepoName(target.owner) && validRepoName(target.name)
    ? `https://github.com/${target.owner}/${target.name}`
    : '';
});
const highlightedQmd = computed(() => highlightQmd(s.qmdText));
const highlightedPreviewTitle = computed(() => highlightQmd(s.previewTitleText));
const highlightedPreviewBody = computed(() => highlightQmd(s.previewBodyText));


function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function formatGitHubActionError(error: unknown): string {
  const base = errorMessage(error);
  const lower = base.toLowerCase();
  const hints: string[] = [];
  if (lower.includes('stacked prs are not available for fork')) {
    hints.push(
      'New stacked PR requires write access to the upstream repository. Use Update PR or Submit as issue instead, or ask a maintainer for write access.',
    );
  }
  const scopeRelated =
    lower.includes('could not create a fork') ||
    lower.includes('fork creation') ||
    lower.includes('resource not accessible') ||
    lower.includes('not found') ||
    lower.includes('forbidden') ||
    lower.includes('scope') ||
    lower.includes('permission') ||
    lower.includes('write access');
  if (scopeRelated && !base.includes('public_repo')) {
    hints.push(
      'For private repositories the gateway OAuth scope must include "repo"; for public repositories use "public_repo". If you lack write access, close this preview, click Create fork, and retry. If repository policy disables forks, fork the repository on GitHub manually and retry.',
    );
  }
  return hints.length ? `${base} ${hints.join(' ')}` : base;
}

function escapeHtml(text: string): string {
  const node = document.createElement('div');
  node.textContent = text;
  return node.innerHTML;
}

function setEmptyPreview(text: string): void {
  notebook = null;
  s.previewHtml = `<div class="tahrir-empty">${escapeHtml(text)}</div>`;
}

function applyActiveCellClass(): void {
  const root = previewEl.value;
  if (!root) return;
  root.querySelectorAll<HTMLElement>('.tahrir-cell').forEach((el) => {
    const active = Number(el.dataset.cellIndex) === activeCellIndex;
    el.classList.toggle('tahrir-cell-active', active);
    if (active) el.setAttribute('aria-current', 'true');
    else el.removeAttribute('aria-current');
  });
}

function renderPreview(
  doc: NotebookDocument | null,
  options: { codeNotExecuted?: boolean } = {},
): void {
  notebook = doc;
  s.previewAvailable = Boolean(doc);
  const root = previewEl.value;
  const scrollTop = root?.scrollTop ?? 0;
  const active = shadowActiveElement();
  let focusedCellIndex: number | null = null;
  if (root && active && root.contains(active)) {
    const cell = active.closest<HTMLElement>('.tahrir-cell');
    if (cell?.dataset.cellIndex !== undefined) focusedCellIndex = Number(cell.dataset.cellIndex);
  }
  if (!doc) {
    s.previewHtml = '';
    return;
  }
  const container = document.createElement('div');
  renderNotebook(container, doc, options);
  container.querySelectorAll<HTMLElement>('.tahrir-cell').forEach((el) => {
    const isActive = Number(el.dataset.cellIndex) === activeCellIndex;
    el.classList.toggle('tahrir-cell-active', isActive);
    if (isActive) el.setAttribute('aria-current', 'true');
    else el.removeAttribute('aria-current');
  });
  s.previewHtml = sanitizePreviewMarkup(container.innerHTML);
  window.setTimeout(() => {
    const nextRoot = previewEl.value;
    if (!nextRoot) return;
    nextRoot.scrollTop = scrollTop;
    if (focusedCellIndex !== null && Number.isFinite(focusedCellIndex)) {
      const cell = nextRoot.querySelector<HTMLElement>(`.tahrir-cell[data-cell-index="${focusedCellIndex}"]`);
      if (cell) {
        try {
          cell.focus({ preventScroll: true });
        } catch {
          // Ignore focus restoration failures.
        }
      }
    }
  }, 0);
}

function snapshotDraft(draft: ReviewDraft): ReviewDraft {
  return {
    ...draft,
    submissions: (draft.submissions ?? []).map((item) => ({ ...item })),
  };
}

function resolveManifestUrl(url: string): string {
  if (!validRelativePath(url)) throw new Error('Manifest contains an unsafe asset path');
  const base = new URL(manifestUrl);
  const resolved = new URL(url, base);
  if (
    !['http:', 'https:'].includes(resolved.protocol) ||
    resolved.origin !== base.origin ||
    resolved.username ||
    resolved.password
  ) {
    throw new Error('Manifest asset URL must stay on the manifest origin');
  }
  const baseDir = base.pathname.endsWith('/') ? base.pathname : `${base.pathname.slice(0, base.pathname.lastIndexOf('/') + 1)}`;
  if (!resolved.pathname.startsWith(baseDir)) throw new Error('Manifest asset URL escapes the review directory');
  let relativePath: string;
  try {
    relativePath = decodeURIComponent(resolved.pathname.slice(baseDir.length));
  } catch {
    throw new Error('Manifest asset URL has invalid encoding');
  }
  const segments = relativePath.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.startsWith('.'))) {
    throw new Error('Manifest asset URL contains an unsafe path segment');
  }
  return resolved.toString();
}

function repoFullName(targetRepo: RepoConfig): string {
  return `${targetRepo.owner}/${targetRepo.name}`;
}

function pickInitialChapter(): ChapterRef {
  const chapters = s.manifest?.chapters ?? [];
  const path = window.location.pathname;
  const byHtml = chapters.find(
    (chapter) => chapter.htmlPath && (path.endsWith(`/${chapter.htmlPath}`) || path === `/${chapter.htmlPath}`),
  );
  if (byHtml) return byHtml;
  const file = path.split('/').pop() || '';
  const byFile = chapters.find((chapter) => chapter.htmlPath && chapter.htmlPath.split('/').pop() === file);
  return byFile ?? chapters[0];
}

function setupGateway(): void {
  if (!config.gatewayUrl) {
    gateway = null;
    previewEndpoint = null;
    s.hasGateway = false;
    s.gatewayAvailable = false;
    s.gatewayChecked = true;
    return;
  }
  try {
    gateway = new GatewayClient(config.gatewayUrl);
    previewEndpoint = normalizePreviewEndpoint(previewEndpoint, gateway.origin);
    s.hasGateway = true;
  } catch (error) {
    gateway = null;
    previewEndpoint = null;
    s.hasGateway = false;
    s.gatewayAvailable = false;
    s.gatewayChecked = true;
    setStatus(`Invalid gateway URL: ${errorMessage(error)}`, 'error');
  }
}

function setStatus(message: string, kind: StatusKindLocal = 'info', link: StatusLink | null = null): void {
  const safeHref = link ? safeGitHubUrl(link.href) : null;
  const safeLink = safeHref && link ? { href: safeHref, label: link.label } : null;
  s.statusMessage = message;
  s.statusKind = kind;
  s.statusLink = safeLink;
  flushView();
}

function renderControls(busy = false): void {
  s.submitBusy = busy;
  flushView();
}

function renderAccount(): void {
  // Account UI is rendered reactively from state.
}

function renderMoreMenu(): void {
  // Menus are rendered reactively from state.
}

function renderResultLink(): void {
  // Result link is rendered reactively from state.
}

function renderCandidates(): void {
  // Matching chooses the best source block directly.
}

function populateChapters(): void {
  // Chapter options are rendered reactively from state.
}

function updateHeader(): void {
  if (!s.manifest || !s.chapter) return;
  s.title = config.title || s.manifest.bookTitle || 'Review this book';
  s.subtitle = `${s.chapter.title} · source editable, preview read-only`;
}

function sourceLineCount(text: string): number {
  if (!text) return 0;
  const normalized = text.replace(/\r\n?/g, '\n');
  const withoutFinalNewline = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
  if (!withoutFinalNewline) return 1;
  return withoutFinalNewline.split('\n').length;
}

function updateEditorInfo(): void {
  if (!s.draft) return;
  const lines = sourceLineCount(s.qmdText);
  const changed = s.qmdText !== s.baseQmd;
  s.editorInfo = `${lines} lines · ${changed ? 'edited' : 'unchanged'}`;
}

function updatePreviewInfo(): void {
  if (!notebook) {
    s.previewInfo = 'No preview';
    return;
  }
  s.previewInfo = `${notebook.cells.length} cells`;
}

function updateBanner(): void {
  s.bannerHidden = false;
}

function findPreviewElementForText(text: string): HTMLElement | null {
  const root = previewEl.value;
  if (!root) return null;
  const raw = text.trim();
  if (!raw) return null;
  const threshold = tokenize(raw).length <= 2 ? 0.85 : 0.5;
  const candidates = Array.from(
    root.querySelectorAll<HTMLElement>(
      '.tahrir-markdown-body p, .tahrir-markdown-body li, .tahrir-markdown-body h1, .tahrir-markdown-body h2, .tahrir-markdown-body h3, .tahrir-markdown-body h4, .tahrir-markdown-body h5, .tahrir-markdown-body h6, .tahrir-markdown-body blockquote, .tahrir-markdown-body table, .tahrir-code-source, .tahrir-output-text, .tahrir-output-html, .tahrir-raw-cell, .tahrir-math-display',
    ),
  );
  let best: HTMLElement | null = null;
  let bestScore = 0;
  for (const candidate of candidates) {
    const content = candidate.textContent?.trim() ?? '';
    if (!content) continue;
    const score = similarity(raw, content);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return bestScore >= threshold ? best : null;
}

function findPreviewElementForBlock(block: QmdBlock): HTMLElement | null {
  const root = previewEl.value;
  if (!root) return null;
  const nodes = Array.from(
    root.querySelectorAll<HTMLElement>(
      '.tahrir-markdown-body p, .tahrir-markdown-body li, .tahrir-markdown-body h1, .tahrir-markdown-body h2, .tahrir-markdown-body h3, .tahrir-markdown-body h4, .tahrir-markdown-body h5, .tahrir-markdown-body h6, .tahrir-markdown-body blockquote, .tahrir-markdown-body table, .tahrir-code-source, .tahrir-output-text, .tahrir-output-html, .tahrir-raw-cell, .tahrir-math-display',
    ),
  );
  let best: HTMLElement | null = null;
  let bestScore = -1;
  for (const node of nodes) {
    const content = node.textContent?.trim() ?? '';
    if (!content) continue;
    const result = matchTextToQmd(content, s.qmdText);
    if (!result.best) continue;
    const bestBlock = result.best.block;
    const matchesBlock =
      bestBlock.id === block.id ||
      (bestBlock.startLine <= block.endLine && bestBlock.endLine >= block.startLine);
    if (!matchesBlock) continue;
    const score = result.best.score - (result.status === 'ambiguous' ? 0.01 : 0);
    if (score > bestScore) {
      best = node;
      bestScore = score;
    }
  }
  if (best) return best;
  if (block.type === 'heading') {
    const anchor = qmdHeadingAnchor(block.raw);
    const headings = Array.from(root.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6'));
    const found = headings.find((heading) => heading.dataset.anchorId === anchor || heading.dataset.anchorId === headingSlug(qmdHeadingText(block.raw)));
    if (found) return found;
  }
  if (block.type === 'code') {
    const code = block.raw
      .split('\n')
      .filter((line) => !/^\s*```/.test(line))
      .join('\n')
      .trim();
    if (code) {
      const match = Array.from(root.querySelectorAll<HTMLElement>('.tahrir-code-source')).find((item) =>
        (item.textContent ?? '').trim().includes(code),
      );
      if (match) return match;
    }
  }
  return null;
}

function activatePreviewElement(element: HTMLElement): void {
  const cell = element.closest<HTMLElement>('.tahrir-cell');
  if (!cell || cell.dataset.cellIndex === undefined) return;
  const index = Number(cell.dataset.cellIndex);
  if (Number.isNaN(index)) return;
  setActiveCell(index);
  scrollPreviewElement(element, cell);
}

function scrollPreviewElement(element: HTMLElement, fallbackCell?: HTMLElement): void {
  const root = previewEl.value;
  if (!root) return;
  const previewRect = root.getBoundingClientRect();
  const elementRect = element.getBoundingClientRect();
  if (previewRect.height > 0 && elementRect.height > 0) {
    root.scrollTop = Math.max(0, root.scrollTop + elementRect.top - previewRect.top - 14);
    return;
  }
  if (typeof element.scrollIntoView === 'function') {
    element.scrollIntoView({ block: 'start' });
    return;
  }
  if (fallbackCell) scrollPreviewCell(fallbackCell);
}

function scrollPreviewCell(cell: HTMLElement): void {
  const root = previewEl.value;
  if (!root) return;
  const previewRect = root.getBoundingClientRect();
  const cellRect = cell.getBoundingClientRect();
  if (previewRect.height > 0 && cellRect.height > 0) {
    root.scrollTop = Math.max(0, root.scrollTop + cellRect.top - previewRect.top - 12);
  }
}

function setActiveCell(index: number | null): void {
  activeCellIndex = index;
  applyActiveCellClass();
}

function captureEditorSelection(): void {
  const el = editorEl.value;
  if (!el) return;
  const text = el.value.slice(el.selectionStart, el.selectionEnd).trim();
  s.selectedQmdText = text;
}

function syncPreviewToEditorPointer(): void {
  const el = editorEl.value;
  if (!el || !s.chapter) return;
  const selected = el.value.slice(el.selectionStart, el.selectionEnd).trim();
  if (selected) {
    const direct = findPreviewElementForText(selected);
    if (direct) {
      activatePreviewElement(direct);
      setStatus('Synced preview to highlighted source text.', 'success');
      return;
    }
  }
  const offset = Math.max(0, Math.min(el.selectionStart, s.qmdText.length));
  const line = s.qmdText.slice(0, offset).split('\n').length;
  const blocks = parseQmdBlocks(s.qmdText);
  if (!blocks.length) return;
  let block = blocks.find((item) => line >= item.startLine && line <= item.endLine);
  if (!block) {
    let bestDist = Infinity;
    for (const item of blocks) {
      const dist = line < item.startLine ? item.startLine - line : line > item.endLine ? line - item.endLine : 0;
      if (dist < bestDist) {
        bestDist = dist;
        block = item;
      }
    }
  }
  if (!block) return;
  const target = findPreviewElementForBlock(block);
  if (!target) {
    setStatus(`No preview location matched source line ${line}.`, 'info');
    return;
  }
  activatePreviewElement(target);
  setStatus(`Synced preview to source line ${line}.`, 'success');
}

function currentPageAnchor(): string {
  const hash = window.location.hash.replace(/^#/, '');
  if (hash) {
    try {
      return decodeURIComponent(hash).trim();
    } catch {
      return hash.trim();
    }
  }
  const headings = Array.from(
    document.querySelectorAll<HTMLElement>(
      '#quarto-document-content h1, #quarto-document-content h2, #quarto-document-content h3, #quarto-document-content h4, #quarto-document-content h5, #quarto-document-content h6',
    ),
  );
  let anchor = '';
  for (const heading of headings) {
    const id =
      heading.id ||
      heading.dataset.anchorId ||
      heading.querySelector<HTMLElement>('span[id]')?.id ||
      heading.closest('section[id]')?.id ||
      '';
    if (!id) continue;
    if (heading.getBoundingClientRect().top <= 140) anchor = id;
    else break;
  }
  return anchor;
}

function findQmdHeadingBlock(anchor: string): QmdBlock | null {
  const normalized = anchor.trim().toLowerCase();
  if (!normalized) return null;
  const headings = parseQmdBlocks(s.qmdText).filter((block) => block.type === 'heading');
  for (const block of headings) {
    if (qmdHeadingAnchor(block.raw).toLowerCase() === normalized) return block;
  }
  return null;
}

function findPreviewHeading(block: QmdBlock): HTMLElement | null {
  const root = previewEl.value;
  if (!root) return null;
  const headingText = qmdHeadingText(block.raw);
  const slug = headingSlug(headingText);
  const headings = Array.from(root.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6'));
  return headings.find((heading) => heading.dataset.anchorId === slug) ?? null;
}

function navigateToAnchor(anchor: string): boolean {
  const block = findQmdHeadingBlock(anchor);
  if (!block) return false;
  selectQmdBlock(block, false, true);
  const headingEl = findPreviewHeading(block);
  if (headingEl) {
    const cell = headingEl.closest<HTMLElement>('.tahrir-cell');
    if (cell && cell.dataset.cellIndex !== undefined) {
      const parsed = Number(cell.dataset.cellIndex);
      if (!Number.isNaN(parsed)) setActiveCell(parsed);
      scrollPreviewCell(cell);
    }
  }
  setStatus(`Opened section “${qmdHeadingText(block.raw)}” in source and preview.`, 'success');
  return true;
}

function navigateToCurrentPageSection(): void {
  if (!s.chapter || !s.draft || s.loadingChapter) return;
  const anchor = currentPageAnchor();
  if (!anchor) return;
  navigateToAnchor(anchor);
}

function selectQmdBlock(block: QmdBlock, focus: boolean, revealSource = false): void {
  const el = editorEl.value;
  if (!el) return;
  if (revealSource && s.mobilePane !== 'source') {
    s.mobilePane = 'source';
    flushView();
  }
  const start = lineStartOffset(s.qmdText, block.startLine);
  const end = Math.min(s.qmdText.length, start + block.raw.length);
  if (focus) {
    if (revealSource && s.mobilePane === 'source') {
      window.setTimeout(() => {
        const nextEditor = editorEl.value;
        if (nextEditor) {
          try {
            nextEditor.focus({ preventScroll: true });
          } catch {
            // Ignore focus failures while panes update.
          }
        }
      }, 0);
    } else {
      el.focus({ preventScroll: true });
    }
  }
  el.setSelectionRange(start, end);
  const lineHeight = 20.8;
  el.scrollTop = Math.max(0, (block.startLine - 4) * lineHeight);
  el.scrollLeft = 0;
  syncEditorScroll();
  captureEditorSelection();
}

function jumpToBlock(candidate: { block: QmdBlock; score: number }, revealSource = true): void {
  const block = candidate.block;
  selectQmdBlock(block, true, revealSource);
  s.editorInfo = `Opened lines ${block.startLine}–${block.endLine}`;
}

function handleMatch(result: MatchResult, _cellIndex: number, _text: string): void {
  if (result.best && (result.status === 'matched' || result.status === 'ambiguous')) {
    candidates = [];
    jumpToBlock(result.best, true);
    setStatus(
      `Opened source at lines ${result.best.block.startLine}–${result.best.block.endLine} (${Math.round(result.best.score * 100)}% match).`,
      'success',
    );
    return;
  }
  candidates = [];
  setStatus('Source unavailable: no match found.', 'error');
}

function chooseCandidate(index: number): void {
  const candidate = candidates[index];
  if (!candidate) return;
  jumpToBlock(candidate, true);
  candidates = [];
  setStatus(
    `Opened source at lines ${candidate.block.startLine}–${candidate.block.endLine} (${Math.round(candidate.score * 100)}% match).`,
    'success',
  );
}

function onEditorSelectionGesture(): void {
  const el = editorEl.value;
  if (!el) return;
  const start = el.selectionStart;
  const end = el.selectionEnd;
  const text = el.value.slice(start, end).trim();
  s.selectedQmdText = text;
  if (end <= start) return;
  if (!text || text === lastEditorSelection) return;
  lastEditorSelection = text;
  const target = findPreviewElementForText(text);
  if (!target) return;
  activatePreviewElement(target);
  setStatus('Matched selected source text to the preview cell.', 'success');
}

function onEditorClick(): void {
  captureEditorSelection();
}

function onEditorDoubleClick(): void {
  captureEditorSelection();
  const el = editorEl.value;
  if (!el) return;
  const selected = el.value.slice(el.selectionStart, el.selectionEnd).trim();
  if (selected) {
    const target = findPreviewElementForText(selected);
    if (target) {
      activatePreviewElement(target);
      setStatus('Synced preview to highlighted source text.', 'success');
      return;
    }
  }
  syncPreviewToEditorPointer();
}

function cellSourceText(source: string | string[]): string {
  return Array.isArray(source) ? source.join('') : source;
}

function invalidateChangedCodeOutputs(): void {
  if (!notebook || s.selectedPreviewProvider) return;
  const currentCodeCells = buildMarkdownOnlyNotebook(s.qmdText, null).cells.filter(
    (cell) => cell.cell_type === 'code',
  );
  const remaining = new Map<string, number>();
  for (const cell of currentCodeCells) {
    const source = cellSourceText(cell.source).trim();
    remaining.set(source, (remaining.get(source) ?? 0) + 1);
  }
  let changed = false;
  const cells = notebook.cells.map((cell) => {
    if (cell.cell_type !== 'code') return cell;
    const source = cellSourceText(cell.source).trim();
    const count = remaining.get(source) ?? 0;
    if (count > 0) {
      remaining.set(source, count - 1);
      return cell;
    }
    if ((cell.outputs?.length ?? 0) > 0) {
      changed = true;
      return { ...cell, outputs: [] };
    }
    return cell;
  });
  if (!changed) return;
  renderPreview({ ...notebook, cells }, { codeNotExecuted: true });
}

function onEditorInput(): void {
  const el = editorEl.value;
  if (!el || !s.draft) return;
  s.qmdText = el.value;
  captureEditorSelection();
  s.previewStale = s.qmdText !== s.previewBaseQmd;
  s.draft.text = s.qmdText;
  s.draft.updatedAt = new Date().toISOString();
  if (s.session?.login) s.draft.login = s.session.login;
  invalidateChangedCodeOutputs();
  updateEditorInfo();
  updateBanner();
  queueSave();
  resetAutoPreviewTimer();
  flushView();
}

function onChapterChange(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  void switchChapter(value);
}

function onProviderChange(event: Event): void {
  selectPreviewProvider((event.target as HTMLSelectElement).value);
}

function queueSave(): void {
  if (!s.draft) return;
  if (saveTimer !== null) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    saveTimer = null;
    void saveDraft(true);
  }, 350);
}

async function saveDraft(quiet = false): Promise<boolean> {
  if (!s.draft) return true;
  try {
    s.draft.updatedAt = new Date().toISOString();
    await store.put(snapshotDraft(s.draft));
    if (!quiet) {
      const time = new Date(s.draft.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setStatus(`Saved at ${time}.`, 'info');
    }
    return true;
  } catch (error) {
    setStatus(`Unable to save local draft: ${errorMessage(error)}`, 'error');
    return false;
  }
}

let saveInFlight: Promise<boolean> | null = null;

async function flushSave(): Promise<boolean> {
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (saveInFlight) await saveInFlight;
  const pending = saveDraft(true).finally(() => {
    if (saveInFlight === pending) saveInFlight = null;
  });
  saveInFlight = pending;
  return await pending;
}

async function loadChapter(chapterId: string): Promise<void> {
  if (!s.manifest) return;
  const chapter = s.manifest.chapters.find((item) => item.id === chapterId) ?? s.manifest.chapters[0];
  if (!chapter) return;
  const loadId = ++activeLoadId;
  chapterVersion += 1;
  previewRunId += 1;
  previewRefreshInFlight = null;
  clearAutoPreviewTimer();
  chapterAbort?.abort();
  const controller = new AbortController();
  chapterAbort = controller;
  const previous = s.chapter
    ? {
        chapter: s.chapter,
        draft: s.draft,
        baseQmd: s.baseQmd,
        previewBaseQmd: s.previewBaseQmd,
        qmdText: s.qmdText,
        previewHtml: s.previewHtml,
        previewStale: s.previewStale,
        previewAvailable: s.previewAvailable,
        editorDisabled: s.editorDisabled,
        editorPlaceholder: s.editorPlaceholder,
        editorInfo: s.editorInfo,
        previewInfo: s.previewInfo,
        bannerHidden: s.bannerHidden,
        resultLink: s.resultLink,
        notebook,
        activeCellIndex,
        selectedQmdText: s.selectedQmdText,
      }
    : null;
  s.loadingChapter = true;
  s.loadError = '';
  s.prMenuOpen = false;
  s.moreMenuOpen = false;
  s.chapter = chapter;
  s.draft = null;
  s.resultLink = null;
  activeCellIndex = null;
  notebook = null;
  candidates = [];
  lastEditorSelection = '';
  s.selectedQmdText = '';
  s.editorDisabled = true;
  s.editorPlaceholder = 'Loading qmd source…';
  s.qmdText = '';
  s.previewAvailable = false;
  setEmptyPreview('Loading preview…');
  s.previewInfo = 'Loading…';
  s.editorInfo = '';
  s.bannerHidden = true;
  setStatus(`Loading ${chapter.title}…`, 'info');
  updateHeader();
  renderAccount();
  renderControls();

  try {
    const qmdUrl = resolveManifestUrl(chapter.qmdUrl);
    const ipynbUrl = resolveManifestUrl(chapter.ipynbUrl);
    const qmd = await fetchText(qmdUrl, controller.signal);
    if (loadId !== activeLoadId) return;
    s.previewBaseQmd = qmd;
    let parsedNotebook: NotebookDocument | null = null;
    try {
      const ipynb = await fetchJson<unknown>(ipynbUrl, controller.signal);
      if (loadId !== activeLoadId) return;
      parsedNotebook = parseNotebook(ipynb);
    } catch (error) {
      if (loadId !== activeLoadId) return;
      if (controller.signal.aborted) throw error;
      parsedNotebook = null;
    }
    notebook = parsedNotebook;

    const key = draftKey(config.projectId, chapter.id);
    const rawDraft = await store.get(key);
    if (loadId !== activeLoadId) return;
    let draft = safeDraft(rawDraft ?? null, {
      projectId: config.projectId,
      chapterId: chapter.id,
      qmdPath: chapter.qmdPath,
      key,
    });
    if (rawDraft && !draft) {
      try {
        await store.delete(key);
      } catch {
        // Ignore cleanup failures for invalid or expired drafts.
      }
    }
    if (!draft) {
      draft = {
        key,
        projectId: config.projectId,
        chapterId: chapter.id,
        qmdPath: chapter.qmdPath,
        text: qmd,
        baseText: qmd,
        updatedAt: new Date().toISOString(),
        threadId: makeThreadId(),
        login: s.session?.login,
        submissions: [],
      };
    }
    if (loadId !== activeLoadId || s.chapter?.id !== chapter.id) return;
    s.draft = draft;
    s.baseQmd = draft.baseText || qmd;
    s.qmdText = draft.text;
    s.editorDisabled = false;
    s.editorPlaceholder = '';
    s.previewStale = Boolean(parsedNotebook) && s.qmdText !== s.previewBaseQmd;
    if (editorEl.value) {
      editorEl.value.disabled = false;
      editorEl.value.placeholder = '';
      editorEl.value.value = s.qmdText;
    }

    if (parsedNotebook) {
      renderPreview(parsedNotebook, { codeNotExecuted: !s.selectedPreviewProvider });
    } else {
      setEmptyPreview('Preview unavailable. You can still edit and hand off your changes.');
    }
    updateEditorInfo();
    updatePreviewInfo();
    updateBanner();
    restoreResultLink();
    renderAccount();
    renderControls();
    if (parsedNotebook) {
      setStatus(
        s.baseQmd !== s.previewBaseQmd
          ? 'Draft loaded. The published source changed since this draft started; discard the draft or check your changes before submitting.'
          : s.qmdText !== s.baseQmd
            ? 'Draft restored. Preview needs a refresh.'
            : 'Click a preview cell to jump to its source. Ctrl/⌘+S saves and refreshes the preview.',
        'info',
      );
    } else {
      setStatus('Source loaded, but the preview is unavailable.', 'info');
    }
    failedChapterId = null;
    s.loadError = '';
    updateHeader();
    navigateToCurrentPageSection();
  } catch (error) {
    if (loadId !== activeLoadId) return;
    const message = `Unable to load chapter “${chapter.title}”: ${errorMessage(error)}`;
    if (previous) {
      s.chapter = previous.chapter;
      s.draft = previous.draft;
      s.baseQmd = previous.baseQmd;
      s.previewBaseQmd = previous.previewBaseQmd;
      s.qmdText = previous.qmdText;
      s.previewHtml = previous.previewHtml;
      s.previewStale = previous.previewStale;
      s.previewAvailable = previous.previewAvailable;
      s.editorDisabled = previous.editorDisabled;
      s.editorPlaceholder = previous.editorPlaceholder;
      s.editorInfo = previous.editorInfo;
      s.previewInfo = previous.previewInfo;
      s.bannerHidden = false;
      s.resultLink = previous.resultLink;
      renderResultLink();
      notebook = previous.notebook;
      activeCellIndex = previous.activeCellIndex;
      s.selectedQmdText = previous.selectedQmdText;
      if (editorEl.value) {
        editorEl.value.disabled = previous.editorDisabled;
        editorEl.value.placeholder = previous.editorPlaceholder;
        editorEl.value.value = previous.qmdText;
      }
      updateHeader();
    } else {
      s.draft = null;
      s.qmdText = '';
      notebook = null;
      s.editorDisabled = true;
      s.editorPlaceholder = 'Unable to load qmd source';
      setEmptyPreview('Unable to load the chapter preview.');
      s.previewInfo = 'Unavailable';
      s.previewAvailable = false;
      s.bannerHidden = false;
    }
    failedChapterId = chapter.id;
    s.loadError = message;
    setStatus(message, 'error');
  } finally {
    if (loadId === activeLoadId) {
      s.loadingChapter = false;
      chapterAbort = null;
      resetAutoPreviewTimer();
      flushView();
    }
  }
}

const FETCH_TIMEOUT_MS = 20_000;

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  externalSignal?: AbortSignal,
  timeoutMs = FETCH_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  if (externalSignal?.aborted) controller.abort();
  else externalSignal?.addEventListener('abort', onAbort, { once: true });
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (timedOut) throw new Error('Request timed out');
    if (externalSignal?.aborted) throw new Error('Request cancelled');
    throw error;
  } finally {
    window.clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onAbort);
  }
}

async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetchWithTimeout(
    url,
    { cache: 'no-store', credentials: 'omit', redirect: 'error' },
    signal,
  );
  if (!response.ok) throw new Error(`Request failed (${response.status}) for ${url}`);
  return (await response.json()) as T;
}

async function fetchText(url: string, signal?: AbortSignal): Promise<string> {
  const response = await fetchWithTimeout(
    url,
    { cache: 'no-store', credentials: 'omit', redirect: 'error' },
    signal,
  );
  if (!response.ok) throw new Error(`Request failed (${response.status}) for ${url}`);
  return await response.text();
}

async function switchChapter(chapterId: string): Promise<void> {
  if (s.loadingChapter || s.chapter?.id === chapterId) return;
  if (!(await flushSave())) {
    setStatus('Unable to save the current draft; chapter switch cancelled.', 'error');
    return;
  }
  candidates = [];
  await loadChapter(chapterId);
}

async function refreshGatewaySession(): Promise<void> {
  if (!gateway) return;
  s.gatewayChecked = false;
  try {
    const health = await gateway.health();
    s.gatewayAvailable = true;
    s.gatewayOAuthConfigured = health.oauthConfigured !== false;
    s.localPreviewAvailable =
      health.localPreview === true && Boolean(previewEndpoint) && isLoopbackUrl(previewEndpoint);
    if (!s.localPreviewAvailable) s.selectedPreviewProvider = '';
    if (!s.gatewayOAuthConfigured) {
      s.session = { authenticated: false };
      s.gatewayChecked = true;
      setStatus('GitHub login is not configured yet. Manual handoff is available below.', 'info');
    } else {
      s.session = await gateway.session();
      s.gatewayChecked = true;
      if (!s.session.authenticated) s.selectedPreviewProvider = '';
      if (s.session.authenticated && s.session.login && s.draft) {
        s.draft.login = s.session.login;
        queueSave();
      }
    }
  } catch (error) {
    s.session = null;
    s.gatewayAvailable = false;
    s.gatewayChecked = true;
    setStatus(
      `GitHub login is unavailable right now. Local editing and manual handoff still work. (${errorMessage(error)})`,
      'error',
    );
  }
  renderAccount();
  renderControls();
  if (s.session?.authenticated) void refreshRepoAccess();
}

async function refreshRepoAccess(): Promise<void> {
  const targetRepo = repo.value;
  if (!gateway || !s.session?.authenticated || !targetRepo) {
    s.repoAccess = null;
    renderControls();
    return;
  }
  try {
    s.repoAccess = await gateway.repositoryAccess(repoFullName(targetRepo));
  } catch (error) {
    s.repoAccess = null;
    const message = formatGitHubActionError(error);
    setStatus(message, 'error');
  } finally {
    renderControls();
  }
}

async function pullLatestPr(): Promise<void> {
  const latest = latestPr.value;
  const targetRepo = repo.value;
  const chapter = s.chapter;
  if (s.loadingChapter || !s.draft || !s.chapter || s.draft.chapterId !== s.chapter.id) return;
  if (!latest || !latest.prNumber || !targetRepo || !chapter || !gateway || !s.session?.authenticated) {
    setStatus('Sign in and create a PR before pulling changes.', 'error');
    return;
  }
  if (s.pullingPr) return;
  const version = chapterVersion;
  const draftRef = s.draft;
  if (latest.submittedText !== undefined && latest.submittedText !== s.qmdText) {
    const confirmed =
      typeof window.confirm === 'function'
        ? window.confirm(`Pull PR #${latest.prNumber} and replace your local edits?`)
        : false;
    if (!confirmed) {
      setStatus('Pull cancelled.', 'info');
      return;
    }
  }
  s.pullingPr = true;
  renderControls();
  setStatus(`Pulling PR #${latest.prNumber}…`, 'info');
  try {
    const result = await gateway.pullPr({
      repo: repoFullName(targetRepo),
      prNumber: latest.prNumber,
      paths: [chapter.qmdPath],
    });
    if (version !== chapterVersion || s.chapter?.id !== chapter.id || s.draft !== draftRef || s.loadingChapter) {
      setStatus('Pulled PR response ignored because the chapter changed.', 'info');
      return;
    }
    const file = result.files.find((item) => item.path === chapter.qmdPath);
    if (!file) throw new Error(`PR #${latest.prNumber} does not contain ${chapter.qmdPath}`);
    if (saveTimer !== null) {
      window.clearTimeout(saveTimer);
      saveTimer = null;
    }
    s.qmdText = file.content;
    if (editorEl.value) editorEl.value.value = file.content;
    if (s.draft) {
      s.draft.text = file.content;
      s.draft.updatedAt = new Date().toISOString();
      latest.submittedText = file.content;
      await saveDraft(true);
    }
    s.previewStale = s.qmdText !== s.previewBaseQmd;
    candidates = [];
    setActiveCell(null);
    updateEditorInfo();
    updateBanner();
    renderControls();
    if (previewEndpoint && version === chapterVersion && s.chapter?.id === chapter.id && s.draft === draftRef) {
      await refreshPreview();
    }
    if (version !== chapterVersion || s.chapter?.id !== chapter.id || s.draft !== draftRef) return;
    updateEditorInfo();
    updateBanner();
    const shortCommit = result.commitSha ? result.commitSha.slice(0, 7) : '';
    if (s.previewStale) {
      setStatus(
        `Pulled PR #${latest.prNumber}${shortCommit ? ` (${shortCommit})` : ''}. Preview needs a refresh.`,
        'info',
      );
    } else {
      setStatus(`Pulled PR #${latest.prNumber}${shortCommit ? ` (${shortCommit})` : ''}.`, 'success');
    }
    resetAutoPreviewTimer();
  } catch (error) {
    if (error instanceof GatewayError && error.status === 401) {
      s.session = null;
      s.repoAccess = null;
      await refreshGatewaySession();
    }
    setStatus(formatGitHubActionError(error), 'error');
  } finally {
    s.pullingPr = false;
    renderControls();
  }
}

async function createFork(): Promise<void> {
  const targetRepo = repo.value;
  if (!targetRepo || !gateway || !s.session?.authenticated) {
    setStatus('Sign in with GitHub before creating a fork.', 'error');
    return;
  }
  if (s.creatingFork) return;
  s.creatingFork = true;
  renderControls();
  setStatus('Creating your GitHub fork…', 'info');
  try {
    const fork: GatewayFork = await gateway.createFork(repoFullName(targetRepo));
    s.repoAccess = {
      repo: repoFullName(targetRepo),
      canPush: s.repoAccess?.canPush ?? false,
      fork: { owner: fork.owner, repo: fork.repo, fullName: fork.fullName, htmlUrl: fork.htmlUrl },
    };
    renderControls();
    const forkHref = safeGitHubUrl(fork.htmlUrl);
    setStatus(
      fork.created ? `Fork ready: ${fork.fullName}. You can now create a PR.` : `Using your existing fork: ${fork.fullName}.`,
      'success',
      forkHref ? { href: forkHref, label: `Open ${fork.fullName}` } : null,
    );
  } catch (error) {
    const message = formatGitHubActionError(error);
    renderControls();
    setStatus(message, 'error');
  } finally {
    s.creatingFork = false;
    renderControls();
  }
}

function clearAutoPreviewTimer(): void {
  if (previewTimer !== null) {
    window.clearTimeout(previewTimer);
    previewTimer = null;
  }
}

function resetAutoPreviewTimer(): void {
  clearAutoPreviewTimer();
  if (!s.isOpen) return;
  previewTimer = window.setTimeout(() => {
    previewTimer = null;
    void runAutoPreview();
  }, AUTO_PREVIEW_MS);
}

async function runAutoPreview(): Promise<void> {
  if (!s.isOpen) return;
  if (
    s.loadingChapter ||
    !s.chapter ||
    !s.draft ||
    s.pendingSubmission ||
    s.submittingPreview ||
    previewRefreshInFlight ||
    s.qmdText === s.previewBaseQmd
  ) {
    resetAutoPreviewTimer();
    return;
  }
  await refreshPreview(false, true);
}

async function saveAndPreview(): Promise<void> {
  if (!s.chapter || !s.draft || s.loadingChapter || s.draft.chapterId !== s.chapter.id) return;
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (!(await flushSave())) {
    setStatus('Unable to save the local draft; preview refresh cancelled.', 'error');
    return;
  }
  await refreshPreview();
}

async function refreshPreview(forceRender = false, silent = false): Promise<void> {
  if (s.loadingChapter || !s.chapter || !s.draft || s.draft.chapterId !== s.chapter.id) return;
  resetAutoPreviewTimer();
  const version = chapterVersion;
  const draftRef = s.draft;
  if (previewRefreshInFlight) {
    await previewRefreshInFlight;
    resetAutoPreviewTimer();
    if (forceRender && version === chapterVersion && s.draft === draftRef) await refreshPreview(true, silent);
    return;
  }
  const runId = ++previewRunId;
  const run = doRefreshPreview(forceRender, silent).finally(() => {
    if (runId === previewRunId) {
      previewRefreshInFlight = null;
      resetAutoPreviewTimer();
    }
  });
  previewRefreshInFlight = run;
  await run;
}

async function doRefreshPreview(forceRender = false, silent = false): Promise<void> {
  if (!s.chapter || !s.draft || s.loadingChapter || s.draft.chapterId !== s.chapter.id) return;
  const version = chapterVersion;
  const chapterId = s.chapter.id;
  const draftRef = s.draft;
  const stale = () =>
    version !== chapterVersion || s.chapter?.id !== chapterId || s.draft !== draftRef || s.loadingChapter;
  const setRefreshError = (message: string) => {
    if (!silent || s.statusMessage !== message) setStatus(message, 'error');
  };
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (!(await flushSave())) {
    setStatus('Unable to save the local draft; preview refresh cancelled.', 'error');
    return;
  }
  if (stale()) return;

  const localConfigured = Boolean(previewEndpoint);
  const authenticatedForPreview = Boolean(s.session?.authenticated && s.session.csrfToken);
  if (previewEndpoint && s.selectedPreviewProvider && !authenticatedForPreview) {
    s.selectedPreviewProvider = '';
    flushView();
  }
  const localExecution = Boolean(previewEndpoint && s.selectedPreviewProvider && authenticatedForPreview);
  const needsPreview = s.qmdText !== s.previewBaseQmd;
  const codeChanged = needsPreview && !executableCodeBlocksEqual(s.qmdText, s.previewBaseQmd);

  if (localConfigured && !needsPreview && !forceRender) {
    updatePreviewInfo();
    if (!silent) setStatus('Saved. Preview up to date.', 'success');
    return;
  }

  if (needsPreview && !codeChanged && !forceRender) {
    await applyMarkdownOnlyPreview(false, silent);
    return;
  }

  if (!localExecution) {
    await applyMarkdownOnlyPreview(codeChanged || forceRender, silent);
    return;
  }

  if (localExecution && previewEndpoint) {
    if (!gateway || new URL(previewEndpoint).origin !== gateway.origin) {
      previewEndpoint = null;
      s.selectedPreviewProvider = '';
      flushView();
      await applyMarkdownOnlyPreview(codeChanged || forceRender, silent);
      return;
    }
    if (!silent) setStatus('Saved. Updating preview…', 'info');
    s.previewInfo = 'Updating preview…';
    let response: Response;
    try {
      response = await fetchWithTimeout(
        previewEndpoint,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(s.session?.csrfToken ? { 'X-Tahrir-CSRF': s.session.csrfToken } : {}),
          },
          body: JSON.stringify({
            qmd: s.qmdText,
          }),
          credentials: 'include',
          redirect: 'error',
        },
        undefined,
        40_000,
      );
    } catch (error) {
      if (stale()) return;
      updatePreviewInfo();
      setRefreshError(`Saved, but preview refresh failed: ${errorMessage(error)}`);
      return;
    }
    if (stale()) return;

    if (response.ok) {
      try {
        const parsed = parseNotebook(await response.json());
        if (stale()) return;
        s.previewBaseQmd = s.qmdText;
        s.previewStale = false;
        activeCellIndex = null;
        candidates = [];
        renderPreview(parsed, { codeNotExecuted: false });
        updateEditorInfo();
        updatePreviewInfo();
        updateBanner();
        renderControls();
        await saveDraft(true);
        if (!silent) {
          setStatus(
            s.selectedPreviewProvider === 'local'
              ? 'Saved. Preview updated. Compute: Local Quarto.'
              : 'Saved. Preview updated.',
            'success',
          );
        }
      } catch (error) {
        updatePreviewInfo();
        setRefreshError(`Saved, but the refreshed preview was invalid: ${errorMessage(error)}`);
      }
      return;
    }

    if (response.status === 401) {
      if (stale()) return;
      s.session = null;
      s.repoAccess = null;
      s.selectedPreviewProvider = '';
      await refreshGatewaySession();
      updatePreviewInfo();
      setStatus('Sign in with GitHub to use Local Quarto preview.', 'error');
      return;
    }

    if (![404, 405, 501].includes(response.status)) {
      let detail = '';
      try {
        const payload = (await response.json()) as { error?: unknown };
        if (typeof payload.error === 'string') detail = payload.error;
      } catch {
        // Ignore non-JSON error bodies.
      }
      updatePreviewInfo();
      setRefreshError(`Preview render failed: ${detail || `request failed (${response.status})`}`);
      return;
    }
  }

  if (!silent) setStatus('Saved. Refreshing preview…', 'info');
  s.previewInfo = 'Refreshing…';
  try {
    const qmdUrl = resolveManifestUrl(s.chapter.qmdUrl);
    const ipynbUrl = resolveManifestUrl(s.chapter.ipynbUrl);
    const [qmd, ipynb] = await Promise.all([fetchText(qmdUrl), fetchJson<unknown>(ipynbUrl)]);
    if (stale()) return;
    const parsed = parseNotebook(ipynb);
    s.previewBaseQmd = qmd;
    if (!s.draft.submissions.length && s.qmdText === s.baseQmd) {
      s.baseQmd = qmd;
      s.qmdText = qmd;
      s.draft.baseText = qmd;
      s.draft.text = qmd;
      if (editorEl.value) editorEl.value.value = qmd;
    }
    s.previewStale = s.qmdText !== s.previewBaseQmd;
    activeCellIndex = null;
    candidates = [];
    renderPreview(parsed, { codeNotExecuted: !s.selectedPreviewProvider });
    updateEditorInfo();
    updatePreviewInfo();
    updateBanner();
    renderControls();
    await saveDraft(true);
    if (!silent) {
      if (s.previewStale) {
        setStatus('Saved. Local edits are not shown in this preview yet.', 'info');
      } else {
        setStatus('Saved. Preview up to date.', 'success');
      }
    }
  } catch (error) {
    if (stale()) return;
    updatePreviewInfo();
    setRefreshError(`Saved, but preview refresh failed: ${errorMessage(error)}`);
  }
}

async function applyMarkdownOnlyPreview(codeChanged = false, silent = false): Promise<void> {
  if (!s.chapter || !s.draft || s.loadingChapter || s.draft.chapterId !== s.chapter.id) return;
  const doc = buildMarkdownOnlyNotebook(s.qmdText, notebook);
  s.previewBaseQmd = s.qmdText;
  s.previewStale = false;
  activeCellIndex = null;
  candidates = [];
  renderPreview(doc, { codeNotExecuted: true });
  updateEditorInfo();
  updatePreviewInfo();
  updateBanner();
  renderControls();
  if (!silent) {
    if (codeChanged) {
      setStatus(
        'Saved. Preview updated without executing code. Choose Local Quarto for code outputs.',
        'success',
      );
    } else {
      setStatus('Saved. Preview updated (Markdown only).', 'success');
    }
  }
  await saveDraft(true);
}

async function discardDraft(): Promise<void> {
  if (!s.chapter || !s.draft || s.loadingChapter || s.draft.chapterId !== s.chapter.id) return;
  const confirmed =
    typeof window.confirm === 'function'
      ? window.confirm('Discard this local draft and reset the editor to the CI source?')
      : false;
  if (!confirmed) return;
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
  const chapterId = s.chapter.id;
  try {
    await store.delete(draftKey(config.projectId, chapterId));
  } catch (error) {
    setStatus(`Unable to delete local draft: ${errorMessage(error)}`, 'error');
    return;
  }
  if (s.loadingChapter || s.chapter?.id !== chapterId) return;
  setStatus('Draft discarded. Reloading editor and preview…', 'info');
  await loadChapter(chapterId);
  if (s.chapter?.id === chapterId && !s.loadingChapter) {
    setStatus('Draft discarded. Editor and preview reset.', 'info');
  }
}

async function signIn(): Promise<void> {
  if (!gateway) {
    setStatus('GitHub login is not available. Use manual handoff.', 'info');
    return;
  }
  setStatus('Opening GitHub sign-in…', 'info');
  try {
    const session = await gateway.loginPopup();
    s.session = session;
    s.gatewayAvailable = true;
    s.gatewayChecked = true;
    if (s.draft && session.login) {
      s.draft.login = session.login;
      await saveDraft(true);
    }
    renderAccount();
    renderControls();
    setStatus(`Signed in as ${session.login ?? 'GitHub user'}.`, 'success');
    void refreshRepoAccess();
  } catch (error) {
    setStatus(errorMessage(error), 'error');
  }
}

async function signOut(): Promise<void> {
  if (!gateway) return;
  try {
    await gateway.logout();
  } catch (error) {
    setStatus(`Sign-out request failed: ${errorMessage(error)}`, 'error');
    return;
  }
  s.session = null;
  s.repoAccess = null;
  s.selectedPreviewProvider = '';
  renderAccount();
  renderControls();
  setStatus('Signed out.', 'info');
}

function nextLayerNumber(): number {
  const submissions = s.draft?.submissions ?? [];
  return (
    submissions.filter(
      (item) => item.mode === 'create_pr' || item.mode === 'update_pr' || item.mode === 'stacked_pr',
    ).length + 1
  );
}

async function submitViaGateway(kind: 'create' | 'update' | 'stack' | 'issue'): Promise<void> {
  if (s.loadingChapter || !s.chapter || !s.draft || s.draft.chapterId !== s.chapter.id) return;
  if (!gateway || !s.session?.authenticated || !s.session.csrfToken || !s.session.login) {
    setStatus('Sign in with GitHub before submitting.', 'error');
    return;
  }
  const targetRepo = repo.value;
  const chapter = s.chapter;
  const draft = s.draft;
  if (!targetRepo || !chapter || !draft) {
    setStatus('No GitHub repository is configured for this book.', 'error');
    return;
  }
  if (kind !== 'issue' && reviewSourceBlocked.value) {
    setStatus(reviewSourceBlockMessage.value, 'error');
    return;
  }
  if (!hasLocalChanges.value) {
    setStatus('No local changes to submit.', 'info');
    return;
  }
  const data = buildReviewPayload({
    chapter,
    baseText: s.baseQmd,
    text: s.qmdText,
    pageUrl: window.location.href,
  });
  const latest = latestPr.value;
  if ((kind === 'update' || kind === 'stack') && !latest) {
    setStatus('There is no open local PR to update.', 'error');
    return;
  }
  if (kind === 'stack' && latest?.placement !== 'upstream') {
    setStatus(
      'New stacked PR requires write access to the upstream repository. Use Update PR or Submit as issue instead, or ask a maintainer for write access.',
      'error',
    );
    return;
  }
  if ((kind === 'update' || kind === 'stack') && latest?.submittedText === s.qmdText) {
    setStatus('No new edits since the last PR layer.', 'info');
    return;
  }

  const files = [
    {
      path: chapter.qmdPath,
      content: s.qmdText,
      baseContent: s.baseQmd,
      message: `Review update for ${chapter.title}`,
    },
  ];
  let request: GatewaySubmissionRequest;
  let localMode: SubmissionMode;
  const meta: Array<{ label: string; value: string }> = [];
  let heading: string;
  let confirmLabel: string;
  if (kind === 'issue') {
    request = { repo: repoFullName(targetRepo), mode: 'issue', title: data.title, body: data.body, files: [] };
    localMode = 'issue';
    heading = 'Preview issue';
    confirmLabel = 'Confirm & submit issue';
    meta.push(
      { label: 'Action', value: 'Create GitHub issue' },
      { label: 'Repository', value: repoFullName(targetRepo) },
    );
  } else if (kind === 'create') {
    const layer = nextLayerNumber();
    const branch = `review/${s.session.login}/${draft.threadId}/${layer}`;
    const newPr = Boolean(latest);
    request = {
      repo: repoFullName(targetRepo),
      mode: 'create_pr',
      title: data.title,
      body: data.body,
      branch,
      files,
    };
    localMode = 'create_pr';
    heading = newPr ? 'Preview new pull request' : 'Preview pull request';
    confirmLabel = newPr ? 'Confirm & open new PR' : 'Confirm & create PR';
    meta.push(
      { label: 'Action', value: newPr ? 'Open a new draft pull request' : 'Create draft pull request' },
      { label: 'Repository', value: repoFullName(targetRepo) },
      { label: 'Branch', value: branch },
      { label: 'Base', value: expectedBranch.value },
      { label: 'File', value: chapter.qmdPath },
    );
  } else if (kind === 'update' && latest) {
    request = {
      repo: repoFullName(targetRepo),
      mode: 'update_pr',
      title: data.title,
      body: data.body,
      placement: latest.placement,
      branch: latest.branch,
      prNumber: latest.prNumber,
      files,
    };
    localMode = 'update_pr';
    heading = `Preview update to PR #${latest.prNumber}`;
    confirmLabel = `Confirm & update PR #${latest.prNumber}`;
    meta.push(
      { label: 'Action', value: `Update pull request #${latest.prNumber}` },
      { label: 'Repository', value: repoFullName(targetRepo) },
      { label: 'Branch', value: latest.branch ?? '' },
      { label: 'Placement', value: latest.placement ?? 'upstream' },
      { label: 'File', value: chapter.qmdPath },
    );
  } else if (latest) {
    const layer = nextLayerNumber();
    const branch = `review/${s.session.login}/${draft.threadId}/${layer}`;
    request = {
      repo: repoFullName(targetRepo),
      mode: 'create_pr',
      title: `Review stack layer ${layer}: ${chapter.title}`,
      body: `${data.body}\n\nStack layer ${layer} on top of \`${latest.branch}\`.`,
      branch,
      baseBranch: latest.branch,
      files,
    };
    localMode = 'stacked_pr';
    heading = `Preview stacked PR layer ${layer}`;
    confirmLabel = 'Confirm & create stacked PR';
    meta.push(
      { label: 'Action', value: `Create stacked pull request layer ${layer}` },
      { label: 'Repository', value: repoFullName(targetRepo) },
      { label: 'Branch', value: branch },
      { label: 'Base', value: latest.branch ?? 'main' },
      { label: 'File', value: chapter.qmdPath },
    );
  } else {
    return;
  }

  showSubmissionPreview({
    kind: 'gateway',
    heading,
    confirmLabel,
    meta,
    title: request.title,
    body: request.body,
    diff: data.diff,
    request,
    localMode,
  });
}

function openManualIssuePreview(): void {
  const targetRepo = repo.value;
  if (s.loadingChapter || !targetRepo || !s.chapter || !s.draft || s.draft.chapterId !== s.chapter.id) {
    setStatus('No GitHub repository is configured for this book.', 'error');
    return;
  }
  if (!hasLocalChanges.value) {
    setStatus('No local changes to submit.', 'info');
    return;
  }
  const data = buildReviewPayload({
    chapter: s.chapter,
    baseText: s.baseQmd,
    text: s.qmdText,
    pageUrl: window.location.href,
  });
  const labels = config.labels?.join(', ');
  const meta = [
    { label: 'Action', value: 'Open prefilled GitHub issue form' },
    { label: 'Repository', value: repoFullName(targetRepo) },
    { label: 'File', value: s.chapter.qmdPath },
  ];
  if (labels) meta.push({ label: 'Labels', value: labels });
  showSubmissionPreview({
    kind: 'manual-issue',
    heading: 'Preview issue',
    confirmLabel: 'Open GitHub issue',
    meta,
    title: data.title,
    body: data.body,
    diff: data.diff,
    labels: config.labels ?? [],
  });
}

function openHighlightedQmdIssuePreview(selectedText: string): void {
  const text = selectedText.trim();
  if (!text) return;
  const targetRepo = repo.value;
  if (s.loadingChapter || !targetRepo || !s.chapter || !s.draft || s.draft.chapterId !== s.chapter.id) {
    setStatus('No GitHub repository is configured for this book.', 'error');
    return;
  }
  const match = matchTextToQmd(text, s.qmdText);
  const matched = match.status === 'matched' && match.best ? match.best.block : null;
  const quoted = text
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n');
  const sourceLine = `- Source: \`${s.chapter.qmdPath}\`${
    matched ? ` (lines ${matched.startLine}–${matched.endLine})` : ''
  }`;
  const body = [
    '### Highlighted passage',
    '',
    quoted,
    '',
    `- Chapter: ${s.chapter.title}`,
    `- Page: ${window.location.href}`,
    sourceLine,
    '',
    "### What's wrong with this passage?",
    '',
    '_Describe the problem, correction or suggestion here._',
  ].join('\n');
  const title = `Issue with highlighted text: ${s.chapter.title}`;
  const gatewayReady = Boolean(
    gateway && s.session?.authenticated && s.session.csrfToken && s.session.login,
  );
  const meta: Array<{ label: string; value: string }> = [
    {
      label: 'Action',
      value: gatewayReady ? 'Submit feedback issue about highlighted text' : 'Open prefilled GitHub issue form',
    },
    { label: 'Repository', value: repoFullName(targetRepo) },
    { label: 'File', value: s.chapter.qmdPath },
  ];
  if (matched) meta.push({ label: 'Source lines', value: `${matched.startLine}–${matched.endLine}` });
  if (!gatewayReady) {
    const labels = config.labels?.join(', ');
    if (labels) meta.push({ label: 'Labels', value: labels });
    showSubmissionPreview({
      kind: 'manual-issue',
      heading: 'Preview highlighted-text issue',
      confirmLabel: 'Open GitHub issue',
      meta,
      title,
      body,
      labels: config.labels ?? [],
    });
    return;
  }
  showSubmissionPreview({
    kind: 'gateway',
    heading: 'Preview highlighted-text issue',
    confirmLabel: 'Confirm & submit issue',
    meta,
    title,
    body,
    request: { repo: repoFullName(targetRepo), mode: 'issue', title, body, files: [] },
    localMode: 'issue',
  });
}

function openTahrirIssuePreview(): void {
  const targetRepo = config.feedbackRepo ?? TAHRIR_REPO;
  const title = 'Problem with Tahrir review window';
  const body = [
    '### Tahrir problem report',
    '',
    `- Page: ${window.location.href}`,
    `- Project: ${config.projectId}`,
    `- Book: ${s.manifest?.bookTitle ?? 'unknown'}`,
    `- Chapter: ${s.chapter?.title ?? 'none'}`,
    `- Browser: ${typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown'}`,
    '',
    '### What happened?',
    '',
    '<!-- Describe the problem with the Tahrir review window. -->',
    '',
    '### Steps to reproduce',
    '',
    '1. ',
  ].join('\n');
  showSubmissionPreview({
    kind: 'manual-issue',
    heading: 'Report a Tahrir problem',
    confirmLabel: 'Open GitHub issue',
    meta: [
      { label: 'Action', value: 'Open prefilled GitHub issue form' },
      { label: 'Repository', value: repoFullName(targetRepo) },
      { label: 'Page', value: window.location.href },
    ],
    title,
    body,
    targetRepo,
    labels: [],
  });
}

function showSubmissionPreview(preview: SubmissionPreview): void {
  const active = shadowActiveElement();
  const menu = active?.closest('.tahrir-pr-menu');
  if (menu) {
    const selector = menu.classList.contains('tahrir-more-menu')
      ? '[aria-controls="tahrir-more-menu"]'
      : '[aria-controls="tahrir-pr-menu"]';
    submissionOpener = winEl.value?.querySelector<HTMLElement>(selector) ?? active ?? null;
  } else {
    submissionOpener = active;
  }
  s.prMenuOpen = false;
  s.moreMenuOpen = false;
  s.localHelpOpen = false;
  s.pendingSubmission = preview;
  s.submittingPreview = false;
  s.previewTitleError = '';
  s.previewBodyError = '';
  s.previewError = '';
  s.previewFallbackUrl = '';
  s.previewConfirmLabel = preview.confirmLabel;
  s.previewTitleText = preview.title;
  s.previewBodyText = preview.body;
  if (titleInputEl.value) {
    titleInputEl.value.value = preview.title;
    titleInputEl.value.disabled = false;
  }
  if (bodyInputEl.value) {
    bodyInputEl.value.value = preview.body;
    bodyInputEl.value.disabled = false;
  }
  renderControls();
  setStatus(
    'Review the submission details before confirming. You can edit the title or body directly.',
    'info',
  );
  window.setTimeout(() => (cancelEl.value ?? dialogEl.value)?.focus({ preventScroll: true }), 0);
}

function cancelSubmissionPreview(): void {
  if (!s.pendingSubmission || s.submittingPreview) return;
  s.pendingSubmission = null;
  s.previewTitleError = '';
  s.previewBodyError = '';
  s.previewError = '';
  s.previewFallbackUrl = '';
  setStatus('Submission cancelled.', 'info');
  const opener = submissionOpener;
  submissionOpener = null;
  restoreFocus(opener);
}

async function confirmSubmission(): Promise<void> {
  const pending = s.pendingSubmission;
  if (!pending || s.submittingPreview) return;
  const title = titleInputEl.value?.value.trim() ?? '';
  const body = bodyInputEl.value?.value ?? '';
  s.previewTitleError = '';
  s.previewBodyError = '';
  if (!title) {
    s.previewTitleError = 'Title is required.';
    titleInputEl.value?.focus();
    return;
  }
  if (title.length > 256) {
    s.previewTitleError = 'Title must be at most 256 characters.';
    titleInputEl.value?.focus();
    return;
  }
  if (body.length > 20000) {
    s.previewBodyError = 'Body must be at most 20000 characters.';
    bodyInputEl.value?.focus();
    return;
  }

  if (pending.kind === 'manual-issue') {
    const targetRepo = pending.targetRepo ?? repo.value;
    if (!targetRepo) {
      setStatus('No GitHub repository is configured for this book.', 'error');
      return;
    }
    const issueUrl = buildIssueUrl(targetRepo, title, body, pending.labels ?? config.labels);
    const opened = window.open(issueUrl, '_blank', 'noopener,noreferrer');
    if (!opened) {
      s.previewError = 'The browser blocked the new tab. Allow popups or use the issue form link below.';
      s.previewFallbackUrl = issueUrl;
      window.setTimeout(() => {
        dialogEl.value?.querySelector<HTMLElement>('.tahrir-preview-fallback')?.focus({ preventScroll: true });
      }, 0);
      return;
    }
    const opener = submissionOpener;
    submissionOpener = null;
    s.pendingSubmission = null;
    s.previewFallbackUrl = '';
    flushView();
    restoreFocus(opener);
    setStatus('Opened GitHub issue form.', 'info');
    return;
  }
  if (!pending.request || !pending.localMode || !gateway || !s.session?.authenticated) {
    setStatus('Sign in with GitHub before submitting.', 'error');
    return;
  }
  const { request, localMode } = pending;
  const submittedRequest: GatewaySubmissionRequest = { ...request, title, body };
  s.submittingPreview = true;
  s.previewConfirmLabel = 'Submitting…';
  setStatus(localMode === 'issue' ? 'Submitting issue…' : 'Updating GitHub pull request…', 'info');
  renderControls(true);
  try {
    const result = await gateway.submit(submittedRequest);
    if (s.draft) {
      const submittedText = request.files[0]?.content ?? s.qmdText;
      const ref = makeSubmissionRef(localMode, result, submittedText);
      s.draft.submissions.push(ref);
      if (s.session?.login) s.draft.login = s.session.login;
      await saveDraft(true);
    }
    s.submittingPreview = false;
    s.pendingSubmission = null;
    renderControls();
    const issueHref = safeGitHubUrl(result.issueUrl);
    const prHref = safeGitHubUrl(result.prUrl);
    if (issueHref) {
      setSubmissionResult({ href: issueHref, label: `Open issue #${result.issueNumber}` });
      setStatus(`Issue #${result.issueNumber} created.`, 'success');
    } else if (prHref) {
      const action = localMode === 'update_pr' ? 'updated' : 'opened';
      setSubmissionResult({ href: prHref, label: `Open PR #${result.prNumber}` });
      setStatus(`PR #${result.prNumber} ${action}.`, 'success');
      void refreshRepoAccess();
    } else {
      setStatus('Submission completed.', 'success');
    }
    submissionOpener = null;
    window.setTimeout(() => {
      const link = winEl.value?.querySelector<HTMLElement>('.tahrir-result-link');
      (link ?? winEl.value)?.focus?.({ preventScroll: true });
    }, 0);
  } catch (error) {
    s.submittingPreview = false;
    if (error instanceof GatewayError && error.status === 401) {
      const opener = submissionOpener;
      submissionOpener = null;
      s.session = null;
      s.repoAccess = null;
      s.pendingSubmission = null;
      await refreshGatewaySession();
      restoreFocus(opener);
      setStatus(formatGitHubActionError(error), 'error');
    } else {
      s.previewConfirmLabel = pending.confirmLabel;
      s.previewError = formatGitHubActionError(error);
    }
    renderControls();
  }
}

function makeSubmissionRef(
  mode: SubmissionMode,
  result: GatewaySubmissionResult,
  submittedText: string,
): SubmissionRef {
  return {
    id: `${Date.now()}-${makeThreadId()}`,
    mode,
    placement: result.placement,
    owner: result.owner,
    repo: result.repo,
    branch: result.branch,
    baseBranch: result.baseBranch,
    prNumber: result.prNumber,
    prUrl: result.prUrl,
    issueNumber: result.issueNumber,
    issueUrl: result.issueUrl,
    submittedText,
    createdAt: new Date().toISOString(),
  };
}

function setSubmissionResult(link: StatusLink | null): void {
  const safeHref = link ? safeGitHubUrl(link.href) : null;
  s.resultLink = safeHref && link ? { href: safeHref, label: link.label } : null;
  renderResultLink();
}

function restoreResultLink(): void {
  if (!s.draft) {
    setSubmissionResult(null);
    return;
  }
  const submissions = s.draft.submissions ?? [];
  for (let i = submissions.length - 1; i >= 0; i -= 1) {
    const item = submissions[i];
    const prUrl = safeGitHubUrl(item.prUrl);
    if (prUrl && item.prNumber) {
      setSubmissionResult({ href: prUrl, label: `Open PR #${item.prNumber}` });
      return;
    }
    const issueUrl = safeGitHubUrl(item.issueUrl);
    if (issueUrl && item.issueNumber) {
      setSubmissionResult({ href: issueUrl, label: `Open issue #${item.issueNumber}` });
      return;
    }
  }
  setSubmissionResult(null);
}

function selectPreviewProvider(id: string): void {
  if (s.loadingChapter || !s.chapter || !s.draft || s.draft.chapterId !== s.chapter.id) {
    flushView();
    return;
  }
  if (id !== 'local' || !hasLocalPreview.value) {
    s.selectedPreviewProvider = '';
    flushView();
    if (id === 'local' && s.localPreviewAvailable && previewEndpoint && !s.session?.authenticated) {
      setStatus('Sign in with GitHub to use Local Quarto preview.', 'error');
      return;
    }
    setStatus('Preview code execution mode: No code execution.', 'info');
    if (s.previewStale) void refreshPreview();
    return;
  }
  if (!s.session?.authenticated || !s.session.csrfToken) {
    s.selectedPreviewProvider = '';
    flushView();
    setStatus('Sign in with GitHub to use Local Quarto preview.', 'error');
    return;
  }
  s.selectedPreviewProvider = 'local';
  setStatus('Preview code execution: Local Quarto (runs on this localhost machine; use only trusted books).', 'info');
  if (previewEndpoint) {
    void refreshPreview(true);
  }
}

function openLocalHelp(): void {
  localHelpOpener = shadowActiveElement();
  s.prMenuOpen = false;
  s.moreMenuOpen = false;
  s.localHelpOpen = true;
  flushView();
  window.setTimeout(() => localHelpCloseEl.value?.focus({ preventScroll: true }), 0);
}

function closeLocalHelp(): void {
  if (!s.localHelpOpen) return;
  s.localHelpOpen = false;
  flushView();
  const opener = localHelpOpener;
  localHelpOpener = null;
  restoreFocus(opener);
}

function onPreviewInputClick(): void {
  // Title and body inputs are always editable; no edit step is needed.
}

function onPreviewTitleInput(event: Event): void {
  s.previewTitleText = (event.target as HTMLInputElement).value;
  s.previewTitleError = '';
  s.previewFallbackUrl = '';
  flushView();
}

function onPreviewBodyInput(event: Event): void {
  s.previewBodyText = (event.target as HTMLTextAreaElement).value;
  s.previewBodyError = '';
  s.previewFallbackUrl = '';
  flushView();
}

function onPreviewKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const target = event.target as Element | null;
  if (!target || target.closest('a[href], button, input, select, textarea')) return;
  const cellEl = target.closest<HTMLElement>('.tahrir-cell');
  if (!cellEl || !notebook || !s.chapter) return;
  const index = Number(cellEl.dataset.cellIndex);
  const cell = notebook.cells[index];
  if (!cell) return;
  event.preventDefault();
  setActiveCell(index);
  const blocks = Array.from(
    cellEl.querySelectorAll<HTMLElement>(
      '.tahrir-markdown-body p, .tahrir-markdown-body li, .tahrir-markdown-body h1, .tahrir-markdown-body h2, .tahrir-markdown-body h3, .tahrir-markdown-body h4, .tahrir-markdown-body h5, .tahrir-markdown-body h6, .tahrir-markdown-body blockquote, .tahrir-markdown-body table, .tahrir-math-display, .tahrir-code-source, .tahrir-output-text, .tahrir-raw-cell',
    ),
  );
  const block = blocks.sort((a, b) => (b.textContent?.length ?? 0) - (a.textContent?.length ?? 0))[0];
  const text = notebookMatchText(cell, block ?? cellEl);
  const result = matchTextToQmd(text, s.qmdText);
  handleMatch(result, index, text);
}

function onPreviewClick(event: MouseEvent): void {
  const target = event.target as Element | null;
  if (!target) return;
  const link = target.closest('a[href]');
  if (link) return;
  const cellEl = target.closest<HTMLElement>('.tahrir-cell');
  if (!cellEl || !notebook || !s.chapter) return;
  const index = Number(cellEl.dataset.cellIndex);
  const cell = notebook.cells[index];
  if (!cell) return;
  setActiveCell(index);
  const text = notebookMatchText(cell, target);
  const result = matchTextToQmd(text, s.qmdText);
  handleMatch(result, index, text);
}

function menuItems(menuSelector: string): HTMLElement[] {
  const menu = winEl.value?.querySelector<HTMLElement>(menuSelector);
  if (!menu) return [];
  return Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]')).filter(
    (item) => !item.hasAttribute('disabled') && !item.closest('[hidden]') && !item.closest('[inert]'),
  );
}

function focusFirstMenuItem(menuSelector: string): void {
  window.setTimeout(() => {
    const items = menuItems(menuSelector);
    items[0]?.focus({ preventScroll: true });
  }, 0);
}

function onOverlayClick(event: MouseEvent): void {
  const target = event.target as Element | null;
  if (!target) return;
  const clickedPrMenu = Boolean(
    target.closest('.tahrir-split') || target.closest('.tahrir-pr-menu:not(.tahrir-more-menu)'),
  );
  const clickedMoreMenu = Boolean(target.closest('.tahrir-more-wrap'));
  let closedMenu = false;
  if (s.prMenuOpen && !clickedPrMenu) {
    s.prMenuOpen = false;
    closedMenu = true;
  }
  if (s.moreMenuOpen && !clickedMoreMenu) {
    s.moreMenuOpen = false;
    closedMenu = true;
  }
  if (closedMenu) {
    flushView();
    return;
  }
  if (target.closest('.tahrir-preview')) return;
  const candidate = target.closest<HTMLElement>('[data-candidate]');
  if (candidate) {
    chooseCandidate(Number(candidate.dataset.candidate));
    return;
  }
  const actionEl = target.closest<HTMLElement>('[data-action]');
  if (!actionEl) return;
  if (actionEl.getAttribute('aria-disabled') === 'true') return;
  const action = actionEl.dataset.action;
  switch (action) {
    case 'cancel-submit':
      event.preventDefault();
      cancelSubmissionPreview();
      break;
    case 'confirm-submit':
      void confirmSubmission();
      break;
    case 'close':
      if (s.pendingSubmission) {
        cancelSubmissionPreview();
        break;
      }
      close();
      break;
    case 'discard':
      s.moreMenuOpen = false;
      flushView();
      void discardDraft();
      break;
    case 'toggle-more-menu':
      s.moreMenuOpen = !s.moreMenuOpen;
      s.prMenuOpen = false;
      flushView();
      if (s.moreMenuOpen) focusFirstMenuItem('.tahrir-more-menu');
      break;
    case 'preview':
      void refreshPreview();
      break;
    case 'report-tahrir-issue':
      openTahrirIssuePreview();
      break;
    case 'open-local-help':
      openLocalHelp();
      break;
    case 'close-local-help':
      closeLocalHelp();
      break;
    case 'retry-init':
      retryInit();
      break;
    case 'sign-in':
      void signIn();
      break;
    case 'sign-out':
      void signOut();
      break;
    case 'toggle-pr-menu':
      s.prMenuOpen = !s.prMenuOpen;
      s.moreMenuOpen = false;
      flushView();
      if (s.prMenuOpen) focusFirstMenuItem('.tahrir-pr-menu:not(.tahrir-more-menu)');
      break;
    case 'new-pr':
      s.prMenuOpen = false;
      void submitViaGateway('create');
      break;
    case 'create-pr':
      s.prMenuOpen = false;
      void submitViaGateway('create');
      break;
    case 'update-pr':
      s.prMenuOpen = false;
      void submitViaGateway('update');
      break;
    case 'stack-pr':
      s.prMenuOpen = false;
      void submitViaGateway('stack');
      break;
    case 'submit-issue':
      s.prMenuOpen = false;
      if (gateway && s.session?.authenticated && s.session.csrfToken && s.session.login) {
        void submitViaGateway('issue');
      } else {
        openManualIssuePreview();
      }
      break;
    case 'submit-highlighted-issue':
      s.prMenuOpen = false;
      openHighlightedQmdIssuePreview(s.selectedQmdText);
      break;
    case 'create-fork':
      void createFork();
      break;
    case 'pull-pr':
      s.prMenuOpen = false;
      void pullLatestPr();
      break;
    default:
      break;
  }
}

function onDocumentKeydown(event: KeyboardEvent): void {
  if (!s.isOpen) return;
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') {
    event.preventDefault();
    event.stopPropagation();
    if (s.pendingSubmission) {
      setStatus('Use Confirm & submit to send this submission.', 'info');
      return;
    }
    void saveAndPreview();
    return;
  }
  if (s.prMenuOpen || s.moreMenuOpen) {
    const selector = s.prMenuOpen ? '.tahrir-pr-menu:not(.tahrir-more-menu)' : '.tahrir-more-menu';
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      const items = menuItems(selector);
      if (items.length > 0) {
        event.preventDefault();
        event.stopPropagation();
        const active = shadowActiveElement();
        const current = active ? items.indexOf(active) : -1;
        let next = 0;
        if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % items.length;
        else if (event.key === 'ArrowUp') next = current <= 0 ? items.length - 1 : current - 1;
        else if (event.key === 'End') next = items.length - 1;
        items[next]?.focus({ preventScroll: true });
        return;
      }
    }
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    if (s.pendingSubmission) {
      cancelSubmissionPreview();
    } else if (s.localHelpOpen) {
      closeLocalHelp();
    } else if (s.prMenuOpen) {
      s.prMenuOpen = false;
      flushView();
      winEl.value?.querySelector<HTMLElement>('[aria-controls="tahrir-pr-menu"]')?.focus({ preventScroll: true });
    } else if (s.moreMenuOpen) {
      s.moreMenuOpen = false;
      flushView();
      winEl.value?.querySelector<HTMLElement>('[aria-controls="tahrir-more-menu"]')?.focus({ preventScroll: true });
    } else {
      close();
    }
    return;
  }
  if (event.key === 'Tab') {
    if (s.prMenuOpen || s.moreMenuOpen) {
      s.prMenuOpen = false;
      s.moreMenuOpen = false;
      flushView();
    }
    trapFocus(event);
  }
}

function trapFocus(event: KeyboardEvent): void {
  const root = s.pendingSubmission ? dialogEl.value : s.localHelpOpen ? localHelpEl.value : winEl.value;
  if (!root) return;
  const focusables = focusableIn(root);
  if (!focusables.length) {
    event.preventDefault();
    (root as HTMLElement).focus({ preventScroll: true });
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = shadowActiveElement();
  if (!active || active === root || !root.contains(active)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
    return;
  }
  if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

function activateMobileTab(pane: 'source' | 'preview'): void {
  s.mobilePane = pane;
  flushView();
  winEl.value?.querySelector<HTMLElement>(`#tahrir-mobile-${pane}-tab`)?.focus({ preventScroll: true });
}

function onMobileTabKeydown(event: KeyboardEvent): void {
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft' && event.key !== 'Home' && event.key !== 'End') return;
  event.preventDefault();
  if (event.key === 'ArrowRight' || event.key === 'End') activateMobileTab('preview');
  else activateMobileTab('source');
}

const boundKeydown = (event: KeyboardEvent) => onDocumentKeydown(event);
const boundFocusIn = () => {
  if (!s.isOpen) return;
  const root = s.pendingSubmission ? dialogEl.value : s.localHelpOpen ? localHelpEl.value : winEl.value;
  if (!root) return;
  const active = shadowActiveElement();
  if (active && root.contains(active)) return;
  const focusable = focusableIn(root)[0] ?? root;
  try {
    focusable.focus({ preventScroll: true });
  } catch {
    // Ignore focus guard failures.
  }
};
const boundHashChange = () => {
  if (s.isOpen) navigateToCurrentPageSection();
};
const boundPageHide = () => {
  if (s.draft) void flushSave();
};
const boundVisibilityChange = () => {
  if (document.visibilityState === 'hidden' && s.draft) void flushSave();
};

function open(): void {
  if (s.isOpen) return;
  s.isOpen = true;
  previousFocus =
    document.activeElement instanceof HTMLElement &&
    document.activeElement !== document.body &&
    document.activeElement !== document.documentElement
      ? document.activeElement
      : fabEl.value;
  document.addEventListener('keydown', boundKeydown, true);
  document.addEventListener('focusin', boundFocusIn, true);
  const shadowRoot = winEl.value?.getRootNode();
  if (shadowRoot instanceof ShadowRoot) shadowRoot.addEventListener('focusin', boundFocusIn, true);
  window.addEventListener('hashchange', boundHashChange);
  window.addEventListener('pagehide', boundPageHide);
  document.addEventListener('visibilitychange', boundVisibilityChange);
  flushView();
  if (initialized) {
    void runAutoPreview().then(() => {
      if (s.isOpen) navigateToCurrentPageSection();
    });
  } else {
    resetAutoPreviewTimer();
  }
  window.setTimeout(() => {
    const active = shadowActiveElement();
    if (!active || !winEl.value?.contains(active)) winEl.value?.focus({ preventScroll: true });
  }, 0);
  if (!initialized && !initPromise) void init();
}

function close(): void {
  if (!s.isOpen) return;
  if (s.submittingPreview) return;
  clearAutoPreviewTimer();
  s.pendingSubmission = null;
  s.prMenuOpen = false;
  s.moreMenuOpen = false;
  s.localHelpOpen = false;
  s.isOpen = false;
  document.removeEventListener('keydown', boundKeydown, true);
  document.removeEventListener('focusin', boundFocusIn, true);
  const shadowRoot = winEl.value?.getRootNode();
  if (shadowRoot instanceof ShadowRoot) shadowRoot.removeEventListener('focusin', boundFocusIn, true);
  window.removeEventListener('hashchange', boundHashChange);
  window.removeEventListener('pagehide', boundPageHide);
  document.removeEventListener('visibilitychange', boundVisibilityChange);
  localHelpOpener = null;
  submissionOpener = null;
  flushView();
  if (saveTimer !== null) void flushSave();
  restoreFocus(previousFocus);
  previousFocus = null;
}

function destroy(): void {
  clearAutoPreviewTimer();
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (s.draft) void flushSave();
  chapterAbort?.abort();
  previewRunId += 1;
  document.removeEventListener('keydown', boundKeydown, true);
  document.removeEventListener('focusin', boundFocusIn, true);
  const shadowRoot = winEl.value?.getRootNode();
  if (shadowRoot instanceof ShadowRoot) shadowRoot.removeEventListener('focusin', boundFocusIn, true);
  window.removeEventListener('hashchange', boundHashChange);
  window.removeEventListener('pagehide', boundPageHide);
  document.removeEventListener('visibilitychange', boundVisibilityChange);
  s.isOpen = false;
  s.pendingSubmission = null;
  s.localHelpOpen = false;
  s.prMenuOpen = false;
  s.moreMenuOpen = false;
  localHelpOpener = null;
  submissionOpener = null;
  flushView();
}

function retryInit(): void {
  const target = failedChapterId;
  s.loadError = '';
  if (s.manifest && target) {
    failedChapterId = null;
    void loadChapter(target);
    return;
  }
  initPromise = null;
  void init();
}

async function doInit(): Promise<void> {
  setStatus('Loading…', 'info');
  try {
    if (configError) throw new Error(configError);
    if (config.repo && (!validRepoName(config.repo.owner) || !validRepoName(config.repo.name) || (config.repo.defaultBranch !== undefined && !validBranchName(config.repo.defaultBranch)))) {
      throw new Error('Tahrir config.repo is invalid');
    }
    if (config.feedbackRepo && (!validRepoName(config.feedbackRepo.owner) || !validRepoName(config.feedbackRepo.name) || (config.feedbackRepo.defaultBranch !== undefined && !validBranchName(config.feedbackRepo.defaultBranch)))) {
      throw new Error('Tahrir config.feedbackRepo is invalid');
    }
    await store.pruneExpired(DRAFT_TTL_MS).catch(() => 0);
    const manifest = await fetchJson<ReviewManifest>(manifestUrl);
    if (!manifest || !Array.isArray(manifest.chapters) || manifest.chapters.length === 0 || manifest.chapters.length > 2000) {
      throw new Error('Review manifest has no chapters');
    }
    if (manifest.bookTitle !== undefined && (typeof manifest.bookTitle !== 'string' || manifest.bookTitle.length > 300)) {
      throw new Error('Review manifest has an invalid title');
    }
    if (manifest.repo) {
      if (!validRepoName(manifest.repo.owner) || !validRepoName(manifest.repo.name)) {
        throw new Error('Review manifest has an invalid repository');
      }
      if (manifest.repo.defaultBranch !== undefined && !validBranchName(manifest.repo.defaultBranch)) {
        throw new Error('Review manifest has an invalid repository branch');
      }
    }
    if (manifest.branch !== undefined && (typeof manifest.branch !== 'string' || !validBranchName(manifest.branch))) {
      throw new Error('Review manifest has an invalid source branch');
    }
    if (manifest.release !== undefined && (typeof manifest.release !== 'string' || !validBranchName(manifest.release))) {
      throw new Error('Review manifest has an invalid release');
    }
    if (manifest.bookFolder && !validRelativePath(manifest.bookFolder)) {
      throw new Error('Review manifest has an invalid book folder');
    }
    const seenChapterIds = new Set<string>();
    for (const item of manifest.chapters) {
      if (
        !item ||
        typeof item.id !== 'string' ||
        !validRelativePath(item.id) ||
        seenChapterIds.has(item.id) ||
        typeof item.title !== 'string' ||
        item.title.length > 300 ||
        !validRelativePath(item.qmdPath) ||
        !validRelativePath(item.qmdUrl) ||
        !validRelativePath(item.ipynbUrl) ||
        (item.htmlPath !== undefined && !validRelativePath(item.htmlPath))
      ) {
        throw new Error('Review manifest has an invalid chapter');
      }
      seenChapterIds.add(item.id);
    }
    s.manifest = manifest;
    s.loadError = '';
    populateChapters();
    s.title = config.title || manifest.bookTitle || 'Review this book';
    s.subtitle = 'Source editable · preview read-only';
    setupGateway();
    if (config.gatewayUrl) void refreshGatewaySession();
    const initial = pickInitialChapter();
    await loadChapter(initial.id);
    initialized = true;
    if (s.isOpen) {
      void runAutoPreview().then(() => {
        if (s.isOpen) navigateToCurrentPageSection();
      });
    }
    const wantsOpen = config.autoOpen || new URLSearchParams(window.location.search).has('tahrir_review');
    if (wantsOpen) open();
  } catch (error) {
    s.editorDisabled = true;
    s.editorPlaceholder = 'Unable to load qmd source';
    s.previewHtml = `<div class="tahrir-empty">Preview unavailable until the manifest loads.</div>`;
    s.bannerHidden = false;
    s.loadError = `Unable to initialize review window: ${errorMessage(error)}`;
    setStatus(s.loadError, 'error');
  }
  updateHeader();
  flushView();
}

async function init(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = doInit();
  return initPromise;
}

api.open = open;
api.close = close;
api.init = init;
api.destroy = destroy;
</script>

<template>
  <button
    ref="fabEl"
    class="tahrir-fab"
    type="button"
    aria-haspopup="dialog"
    :aria-expanded="s.isOpen ? 'true' : 'false'"
    title="Open the Tahrir review window"
    @click="open"
  >
    <span class="tahrir-fab-dot" aria-hidden="true"></span>
    <span>Review</span>
  </button>
  <div class="tahrir-overlay" :hidden="!s.isOpen" @click="onOverlayClick">
    <div class="tahrir-backdrop" data-action="close"></div>
    <section
      ref="winEl"
      class="tahrir-window"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tahrir-review-title"
      tabindex="-1"
    >
      <header class="tahrir-header">
        <div>
          <div class="tahrir-eyebrow">Tahrir review</div>
          <h2 class="tahrir-title" id="tahrir-review-title">{{ s.title }}</h2>
          <div class="tahrir-subtitle">{{ s.subtitle }}</div>
        </div>
        <div class="tahrir-header-actions">
          <span
            class="tahrir-ref-chip"
            :class="{ 'is-blocked': reviewSourceBlocked }"
            :title="reviewSourceBlocked ? reviewSourceBlockMessage : 'Branch or release this review page was built from'"
          >
            <template v-if="sourceRelease">Release: <strong>{{ sourceRelease }}</strong></template>
            <template v-else>Branch: <strong>{{ sourceBranch }}</strong></template>
          </span>
          <select
            class="tahrir-chapter"
            aria-label="Choose chapter"
            :hidden="!showChapterSelect"
            :value="s.chapter?.id ?? ''"
            :disabled="s.loadingChapter"
            @change="onChapterChange"
          >
            <option v-for="item in chapterOptions" :key="item.id" :value="item.id">{{ item.title }}</option>
          </select>
          <button
            class="tahrir-btn subtle tahrir-local-help-button"
            type="button"
            data-action="open-local-help"
            aria-haspopup="dialog"
            :aria-expanded="s.localHelpOpen ? 'true' : 'false'"
            title="Show instructions for running Tahrir on localhost"
          >Run locally</button>
          <div class="tahrir-account">
            <span v-if="!s.hasGateway">Manual handoff</span>
            <span v-else-if="!s.gatewayChecked">Checking GitHub login…</span>
            <span v-else-if="!s.gatewayAvailable">GitHub login unavailable</span>
            <span v-else-if="!s.gatewayOAuthConfigured">GitHub login not configured</span>
            <template v-else-if="s.session?.authenticated">
              <span>GitHub: <strong>{{ s.session.login ?? 'signed in' }}</strong></span>
              <button class="tahrir-btn subtle" type="button" data-action="sign-out">Sign out</button>
            </template>
            <span v-else>Not signed in</span>
          </div>
          <button
            class="tahrir-btn tahrir-icon"
            type="button"
            data-action="close"
            aria-label="Close review window"
            title="Close (Escape)"
          >
            ×
          </button>
        </div>
      </header>
      <div
        class="tahrir-banner"
        :class="s.loadError ? 'is-error' : !s.draft || !s.previewAvailable ? 'is-neutral' : s.previewStale ? '' : 'is-ok'"
        :hidden="s.bannerHidden"
      >
        <template v-if="s.loadError">
          <strong>Error:</strong> {{ s.loadError }}
          <button class="tahrir-btn" type="button" data-action="retry-init">Retry</button>
        </template>
        <template v-else-if="!s.draft">Loading preview…</template>
        <template v-else-if="!s.previewAvailable">
          <strong>Preview unavailable.</strong> You can still edit and submit your changes.
        </template>
        <template v-else-if="s.previewStale">
          <strong>Preview stale.</strong> Local edits are not shown in the preview yet.
        </template>
        <template v-else><strong>Preview up to date</strong></template>
      </div>
      <div class="tahrir-mobile-tabs" role="tablist" aria-label="Review pane">
        <button
          id="tahrir-mobile-source-tab"
          type="button"
          role="tab"
          class="tahrir-mobile-tab"
          :class="{ 'is-active': s.mobilePane === 'source' }"
          :aria-selected="s.mobilePane === 'source' ? 'true' : 'false'"
          aria-controls="tahrir-source-pane"
          :tabindex="s.mobilePane === 'source' ? 0 : -1"
          @click="activateMobileTab('source')"
          @keydown="onMobileTabKeydown"
        >Source</button>
        <button
          id="tahrir-mobile-preview-tab"
          type="button"
          role="tab"
          class="tahrir-mobile-tab"
          :class="{ 'is-active': s.mobilePane === 'preview' }"
          :aria-selected="s.mobilePane === 'preview' ? 'true' : 'false'"
          aria-controls="tahrir-preview-pane"
          :tabindex="s.mobilePane === 'preview' ? 0 : -1"
          @click="activateMobileTab('preview')"
          @keydown="onMobileTabKeydown"
        >Preview</button>
      </div>
      <div class="tahrir-body" :class="s.mobilePane === 'source' ? 'is-mobile-source' : 'is-mobile-preview'">
        <section id="tahrir-source-pane" class="tahrir-pane tahrir-source-pane" role="tabpanel" aria-label="Editable qmd source">
          <div class="tahrir-pane-head">
            <h3>QMD source <span class="tahrir-pill">editable</span></h3>
            <div class="tahrir-pane-tools">
              <span class="tahrir-pane-info tahrir-editor-info">{{ s.editorInfo }}</span>
            </div>
          </div>
          <div class="tahrir-source-editor">
            <pre ref="highlightEl" class="tahrir-editor-highlight" aria-hidden="true"><code v-html="highlightedQmd"></code></pre>
            <textarea
              ref="editorEl"
              class="tahrir-editor"
              aria-label="qmd source editor"
              spellcheck="false"
              autocomplete="off"
              autocapitalize="off"
              wrap="off"
              :placeholder="s.editorPlaceholder"
              :disabled="s.editorDisabled"
              :value="s.qmdText"
              @input="onEditorInput"
              @click="onEditorClick"
              @dblclick="onEditorDoubleClick"
              @mouseup="onEditorSelectionGesture"
              @keyup="onEditorSelectionGesture"
              @select="captureEditorSelection"
              @scroll="syncEditorScroll"
            ></textarea>
          </div>
        </section>
        <section id="tahrir-preview-pane" class="tahrir-pane tahrir-preview-pane" role="tabpanel" aria-label="Read-only notebook preview">
          <div class="tahrir-pane-head">
            <h3>Notebook preview <span class="tahrir-pill readonly">read-only</span> <span class="tahrir-pill readonly tahrir-mode-pill">{{ s.selectedPreviewProvider === 'local' ? 'Local Quarto' : 'No code execution' }}</span></h3>
            <div class="tahrir-pane-tools">
              <span class="tahrir-pane-info tahrir-preview-info">{{ s.previewInfo }}</span>
            </div>
          </div>
          <div class="tahrir-candidates" hidden></div>
          <span id="tahrir-preview-instructions" class="tahrir-sr-only">Click a preview cell or focus it and press Enter or Space to open its source in the qmd editor.</span>
          <div
            ref="previewEl"
            class="tahrir-preview"
            aria-describedby="tahrir-preview-instructions"
            @click="onPreviewClick"
            @keydown="onPreviewKeydown"
            @selectstart.prevent
            v-html="s.previewHtml"
          ></div>
        </section>
      </div>
      <footer class="tahrir-footer">
        <div class="tahrir-status-wrap">
          <div
            class="tahrir-status"
            :class="s.statusKind === 'info' ? '' : s.statusKind"
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >{{ s.statusMessage }}<template v-if="visibleStatusLink">
            <a
              class="tahrir-status-link"
              :href="visibleStatusLink.href"
              target="_blank"
              rel="noopener noreferrer"
            >{{ visibleStatusLink.label }}<span class="tahrir-sr-only"> (opens in a new tab)</span></a></template></div>
          <div class="tahrir-result" :hidden="!s.resultLink">
            <a
              v-if="s.resultLink"
              class="tahrir-result-link"
              :href="s.resultLink.href"
              target="_blank"
              rel="noopener noreferrer"
            >{{ s.resultLink.label }}<span class="tahrir-sr-only"> (opens in a new tab)</span></a>
          </div>
        </div>
        <div class="tahrir-actions">
          <span class="tahrir-more-wrap tahrir-split">
            <button
              v-if="latestPr"
              class="tahrir-btn subtle"
              type="button"
              data-action="pull-pr"
              :disabled="s.submitBusy || s.pullingPr || s.loadingChapter"
              :title="`Pull the latest changes from PR #${latestPr.prNumber} into the reviewer`"
            >{{ s.pullingPr ? 'Pulling…' : `Pull PR #${latestPr.prNumber}` }}</button>
            <button
              v-else
              class="tahrir-btn subtle"
              type="button"
              data-action="discard"
              :disabled="s.loadingChapter || !s.draft"
              title="Discard this local draft and reset the editor to the CI source"
            >Discard draft</button>
            <button
              class="tahrir-btn subtle tahrir-split-arrow tahrir-more-button"
              type="button"
              id="tahrir-more-button"
              data-action="toggle-more-menu"
              aria-label="More review actions"
              aria-controls="tahrir-more-menu"
              aria-haspopup="menu"
              :aria-expanded="s.moreMenuOpen ? 'true' : 'false'"
              title="More review actions"
            >
              ▾
            </button>
            <div v-if="s.moreMenuOpen" id="tahrir-more-menu" class="tahrir-pr-menu tahrir-more-menu" role="menu" aria-labelledby="tahrir-more-button">
              <button
                v-if="latestPr"
                class="tahrir-pr-menu-item"
                type="button"
                role="menuitem"
                data-action="pull-pr"
                :aria-disabled="(s.submitBusy || s.pullingPr || s.loadingChapter) ? 'true' : 'false'"
                :title="`Pull the latest changes from PR #${latestPr.prNumber} into the reviewer`"
              >{{ s.pullingPr ? 'Pulling…' : `Pull PR #${latestPr.prNumber}` }}</button>
              <button class="tahrir-pr-menu-item" type="button" role="menuitem" data-action="discard" :aria-disabled="(s.loadingChapter || !s.draft) ? 'true' : 'false'">Discard draft</button>
            </div>
          </span>
          <select
            class="tahrir-provider-select"
            aria-label="Preview code execution mode"
            title="Preview code execution mode (Local Quarto is localhost-only)"
            :hidden="!hasLocalPreview"
            :disabled="s.loadingChapter || !s.draft"
            :value="s.selectedPreviewProvider || 'none'"
            @change="onProviderChange"
          >
            <option value="none">No code execution</option>
            <option value="local">Local Quarto</option>
          </select>
          <button
            class="tahrir-btn"
            type="button"
            data-action="preview"
            :disabled="s.loadingChapter || !s.draft"
            title="Save local draft and refresh the preview (Ctrl/⌘+S)"
            @click.stop="refreshPreview()"
          >
            Save &amp; preview
          </button>
          <span class="tahrir-submit-group" aria-describedby="tahrir-submit-hint">
            <span id="tahrir-submit-hint" class="tahrir-sr-only">Submission actions become available after you edit the qmd source.</span>
            <template v-if="s.chapter">
              <template v-if="!s.hasGateway">
                <span class="tahrir-hint">Manual handoff</span>
                <template v-if="repo">
                  <span class="tahrir-split">
                    <button
                      class="tahrir-btn primary"
                      type="button"
                      data-action="submit-issue"
                      :disabled="submitDisabled"
                      :title="submitDisabled ? 'Edit the qmd source to enable submission' : ''"
                    >Submit as issue</button>
                    <button
                      class="tahrir-btn primary tahrir-split-arrow"
                      type="button"
                      id="tahrir-pr-menu-button"
                      data-action="toggle-pr-menu"
                      aria-label="More issue options"
                      aria-controls="tahrir-pr-menu"
                      aria-haspopup="menu"
                      :aria-expanded="s.prMenuOpen ? 'true' : 'false'"
                      title="More issue options"
                    >
                      ▾
                    </button>
                    <div v-if="s.prMenuOpen" id="tahrir-pr-menu" class="tahrir-pr-menu" role="menu" aria-labelledby="tahrir-pr-menu-button">
                      <button
                        class="tahrir-pr-menu-item"
                        type="button"
                        role="menuitem"
                        data-action="submit-highlighted-issue"
                        :aria-disabled="(!s.selectedQmdText) ? 'true' : 'false'"
                        :title="
                          s.selectedQmdText
                            ? 'Submit an issue about the highlighted qmd text'
                            : 'Highlight text in the qmd source first'
                        "
                      >Submit an issue about highlighted text</button>
                    </div>
                  </span>
                  <a
                    class="tahrir-btn"
                    :href="editUrl"
                    target="_blank"
                    rel="noopener noreferrer"
                  >Open qmd on GitHub<span class="tahrir-sr-only"> (opens in a new tab)</span></a>
                </template>
              </template>
              <template v-else-if="!s.gatewayChecked">
                <button class="tahrir-btn" type="button" data-action="noop" disabled>Checking gateway…</button>
              </template>
              <template v-else-if="!s.gatewayAvailable">
                <span class="tahrir-hint">GitHub login unavailable — manual handoff still works</span>
                <template v-if="repo">
                  <span class="tahrir-split">
                    <button
                      class="tahrir-btn primary"
                      type="button"
                      data-action="submit-issue"
                      :disabled="submitDisabled"
                      :title="submitDisabled ? 'Edit the qmd source to enable submission' : ''"
                    >Submit as issue</button>
                    <button
                      class="tahrir-btn primary tahrir-split-arrow"
                      type="button"
                      id="tahrir-pr-menu-button"
                      data-action="toggle-pr-menu"
                      aria-label="More issue options"
                      aria-controls="tahrir-pr-menu"
                      aria-haspopup="menu"
                      :aria-expanded="s.prMenuOpen ? 'true' : 'false'"
                      title="More issue options"
                    >
                      ▾
                    </button>
                    <div v-if="s.prMenuOpen" id="tahrir-pr-menu" class="tahrir-pr-menu" role="menu" aria-labelledby="tahrir-pr-menu-button">
                      <button
                        class="tahrir-pr-menu-item"
                        type="button"
                        role="menuitem"
                        data-action="submit-highlighted-issue"
                        :aria-disabled="(!s.selectedQmdText) ? 'true' : 'false'"
                        :title="
                          s.selectedQmdText
                            ? 'Submit an issue about the highlighted qmd text'
                            : 'Highlight text in the qmd source first'
                        "
                      >Submit an issue about highlighted text</button>
                    </div>
                  </span>
                </template>
              </template>
              <template v-else-if="!s.gatewayOAuthConfigured">
                <span class="tahrir-hint">GitHub login is not configured</span>
                <template v-if="repo">
                  <span class="tahrir-split">
                    <button
                      class="tahrir-btn primary"
                      type="button"
                      data-action="submit-issue"
                      :disabled="submitDisabled"
                      :title="submitDisabled ? 'Edit the qmd source to enable submission' : ''"
                    >Submit as issue</button>
                    <button
                      class="tahrir-btn primary tahrir-split-arrow"
                      type="button"
                      id="tahrir-pr-menu-button"
                      data-action="toggle-pr-menu"
                      aria-label="More issue options"
                      aria-controls="tahrir-pr-menu"
                      aria-haspopup="menu"
                      :aria-expanded="s.prMenuOpen ? 'true' : 'false'"
                      title="More issue options"
                    >
                      ▾
                    </button>
                    <div v-if="s.prMenuOpen" id="tahrir-pr-menu" class="tahrir-pr-menu" role="menu" aria-labelledby="tahrir-pr-menu-button">
                      <button
                        class="tahrir-pr-menu-item"
                        type="button"
                        role="menuitem"
                        data-action="submit-highlighted-issue"
                        :aria-disabled="(!s.selectedQmdText) ? 'true' : 'false'"
                        :title="
                          s.selectedQmdText
                            ? 'Submit an issue about the highlighted qmd text'
                            : 'Highlight text in the qmd source first'
                        "
                      >Submit an issue about highlighted text</button>
                    </div>
                  </span>
                </template>
              </template>
              <template v-else-if="!s.session?.authenticated">
                <button class="tahrir-btn primary" type="button" data-action="sign-in">Sign in with GitHub</button>
                <template v-if="repo">
                  <span class="tahrir-split">
                    <button
                      class="tahrir-btn"
                      type="button"
                      data-action="submit-issue"
                      :disabled="submitDisabled"
                      :title="submitDisabled ? 'Edit the qmd source to enable submission' : ''"
                    >Submit as issue</button>
                    <button
                      class="tahrir-btn tahrir-split-arrow"
                      type="button"
                      id="tahrir-pr-menu-button"
                      data-action="toggle-pr-menu"
                      aria-label="More issue options"
                      aria-controls="tahrir-pr-menu"
                      aria-haspopup="menu"
                      :aria-expanded="s.prMenuOpen ? 'true' : 'false'"
                      title="More issue options"
                    >
                      ▾
                    </button>
                    <div v-if="s.prMenuOpen" id="tahrir-pr-menu" class="tahrir-pr-menu" role="menu" aria-labelledby="tahrir-pr-menu-button">
                      <button
                        class="tahrir-pr-menu-item"
                        type="button"
                        role="menuitem"
                        data-action="submit-highlighted-issue"
                        :aria-disabled="(!s.selectedQmdText) ? 'true' : 'false'"
                        :title="
                          s.selectedQmdText
                            ? 'Submit an issue about the highlighted qmd text'
                            : 'Highlight text in the qmd source first'
                        "
                      >Submit an issue about highlighted text</button>
                    </div>
                  </span>
                </template>
              </template>
              <template v-else>
                <template v-if="repo && s.repoAccess && !s.repoAccess.canPush">
                  <a
                    v-if="s.repoAccess.fork"
                    class="tahrir-btn subtle"
                    :href="forkUrl"
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Open your fork on GitHub"
                  >Fork: {{ s.repoAccess.fork.fullName }}<span class="tahrir-sr-only"> (opens in a new tab)</span></a>
                  <button
                    v-else
                    class="tahrir-btn"
                    type="button"
                    data-action="create-fork"
                    :disabled="s.submitBusy || s.creatingFork"
                    title="Create your own GitHub fork so you can open a PR without upstream write access"
                  >{{ s.creatingFork ? 'Creating fork…' : 'Create fork' }}</button>
                </template>
                <span class="tahrir-split">
                  <template v-if="latestPr">
                    <button
                      class="tahrir-btn primary"
                      type="button"
                      data-action="update-pr"
                      :disabled="updateDisabled"
                    >
                      Update PR #{{ latestPr.prNumber }}
                    </button>
                  </template>
                  <button
                    v-else
                    class="tahrir-btn primary"
                    type="button"
                    data-action="create-pr"
                    :disabled="submitDisabled"
                    :title="submitDisabled ? 'Edit the qmd source to enable submission' : ''"
                  >
                    Create PR
                  </button>
                  <button
                    class="tahrir-btn primary tahrir-split-arrow"
                    type="button"
                    id="tahrir-pr-menu-button"
                    data-action="toggle-pr-menu"
                    aria-label="More PR options"
                    aria-controls="tahrir-pr-menu"
                    aria-haspopup="menu"
                    :aria-expanded="s.prMenuOpen ? 'true' : 'false'"
                    :title="latestPr ? 'More PR options' : 'More create options'"
                    :disabled="s.submitBusy"
                  >
                    ▾
                  </button>
                  <div v-if="s.prMenuOpen" id="tahrir-pr-menu" class="tahrir-pr-menu" role="menu" aria-labelledby="tahrir-pr-menu-button">
                    <template v-if="latestPr">
                      <button
                        class="tahrir-pr-menu-item"
                        type="button"
                        role="menuitem"
                        data-action="new-pr"
                        :aria-disabled="(submitDisabled) ? 'true' : 'false'"
                        title="Open a new pull request for this page from the current base branch"
                      >Open new PR</button>
                      <button
                        v-if="latestPr.placement === 'upstream'"
                        class="tahrir-pr-menu-item"
                        type="button"
                        role="menuitem"
                        data-action="stack-pr"
                        :aria-disabled="(updateDisabled) ? 'true' : 'false'"
                        :title="`Open a new PR on top of PR #${latestPr.prNumber}`"
                      >New stacked PR</button>
                      <div v-else id="tahrir-pr-stack-note" class="tahrir-pr-menu-note" role="note">
                        New stacked PR needs write access to the upstream repository. Use Update PR or Submit as issue
                        instead, or ask a maintainer for access.
                      </div>
                    </template>
                    <button
                      class="tahrir-pr-menu-item"
                      type="button"
                      role="menuitem"
                      data-action="submit-issue"
                      :aria-disabled="(submitDisabled) ? 'true' : 'false'"
                    >Submit as issue</button>
                    <button
                      class="tahrir-pr-menu-item"
                      type="button"
                      role="menuitem"
                      data-action="submit-highlighted-issue"
                      :aria-disabled="(!s.selectedQmdText) ? 'true' : 'false'"
                      :title="
                        s.selectedQmdText
                          ? 'Submit an issue about the highlighted qmd text'
                          : 'Highlight text in the qmd source first'
                      "
                    >Submit an issue about highlighted text</button>
                  </div>
                </span>
              </template>
            </template>
          </span>
        </div>
        <div class="tahrir-footer-brand">
          <a
            v-if="repoUrl"
            class="tahrir-brand-link tahrir-repo-link"
            :href="repoUrl"
            target="_blank"
            rel="noopener noreferrer"
            title="Open the book repository on GitHub"
          >Open GitHub repo<span class="tahrir-sr-only"> (opens in a new tab)</span></a>
          <button
            class="tahrir-brand-link"
            type="button"
            data-action="report-tahrir-issue"
            title="Open a prefilled GitHub issue about Tahrir"
          >Report a problem</button>
          <a
            class="tahrir-powered-link"
            href="https://github.com/mohdibntarek/tahrir"
            target="_blank"
            rel="noopener noreferrer"
          >Powered by Tahrir<span class="tahrir-sr-only"> (opens in a new tab)</span></a>
        </div>
      </footer>
    </section>
    <div ref="localHelpEl" class="tahrir-local-help" :hidden="!s.localHelpOpen" role="dialog" aria-modal="true" aria-labelledby="tahrir-local-help-title">
      <div class="tahrir-local-help-backdrop" data-action="close-local-help"></div>
      <section class="tahrir-local-help-card" tabindex="-1">
        <header class="tahrir-local-help-head">
          <div>
            <div class="tahrir-eyebrow">Localhost setup</div>
            <h3 id="tahrir-local-help-title">Run Tahrir on your machine</h3>
          </div>
          <button
            ref="localHelpCloseEl"
            class="tahrir-btn tahrir-icon"
            type="button"
            data-action="close-local-help"
            aria-label="Close localhost instructions"
            title="Close (Escape)"
          >×</button>
        </header>
        <p>
          Use the localhost setup to review a public book repository with Quarto running on your own machine.
          It works on <strong>Windows, macOS and Linux</strong> with minimal dependencies: Bun, Quarto and Git.
          No Node.js, npm or Docker is required. In-window GitHub sign-in is opt-in: export <code>TAHRIR_GITHUB_TOKEN</code> or GitHub OAuth credentials and add <code>--local-auth</code> when starting; manual issue handoff works without sign-in.
          The cloned book's HTML is served with scripts stripped and a strict CSP. Code execution stays off by default; opt in with <code>--local-execution</code> only if you trust the book.
        </p>
        <div class="tahrir-local-help-note">
          <strong>Local Quarto only works in this localhost setup.</strong>
          It runs Quarto on the gateway machine, never in your browser, and is not available on public/static deployments.
          Public deployments use prebuilt static previews with no code execution.
        </div>
        <ol>
          <li>
            Install prerequisites using your normal OS installer:
            <ul>
              <li>
                <a href="https://bun.sh/docs/installation" target="_blank" rel="noopener noreferrer">Bun 1.3+<span class="tahrir-sr-only"> (opens in a new tab)</span></a>
                — macOS/Linux: <code>curl -fsSL https://bun.sh/install | bash</code>;
                Windows PowerShell: <code>powershell -c "irm bun.sh/install.ps1 | iex"</code>
              </li>
              <li><a href="https://quarto.org/docs/get-started/" target="_blank" rel="noopener noreferrer">Quarto<span class="tahrir-sr-only"> (opens in a new tab)</span></a> for your OS</li>
              <li><a href="https://git-scm.com/downloads" target="_blank" rel="noopener noreferrer">Git<span class="tahrir-sr-only"> (opens in a new tab)</span></a> (used to clone the repositories)</li>
              <li>Optional: a GitHub token or OAuth App credentials plus <code>--local-auth</code> for in-window sign-in; manual issue handoff works without them</li>
            </ul>
          </li>
          <li>
            Shallow-clone Tahrir (downloads only the latest snapshot, not full history) and install its dependencies — the same commands work in PowerShell, Windows Terminal/CMD, macOS Terminal and Linux shells:
            <pre><code>git clone --depth 1 https://github.com/mohdibntarek/tahrir.git
cd tahrir
bun install</code></pre>
          </li>
          <li>
            Start the local review server. This command automatically uses the repository configured for this book, and
            <code>local:review</code> shallow-clones that book repository (latest snapshot only) to keep downloads small:
            <pre><code>{{ localHelpCommand }}</code></pre>
            <p v-if="localHelpRepo" class="tahrir-local-help-repo">
              Book repository: <code>{{ localHelpRepo }}</code><template v-if="localHelpFolder"> · book folder: <code>{{ localHelpFolder }}</code></template>
            </p>
            <p v-else class="tahrir-local-help-repo">
              Replace <code>owner/book</code> with the GitHub repository that contains this book (and add
              <code>--folder path/to/book</code> if the book is in a subfolder).
            </p>
            Open the localhost URL printed in the terminal (the script opens the first chapter automatically). The book is served on <code>http://localhost:8787</code> and the gateway on <code>http://localhost:8788</code>; both are loopback-only, so do not expose them through a proxy. Press <code>Ctrl+C</code> to stop the server; if the port is busy, add <code>--port 8788</code> (the gateway uses the next port).
          </li>
          <li>
            Optional code execution: make sure the runtime required by the book (Python, R, Julia, etc.) is installed,
            stop the server with <code>Ctrl+C</code>, then rerun the full command with <code>--local-execution</code>:
            <pre><code>{{ localHelpExecutionCommand }} --local-auth</code></pre>
            Reload the page, sign in with GitHub if needed, then choose <strong>Local Quarto</strong> in the preview
            mode selector (it is not selected automatically). Add <code>--local-auth</code> only when you trust the book
            and have configured GitHub credentials. Without <code>--local-execution</code>, markdown-only edits
            render locally and code outputs stay unexecuted.
          </li>
        </ol>
        <p>
          <a
            href="https://github.com/mohdibntarek/tahrir/blob/main/docs/github.md#localhost-clone-setup-opt-in"
            target="_blank"
            rel="noopener noreferrer"
          >Read the full localhost setup instructions<span class="tahrir-sr-only"> (opens in a new tab)</span></a>
        </p>
      </section>
    </div>
    <div
      ref="dialogEl"
      class="tahrir-submit-preview"
      :class="{ 'is-busy': s.submittingPreview }"
      :hidden="!s.pendingSubmission"
      role="dialog"
      aria-modal="true"
      aria-busy="s.submittingPreview ? 'true' : 'false'"
      aria-labelledby="tahrir-submit-preview-title"
    >
      <div class="tahrir-submit-preview-backdrop" data-action="cancel-submit"></div>
      <section class="tahrir-submit-preview-card" tabindex="-1">
        <header class="tahrir-submit-preview-head">
          <div>
            <div class="tahrir-eyebrow">Preview</div>
            <h3 id="tahrir-submit-preview-title" class="tahrir-submit-preview-title">
              {{ s.pendingSubmission?.heading ?? 'Review before submitting' }}
            </h3>
          </div>
          <button
            class="tahrir-btn tahrir-icon"
            type="button"
            data-action="cancel-submit"
            aria-label="Close preview"
            title="Cancel (Escape)"
          >
            ×
          </button>
        </header>
        <div class="tahrir-submit-preview-content">
          <div class="tahrir-submit-preview-error" role="alert" :hidden="!s.previewError">
            {{ s.previewError }}
          </div>
          <div v-if="s.previewFallbackUrl" class="tahrir-submit-preview-fallback-row">
            <a
              class="tahrir-btn primary tahrir-preview-fallback"
              :href="s.previewFallbackUrl"
              target="_blank"
              rel="noopener noreferrer"
            >Open GitHub issue form<span class="tahrir-sr-only"> (opens in a new tab)</span></a>
          </div>
          <dl class="tahrir-submit-preview-meta">
            <template v-for="item in s.pendingSubmission?.meta ?? []" :key="`${item.label}:${item.value}`">
              <dt>{{ item.label }}</dt>
              <dd>{{ item.value }}</dd>
            </template>
          </dl>
          <div class="tahrir-submit-preview-field">
            <div class="tahrir-submit-preview-field-head">
              <label class="tahrir-submit-preview-label" for="tahrir-submit-preview-title-input">Title</label>
            </div>
            <div
              class="tahrir-submit-preview-highlight-wrap tahrir-submit-preview-title-wrap"
              :class="{ 'is-disabled': s.submittingPreview }"
            >
              <pre
                ref="titleHighlightEl"
                class="tahrir-editor-highlight tahrir-submit-preview-highlight tahrir-submit-preview-title-highlight"
                aria-hidden="true"
              ><code v-html="highlightedPreviewTitle"></code></pre>
              <input
                id="tahrir-submit-preview-title-input"
                ref="titleInputEl"
                class="tahrir-submit-preview-input tahrir-submit-preview-title-input"
                type="text"
                maxlength="256"
                autocomplete="off"
                required
                aria-required="true"
                aria-describedby="tahrir-submit-preview-title-error"
                :aria-invalid="s.previewTitleError ? 'true' : 'false'"
                :disabled="s.submittingPreview"
                @click="onPreviewInputClick"
                @input="onPreviewTitleInput"
                @scroll="syncSubmissionScroll"
              />
            </div>
            <span id="tahrir-submit-preview-title-error" class="tahrir-submit-preview-validation" role="alert">{{ s.previewTitleError }}</span>
          </div>
          <div class="tahrir-submit-preview-field">
            <div class="tahrir-submit-preview-field-head">
              <label class="tahrir-submit-preview-label" for="tahrir-submit-preview-body-input">Body</label>
            </div>
            <div
              class="tahrir-submit-preview-highlight-wrap tahrir-submit-preview-body-wrap"
              :class="{ 'is-disabled': s.submittingPreview }"
            >
              <pre
                ref="bodyHighlightEl"
                class="tahrir-editor-highlight tahrir-submit-preview-highlight tahrir-submit-preview-body-highlight"
                aria-hidden="true"
              ><code v-html="highlightedPreviewBody"></code></pre>
              <textarea
                id="tahrir-submit-preview-body-input"
                ref="bodyInputEl"
                class="tahrir-submit-preview-textarea tahrir-submit-preview-body-input"
                rows="9"
                maxlength="20000"
                spellcheck="false"
                aria-describedby="tahrir-submit-preview-body-error"
                :aria-invalid="s.previewBodyError ? 'true' : 'false'"
                :disabled="s.submittingPreview"
                @click="onPreviewInputClick"
                @input="onPreviewBodyInput"
                @scroll="syncSubmissionScroll"
              ></textarea>
            </div>
            <span id="tahrir-submit-preview-body-error" class="tahrir-submit-preview-validation" role="alert">{{ s.previewBodyError }}</span>
          </div>
          <div class="tahrir-submit-preview-field tahrir-submit-preview-diff-field" :hidden="!s.pendingSubmission?.diff">
            <span class="tahrir-submit-preview-label">Source changes (read-only)</span>
            <pre class="tahrir-submit-preview-diff" tabindex="0" aria-label="Source changes diff">{{ s.pendingSubmission?.diff ?? '' }}</pre>
          </div>
        </div>
        <footer class="tahrir-submit-preview-actions">
          <span class="tahrir-hint">Nothing is sent until you confirm.</span>
          <button ref="cancelEl" class="tahrir-btn" type="button" data-action="cancel-submit" :disabled="s.submittingPreview">Cancel</button>
          <button
            ref="confirmEl"
            class="tahrir-btn primary"
            type="button"
            data-action="confirm-submit"
            :disabled="s.submittingPreview"
          >{{ s.previewConfirmLabel }}</button>
        </footer>
      </section>
    </div>
  </div>
</template>
