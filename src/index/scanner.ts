import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, extname } from 'node:path';
import { createRequire } from 'node:module';

export interface ScannedFile {
  path: string;
  source: string;
}

const HARD_EXCLUDES = new Set([
  'node_modules',
  'Pods',
  'build',
  'DerivedData',
  '.gradle',
  '.dart_tool',
  'dist',
  'assets',
  '.git',
  '.next',
  '.nuxt',
  'coverage',
  'vendor',
]);

const EXCLUDED_EXT = new Set([
  '.lock', '.png', '.jpg', '.jpeg', '.gif', '.ico', '.pdf', '.zip', '.gz',
  '.mp4', '.mp3', '.woff', '.woff2', '.ttf', '.jar', '.class', '.o', '.a',
]);
const INCLUDED_EXT = new Set([

  '.swift', '.kt', '.kts', '.java', '.scala', '.sc', '.m', '.mm', '.dart',

  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte',

  '.py', '.pyi', '.rb', '.php', '.phtml', '.pl', '.pm', '.lua', '.r', '.jl',
  '.sh', '.bash', '.zsh', '.sql', '.graphql', '.proto', '.ex', '.exs',
  '.hs', '.ml', '.mli', '.clj', '.cljs', '.cljc', '.erl', '.hrl',

  '.c', '.h', '.cc', '.cpp', '.cxx', '.hpp', '.hh', '.hxx', '.cs',
  '.go', '.rs',
]);
const MAX_BYTES = 512 * 1024;

let ignoreFn: ((patterns: string[]) => (p: string) => boolean) | null = null;
try {
  const req = createRequire(import.meta.url);
  const ig = req('ignore') as { default?: unknown } | ((p?: unknown) => { add: (p: string) => unknown; ignores: (p: string) => boolean });
  const factory = (ig as { default?: never }).default ?? ig;
  ignoreFn = (patterns: string[]) => {
    const igInstance = (factory as (p?: unknown) => { add: (p: string) => unknown; ignores: (p: string) => boolean })();
    igInstance.add(patterns.join('\n'));
    return (p: string) => igInstance.ignores(p);
  };
} catch {
  ignoreFn = null;
}

async function loadGitignore(root: string): Promise<string[]> {
  try {
    const raw = await readFile(join(root, '.gitignore'), 'utf8');
    return raw.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && !l.startsWith('!'));
  } catch {
    return [];
  }
}

export async function* scanRepo(root: string, excludeGlobs: string[] = []): AsyncIterable<ScannedFile> {
  const gitignorePatterns = await loadGitignore(root);
  const allPatterns = [...gitignorePatterns, ...excludeGlobs];
  const isIgnored = ignoreFn ? ignoreFn(allPatterns) : () => false;

  async function* walk(dir: string): AsyncIterable<string> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = join(dir, e.name);
      const rel = relative(root, full);
      if (e.isDirectory()) {
        if (HARD_EXCLUDES.has(e.name) || e.name.startsWith('.')) continue;
        if (isIgnored(rel + '/')) continue;
        yield* walk(full);
      } else if (e.isFile()) {
        if (EXCLUDED_EXT.has(extname(e.name).toLowerCase())) continue;
        if (!INCLUDED_EXT.has(extname(e.name).toLowerCase())) continue;
        if (isIgnored(rel)) continue;
        yield full;
      }
    }
  }

  for await (const full of walk(root)) {
    try {
      const st = await stat(full);
      if (st.size > MAX_BYTES) continue;
      const source = await readFile(full, 'utf8');
      yield { path: relative(root, full), source };
    } catch {
    }
  }
}
