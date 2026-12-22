export interface RepoConfig {
  owner: string;
  name: string;
  defaultBranch?: string;
}

export interface ChapterRef {
  id: string;
  title: string;
  qmdPath: string;
  qmdUrl: string;
  ipynbUrl: string;
  htmlPath?: string;
}

export interface ReviewManifest {
  bookTitle?: string;
  repo?: RepoConfig;
  /** Optional branch the reviewed pages were built from. */
  branch?: string;
  /** Optional release tag when the reviewed pages were built from a release. */
  release?: string;
  /** Optional book directory inside the repository (for example "examples/book"). */
  bookFolder?: string;
  chapters: ChapterRef[];
}

export interface TahrirReviewConfig {
  projectId: string;
  manifestUrl: string;
  gatewayUrl?: string | null;
  /** Optional trusted local/self-hosted Quarto preview render endpoint. */
  previewEndpoint?: string | null;
  title?: string;
  autoOpen?: boolean;
  repo?: RepoConfig;
  /** Optional target repository for the "Report a problem" action; defaults to mohdibntarek/tahrir. */
  feedbackRepo?: RepoConfig;
  labels?: string[];
}

export type QmdBlockType = 'prose' | 'heading' | 'code' | 'list' | 'math' | 'table' | 'other';

export interface QmdBlock {
  id: string;
  type: QmdBlockType;
  startLine: number;
  endLine: number;
  startOffset: number;
  endOffset: number;
  raw: string;
}

export interface MatchCandidate {
  block: QmdBlock;
  score: number;
}

export interface MatchResult {
  status: 'matched' | 'ambiguous' | 'none';
  best?: MatchCandidate;
  candidates: MatchCandidate[];
}

export type SubmissionMode = 'create_pr' | 'update_pr' | 'stacked_pr' | 'issue';

export interface SubmissionRef {
  id: string;
  mode: SubmissionMode;
  placement?: 'upstream' | 'fork';
  owner?: string;
  repo?: string;
  branch?: string;
  baseBranch?: string;
  prNumber?: number;
  prUrl?: string;
  issueNumber?: number;
  issueUrl?: string;
  submittedText?: string;
  createdAt: string;
}

export interface ReviewDraft {
  key: string;
  projectId: string;
  chapterId: string;
  qmdPath: string;
  text: string;
  baseText: string;
  updatedAt: string;
  threadId: string;
  login?: string;
  submissions: SubmissionRef[];
}

export interface NotebookOutput {
  output_type?: string;
  text?: string | string[];
  data?: Record<string, unknown>;
  ename?: string;
  evalue?: string;
  traceback?: string[];
}

export interface NotebookCell {
  id?: string;
  cell_type: 'markdown' | 'code' | 'raw' | string;
  source: string | string[];
  metadata?: Record<string, unknown>;
  outputs?: NotebookOutput[];
  execution_count?: number | null;
}

export interface NotebookDocument {
  cells: NotebookCell[];
  metadata?: Record<string, unknown>;
  nbformat?: number;
  nbformat_minor?: number;
}

export interface ReviewWindowApi {
  open(): void;
  close(): void;
  init(): Promise<void>;
  destroy(): void;
}
