import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_NOTEBOOK_BYTES = 10 * 1024 * 1024;
const KILL_GRACE_MS = 250;

export interface LocalPreviewOptions {
  quartoBin?: string;
  timeoutMs?: number;
}

function previewEnv(cwd: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? '',
    HOME: cwd,
    USERPROFILE: cwd,
    TMPDIR: cwd,
    TMP: cwd,
    TEMP: cwd,
    XDG_CONFIG_HOME: join(cwd, '.config'),
    XDG_CACHE_HOME: join(cwd, '.cache'),
    XDG_DATA_HOME: join(cwd, '.local', 'share'),
    JUPYTER_CONFIG_DIR: join(cwd, '.jupyter'),
    JUPYTER_RUNTIME_DIR: join(cwd, '.jupyter', 'runtime'),
    IPYTHONDIR: join(cwd, '.ipython'),
    MPLCONFIGDIR: join(cwd, '.matplotlib'),
    LANG: process.env.LANG ?? 'C.UTF-8',
    LC_ALL: process.env.LC_ALL ?? process.env.LANG ?? 'C.UTF-8',
    QUARTO_LOG_LEVEL: 'error',
  };
  if (process.platform === 'win32') {
    for (const key of [
      'SystemRoot',
      'SystemDrive',
      'ComSpec',
      'PATHEXT',
      'windir',
      'ProgramFiles',
      'ProgramFiles(x86)',
      'ProgramData',
      'NUMBER_OF_PROCESSORS',
      'OS',
      'PROCESSOR_ARCHITECTURE',
    ]) {
      const value = process.env[key];
      if (value) env[key] = value;
    }
  }
  // Only explicit interpreter overrides are passed through; arbitrary inherited
  // runtime search paths are not forwarded to submitted code.
  for (const key of ['QUARTO_PYTHON', 'QUARTO_R', 'QUARTO_JULIA']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function runQuarto(quartoBin: string, args: string[], cwd: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(quartoBin, args, {
      cwd,
      env: previewEnv(cwd),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    let stdout = '';
    let stderr = '';
    let outputBytes = 0;
    let timedOut = false;
    let overflow = false;
    let exited = false;
    let exitCode: number | null = null;
    let exitSignal: NodeJS.Signals | null = null;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let graceTimer: NodeJS.Timeout | undefined;
    let hardTimer: NodeJS.Timeout | undefined;

    const killGroup = () => {
      if (!child.pid) return;
      try {
        if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        // Process already exited.
      }
    };
    const destroyStreams = () => {
      try {
        child.stdout?.destroy();
      } catch {
        // Ignore.
      }
      try {
        child.stderr?.destroy();
      } catch {
        // Ignore.
      }
    };
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      if (hardTimer) clearTimeout(hardTimer);
      destroyStreams();
      if (error) reject(error);
      else resolve();
    };
    const finishFromExit = () => {
      if (settled) return;
      if (timedOut) {
        finish(new Error('Quarto preview render timed out'));
        return;
      }
      if (overflow) {
        finish(new Error('Quarto preview output was too large'));
        return;
      }
      if (exitCode !== 0) {
        const detail = (stderr || stdout || exitSignal || `Quarto exited with code ${exitCode ?? 'unknown'}`).trim().slice(-1200);
        finish(new Error(detail));
        return;
      }
      finish();
    };

    timer = setTimeout(() => {
      timedOut = true;
      killGroup();
      destroyStreams();
      if (!exited) hardTimer = setTimeout(() => finish(new Error('Quarto preview render timed out')), KILL_GRACE_MS);
    }, timeoutMs);
    const collect = (chunk: Buffer, stream: 'stdout' | 'stderr') => {
      outputBytes += chunk.byteLength;
      if (stream === 'stdout') stdout += chunk.toString('utf8');
      else stderr += chunk.toString('utf8');
      if (outputBytes > MAX_OUTPUT_BYTES) {
        overflow = true;
        killGroup();
        destroyStreams();
        if (!exited) hardTimer = setTimeout(() => finish(new Error('Quarto preview output was too large')), KILL_GRACE_MS);
      }
    };
    child.stdout.on('data', (chunk: Buffer) => collect(chunk, 'stdout'));
    child.stderr.on('data', (chunk: Buffer) => collect(chunk, 'stderr'));
    child.on('error', (error) => finish(error));
    child.on('exit', (code, signal) => {
      exited = true;
      exitCode = code;
      exitSignal = signal;
      killGroup();
      destroyStreams();
      graceTimer = setTimeout(finishFromExit, KILL_GRACE_MS);
    });
    child.on('close', () => {
      exited = true;
      if (graceTimer) clearTimeout(graceTimer);
      finishFromExit();
    });
  });
}

/**
 * Trusted/local-only live preview: writes the submitted qmd into an isolated
 * temporary directory and runs `quarto render chapter.qmd --to ipynb` there.
 *
 * SECURITY: this executes code cells from the submitted qmd on the gateway
 * host. It is intended for localhost review of trusted books only and must stay
 * disabled on a public or multi-tenant gateway. It runs with the same OS user,
 * filesystem and network access as the gateway process; use a disposable
 * container/VM if stronger isolation is required.
 */
/**
 * Quarto 1.10 drops image data when a figure chunk has `fig-*` label or
 * `fig-cap` options during `--to ipynb` conversion. Transform the temporary
 * copy (never the user's source) so figures render as image outputs and keep
 * captions as visible markdown text.
 */
export function prepareQmdForIpynbPreview(qmd: string): string {
  const lines = qmd.split('\n');
  const out: string[] = [];
  let fence: { char: string; length: number } | null = null;
  let caption: string | null = null;
  for (const line of lines) {
    if (!fence) {
      const openFence = /^\s*(`{3,}|~{3,})\s*\{/.exec(line);
      if (openFence) {
        fence = { char: openFence[1][0], length: openFence[1].length };
        caption = null;
        out.push(line);
        continue;
      }
      out.push(line.replace(/@fig-[\w-]+/g, 'the figure'));
      continue;
    }
    const closeRe = new RegExp(`^\\s*${fence.char}{${fence.length},}\\s*$`);
    if (closeRe.test(line)) {
      fence = null;
      out.push(line);
      if (caption) out.push('', `**${caption}**`);
      caption = null;
      continue;
    }
    if (/^\s*#\|\s*label:\s*fig-/.test(line)) continue;
    const cap = /^\s*#\|\s*fig-cap:\s*(.*)$/.exec(line);
    if (cap) {
      let value = cap[1].trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      caption = value;
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

export async function renderLocalPreview(qmd: string, options: LocalPreviewOptions = {}): Promise<unknown> {
  if (typeof qmd !== 'string' || qmd.trim().length === 0) throw new Error('qmd content is required');
  if (qmd.length > 500_000) throw new Error('qmd content is too large for preview');
  const workDir = await mkdtemp(join(tmpdir(), 'tahrir-preview-'));
  try {
    for (const dir of ['.config', '.cache', '.local/share', '.jupyter/runtime', '.ipython', '.matplotlib']) {
      await mkdir(join(workDir, dir), { recursive: true });
    }
    await writeFile(join(workDir, 'chapter.qmd'), prepareQmdForIpynbPreview(qmd), 'utf8');
    try {
      await runQuarto(
        options.quartoBin ?? 'quarto',
        ['render', 'chapter.qmd', '--to', 'ipynb', '--quiet'],
        workDir,
        options.timeoutMs ?? 30_000,
      );
    } catch (error) {
      const detail = (error instanceof Error ? error.message : 'Quarto preview render failed').trim();
      throw new Error(detail.slice(-1200));
    }
    const notebookPath = join(workDir, 'chapter.ipynb');
    const info = await stat(notebookPath);
    if (!info.isFile() || info.size > MAX_NOTEBOOK_BYTES) {
      throw new Error('Quarto preview render produced an oversized or invalid notebook');
    }
    const raw = await readFile(notebookPath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { cells?: unknown }).cells)) {
      throw new Error('Quarto preview render returned an invalid notebook');
    }
    return parsed;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
