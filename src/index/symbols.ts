import { createRequire } from 'node:module';

export interface Symbol {
  path: string;
  startLine: number;
  endLine: number;
  name: string;
  signature: string;
  ret: string;
  doc: string;
  kind: string;
  refs: string[];
}

export interface Edge {
  from: string;
  to: string;
}

export type Lang = string;

const TS_GRAMMARS = new Set(['swift', 'kotlin', 'typescript', 'tsx']);

const NODE_TYPES: Record<string, Set<string>> = {
  swift: new Set([
    'function_declaration',
    'class_declaration',
    'struct_declaration',
    'protocol_declaration',
    'enum_declaration',
    'init_declaration',
  ]),
  kotlin: new Set([
    'function_declaration',
    'class_declaration',
    'object_declaration',
  ]),
  typescript: new Set([
    'function_declaration',
    'method_definition',
    'class_declaration',
    'interface_declaration',
    'type_alias_declaration',
  ]),
};

const KIND_MAP: Record<string, string> = {
  function_declaration: 'function',
  method_definition: 'method',
  class_declaration: 'class',
  struct_declaration: 'struct',
  protocol_declaration: 'protocol',
  enum_declaration: 'enum',
  object_declaration: 'object',
  init_declaration: 'init',
  interface_declaration: 'interface',
  type_alias_declaration: 'type',
};

interface TSNode {
  type: string;
  text: string;
  startPosition: { row: number; column: number };
  endPosition: { row: number; column: number };
  childCount: number;
  namedChildCount: number;
  child(i: number): TSNode | null;
  namedChild(i: number): TSNode | null;
  childForFieldName?(name: string): TSNode | null;
  descendantsOfType?(types: string[]): TSNode[];
  walk(): { gotoFirstChild(): boolean; gotoNextSibling(): boolean; gotoParent(): boolean };
}

interface TSParser {
  setLanguage(lang: unknown): void;
  parse(src: string): { rootNode: TSNode };
  delete(): void;
}

interface TSLanguage {
  nodeTypeCount?: number;
  id?: number;
}

const require2 = createRequire(import.meta.url);
const parsers = new Map<string, { parser: TSParser; wanted: Set<string> } | null>();

function loadLanguage(lang: string): unknown {
  try {
    if (!TS_GRAMMARS.has(lang)) return null;
    if (lang === 'swift') {
      const m = require2('tree-sitter-swift') as { language?: unknown } | unknown;
      return (m as { language?: unknown }).language ?? m;
    }
    if (lang === 'kotlin') {
      const m = require2('tree-sitter-kotlin') as { language?: unknown } | unknown;
      return (m as { language?: unknown }).language ?? m;
    }
    const m = require2('tree-sitter-typescript') as {
      languageTypescript?: unknown;
      typescript?: unknown;
      tsx?: unknown;
    };
    if (lang === 'tsx') return m.tsx ?? m.typescript;
    return m.languageTypescript ?? m.typescript ?? m;
  } catch {
    return null;
  }
}

const wantedFor = (lang: string): Set<string> =>
  NODE_TYPES[lang === 'tsx' ? 'typescript' : lang] ?? NODE_TYPES.typescript ?? new Set();

function getParser(lang: string): { parser: TSParser; wanted: Set<string> } | null {
  if (parsers.has(lang)) return parsers.get(lang) ?? null;
  const language = loadLanguage(lang);
  if (!language) {
    parsers.set(lang, null);
    return null;
  }
  try {
    const Parser = require2('tree-sitter') as { Parser?: new () => TSParser } | (new () => TSParser);
    const Ctor = (Parser as { Parser?: new () => TSParser }).Parser ?? (Parser as new () => TSParser);
    const parser = new Ctor();
    parser.setLanguage(language as TSLanguage);
    const entry = { parser, wanted: wantedFor(lang) };
    parsers.set(lang, entry);
    return entry;
  } catch {
    parsers.set(lang, null);
    return null;
  }
}

const EXT_TO_LANG: Record<string, string> = {
  '.swift': 'swift',
  '.kt': 'kotlin', '.kts': 'kotlin',
  '.ts': 'typescript', '.mts': 'typescript', '.cts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript',
  '.vue': 'vue', '.svelte': 'svelte',
  '.py': 'python', '.pyi': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java', '.scala': 'scala', '.sc': 'scala',
  '.rb': 'ruby',
  '.php': 'php', '.phtml': 'php',
  '.c': 'c', '.h': 'c',
  '.cpp': 'cpp', '.cc': 'cpp', '.cxx': 'cpp', '.hpp': 'cpp', '.hh': 'cpp', '.hxx': 'cpp',
  '.cs': 'csharp',
  '.m': 'objc', '.mm': 'objc',
  '.dart': 'dart',
  '.lua': 'lua',
  '.sh': 'sh', '.bash': 'sh', '.zsh': 'sh',
  '.sql': 'sql',
  '.ex': 'elixir', '.exs': 'elixir',
  '.hs': 'haskell', '.ml': 'ocaml', '.mli': 'ocaml',
  '.clj': 'clojure', '.cljs': 'clojure', '.cljc': 'clojure',
  '.erl': 'erlang', '.hrl': 'erlang',
  '.pl': 'perl', '.pm': 'perl',
  '.r': 'r', '.jl': 'julia',
  '.proto': 'protobuf', '.graphql': 'graphql',
};

function langOf(path: string): string | null {
  const dot = path.lastIndexOf('.');
  if (dot < 0) return null;
  return EXT_TO_LANG[path.slice(dot).toLowerCase()] ?? null;
}

function nameOf(node: TSNode): string {

  const byField = node.childForFieldName?.('name');
  if (byField && byField.text) return byField.text;
  for (let i = 0; i < node.namedChildCount; i++) {
    const c = node.namedChild(i);
    if (c && (c.type === 'identifier' || c.type === 'type_identifier' || c.type === 'simple_identifier')) {
      return c.text;
    }
  }
  return '';
}

function signatureOf(node: TSNode, source: string): string {
  const text = node.text;
  const nl = text.indexOf('\n');
  let sig = nl >= 0 ? text.slice(0, nl) : text;
  const brace = sig.indexOf('{');
  if (brace >= 0) sig = sig.slice(0, brace);
  sig = sig.trim();
  return sig.length > 200 ? sig.slice(0, 200) : sig;
}

function retOf(node: TSNode, signature: string): string {
  const fields = ['return_type', 'type', 'result'];
  for (const f of fields) {
    const c = node.childForFieldName?.(f);
    if (c && c.text) return c.text.trim().slice(0, 80);
  }
  const m = signature.match(/(?:->|:)\s*([A-Za-z_][\w<>\[\]|&.? ]*)/);
  return m?.[1]?.trim() ?? '';
}

function docOf(node: TSNode, lines: string[]): string {
  const start = node.startPosition.row;
  const docLines: string[] = [];
  for (let i = start - 1; i >= 0 && docLines.length < 5; i--) {
    const l = (lines[i] ?? '').trim();
    if (l.startsWith('//') || l.startsWith('///') || l.startsWith('*') || l.startsWith('/*')) {
      docLines.unshift(l.replace(/^(\/\/\/?|\*|\/\*)\s?/, ''));
    } else if (l === '' || l.startsWith('@')) {
      continue;
    } else {
      break;
    }
  }
  return docLines.join(' ').trim().slice(0, 100);
}

function collectNodes(node: TSNode, wanted: Set<string>, out: TSNode[]): void {
  if (wanted.has(node.type)) out.push(node);
  for (let i = 0; i < node.namedChildCount; i++) {
    const c = node.namedChild(i);
    if (c) collectNodes(c, wanted, out);
  }
}

function collectIdentifiers(node: TSNode, out: Set<string>): void {
  if (node.type === 'identifier' || node.type === 'type_identifier' || node.type === 'simple_identifier' || node.type === 'property_identifier') {
    out.add(node.text);
  }
  for (let i = 0; i < node.namedChildCount; i++) {
    const c = node.namedChild(i);
    if (c) collectIdentifiers(c, out);
  }
}

interface FallbackDecl {
  kind: string;
  name: string;
  signature: string;
  ret: string;
  line: number;
}

const FALLBACK_RES: Record<string, { re: RegExp; kind: string }[]> = {
  swift: [
    { re: /^\s*(?:public|private|internal|fileprivate|open|static|final|override|mutating|nonmutating|class|convenience|required|lazy|weak|unowned|@\w+\s*)*func\s+([A-Za-z_]\w*)\s*\(/, kind: 'function' },
    { re: /^\s*(?:public|private|internal|fileprivate|open|final|indirect|@\w+\s*)*(?:class|struct|protocol|enum)\s+([A-Za-z_]\w*)/, kind: 'type' },
    { re: /^\s*(?:public|private|internal|fileprivate|open|convenience|required|override|init|deinit)\s*[?(<]?\s*([A-Za-z_]\w*)?\s*\(/, kind: 'init' },
  ],
  kotlin: [
    { re: /^\s*(?:public|private|internal|protected|open|final|abstract|override|suspend|inline|tailrec|operator|infix|external|@\w+\s*)*fun\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\(/, kind: 'function' },
    { re: /^\s*(?:public|private|internal|protected|open|final|abstract|data|sealed|inner|enum|annotation|value|companion|@\w+\s*)*(?:class|object|interface)\s+([A-Za-z_]\w*)/, kind: 'type' },
  ],
  typescript: [
    { re: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/, kind: 'function' },
    { re: /^\s*(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: 'class' },
    { re: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/, kind: 'interface' },
    { re: /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*=/, kind: 'type' },
    { re: /^\s*(?:export\s+)?enum\s+([A-Za-z_$][\w$]*)/, kind: 'enum' },
  ],
  javascript: [],
  python: [
    { re: /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/, kind: 'function' },
    { re: /^\s*class\s+([A-Za-z_]\w*)/, kind: 'type' },
  ],
  go: [
    { re: /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(/, kind: 'function' },
    { re: /^\s*type\s+([A-Za-z_]\w*)\s+(?:struct|interface)\b/, kind: 'type' },
  ],
  rust: [
    { re: /^\s*(?:pub(?:\s*\([^)]*\))?\s+)*(?:async\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?fn\s+([A-Za-z_]\w*)/, kind: 'function' },
    { re: /^\s*(?:pub(?:\s*\([^)]*\))?\s+)*(?:struct|enum|trait|union|type|impl)\s+([A-Za-z_]\w*)/, kind: 'type' },
  ],
  java: [
    { re: /^\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:(?:public|private|protected|abstract|final|static|sealed|non-sealed|strictfp)\s+)*(?:class|interface|enum|record|@interface)\s+([A-Za-z_]\w*)/, kind: 'type' },
    { re: /^\s+(?:public|protected|private)\s+(?:(?:static|final|abstract|synchronized|native|strictfp)\s+)*[\w<>\[\],.?*&]+\s+([A-Za-z_]\w*)\s*\(/, kind: 'function' },
  ],
  csharp: [
    { re: /^\s*(?:\[[\w.]+\]\s*)*(?:(?:public|private|protected|internal|static|abstract|sealed|partial|readonly|unsafe|new|virtual|override)\s+)*(?:class|interface|struct|enum|record)\s+([A-Za-z_]\w*)/, kind: 'type' },
    { re: /^\s+(?:public|private|protected|internal)\s+(?:(?:static|async|virtual|override|sealed|abstract|extern|partial|new|readonly|unsafe)\s+)*[\w<>\[\],.?*&]+\s+([A-Za-z_]\w*)\s*\(/, kind: 'function' },
  ],
  cpp: [
    { re: /^\s*(?:template\s*<[^>]*>\s*)?(?:(?:class|struct|enum|union)\s+([A-Za-z_]\w*))/, kind: 'type' },
    { re: /^\s*(?:[A-Za-z_][\w:<>,*&\s]+?)\s+([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:const)?\s*(?:noexcept)?\s*\{?\s*$/, kind: 'function' },
  ],
  c: [
    { re: /^\s*(?:typedef\s+)?(?:struct|enum|union)\s+([A-Za-z_]\w*)/, kind: 'type' },
    { re: /^\s*(?:static\s+)?(?:inline\s+)?[A-Za-z_][\w\s\*]*?\s+([A-Za-z_]\w*)\s*\([^;]*\)\s*\{?\s*$/, kind: 'function' },
  ],
  ruby: [
    { re: /^\s*def\s+(?:self\.)?([A-Za-z_]\w*[!?=]?)/, kind: 'function' },
    { re: /^\s*(?:class|module)\s+([A-Z][\w:]*)/, kind: 'type' },
  ],
  php: [
    { re: /^\s*(?:public|private|protected|static|abstract|final|readonly|\s)*function\s+([A-Za-z_]\w*)\s*\(/, kind: 'function' },
    { re: /^\s*(?:(?:public|private|protected|abstract|final|readonly)\s+)*(?:class|interface|trait|enum)\s+([A-Za-z_]\w*)/, kind: 'type' },
  ],
  lua: [
    { re: /^\s*(?:local\s+)?function\s+(?:[A-Za-z_]\w*\.)*([A-Za-z_]\w*)\s*\(/, kind: 'function' },
  ],
  dart: [
    { re: /^\s*(?:(?:abstract|base|interface|final|sealed|mixin)\s+)*(?:class|mixin|enum|extension)\s+([A-Za-z_]\w*)/, kind: 'type' },
    { re: /^\s*(?:static\s+)?(?:[\w<>\[\]?]+\s+)+([A-Za-z_]\w*)\s*\([^;{}]*\)\s*(?:async\s*)?[{=]?\s*$/, kind: 'function' },
  ],
  objc: [
    { re: /^\s*(?:@interface|@implementation|@protocol)\s+([A-Za-z_]\w*)/, kind: 'type' },
    { re: /^\s*[-+]\s*(?:\([^)]*\)\s*)?([A-Za-z_][\w<>\s\*]*?)\s*([A-Za-z_]\w*)\s*:\s*(?:\([^)]*\)\s*)?/, kind: 'function' },
  ],
  sh: [
    { re: /^\s*(?:function\s+)?([A-Za-z_]\w*)\s*\(\)\s*\{/, kind: 'function' },
  ],
  generic: [
    { re: /^\s*(?:export\s+)?(?:public|private|protected|static|final|abstract|async|virtual|override|open|internal|suspend|inline|operator|infix|data|sealed|mutating|nonmutating|lazy|weak|unowned|convenience|required|local|default|declare|partial|unsafe|extern|new|virtual|override|synchronized|transient|volatile|native|strictfp|constexpr|friend|typename|using|namespace|module|record|actor|extension|macro|out|inout|borrowing|consuming|indirect|distributed|optional|dynamic|package|@\w+(?:\.[\w.]+)?(?:\([^)]*\))?\s*)*(?:def|function|func|fn|fun|sub)\s+([A-Za-z_$][\w$]*)\s*\(/, kind: 'function' },
    { re: /^\s*(?:export\s+)?(?:public|private|protected|static|final|abstract|open|internal|data|sealed|value|companion|readonly|unsafe|extern|new|virtual|override|synchronized|transient|volatile|native|strictfp|constexpr|friend|template|typename|using|namespace|module|record|actor|extension|macro|out|inout|borrowing|consuming|indirect|distributed|optional|dynamic|package|@\w+(?:\.[\w.]+)?(?:\([^)]*\))?\s*)*(?:class|struct|interface|enum|trait|object|union|protocol|namespace|module|record|actor|extension|concept|type)\s+([A-Za-z_$][\w$]*)/, kind: 'type' },
  ],
  tsx: [],
};
const TS_FALLBACK = FALLBACK_RES.typescript ?? [];
FALLBACK_RES.tsx = TS_FALLBACK;
FALLBACK_RES.javascript = TS_FALLBACK;
FALLBACK_RES.vue = TS_FALLBACK;
FALLBACK_RES.svelte = TS_FALLBACK;
FALLBACK_RES.scala = FALLBACK_RES.java ?? [];
FALLBACK_RES.perl = FALLBACK_RES.ruby ?? [];
FALLBACK_RES.sql = [
  { re: /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|VIEW|FUNCTION|PROCEDURE|INDEX|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w".]+)/i, kind: 'type' },
];

function fallbackSymbols(path: string, source: string, lang: string): Symbol[] {
  const rules = FALLBACK_RES[lang] ?? FALLBACK_RES.generic ?? [];
  const lines = source.split('\n');
  const decls: FallbackDecl[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    for (const { re, kind } of rules) {
      const m = line.match(re);
      if (m && m[1]) {
        decls.push({
          kind: kind === 'type' ? guessTypeKind(line) : kind,
          name: m[1],
          signature: line.trim().slice(0, 200),
          ret: extractRet(line),
          line: i + 1,
        });
        break;
      }
    }
  }
  if (decls.length === 0) return [];

  const endLines = decls.map((d) => {
    let depth = 0;
    let started = false;
    for (let i = d.line - 1; i < lines.length; i++) {
      for (const ch of lines[i]!) {
        if (ch === '{') { depth++; started = true; }
        else if (ch === '}') depth--;
      }
      if (started && depth <= 0) return i + 1;
      if (i - d.line > 400) break;
    }
    return d.line;
  });

  const names = new Set(decls.map((d) => d.name));
  return decls.map((d, idx) => {
    const docLines: string[] = [];
    for (let i = d.line - 2; i >= 0 && docLines.length < 5; i--) {
      const l = (lines[i] ?? '').trim();
      if (l.startsWith('//') || l.startsWith('///') || l.startsWith('*') || l.startsWith('/*')) {
        docLines.unshift(l.replace(/^(\/\/\/?|\*|\/\*)\s?/, ''));
      } else if (l === '' || l.startsWith('@')) {
        continue;
      } else break;
    }

    const body = lines.slice(d.line - 1, endLines[idx]).join('\n');
    const refs = new Set<string>();
    for (const m of body.matchAll(/[A-Za-z_$][\w$]*/g)) {
      if (names.has(m[0]) && m[0] !== d.name) refs.add(m[0]);
    }
    return {
      path,
      startLine: d.line,
      endLine: endLines[idx]!,
      name: d.name,
      signature: d.signature,
      ret: d.ret,
      doc: docLines.join(' ').trim().slice(0, 100),
      kind: d.kind,
      refs: [...refs],
    };
  });
}

function guessTypeKind(line: string): string {
  if (/\bclass\b/.test(line)) return 'class';
  if (/\bstruct\b/.test(line)) return 'struct';
  if (/\bprotocol\b/.test(line)) return 'protocol';
  if (/\benum\b/.test(line)) return 'enum';
  if (/\binterface\b/.test(line)) return 'interface';
  if (/\bobject\b/.test(line)) return 'object';
  if (/\bimpl\b/.test(line)) return 'impl';
  if (/\btrait\b/.test(line)) return 'trait';
  if (/\brecord\b/.test(line)) return 'record';
  if (/\bmodule\b/.test(line)) return 'module';
  if (/\bnamespace\b/.test(line)) return 'namespace';
  if (/\bmixin\b/.test(line)) return 'mixin';
  if (/\bextension\b/.test(line)) return 'extension';
  if (/\bunion\b/.test(line)) return 'union';
  if (/\bactor\b/.test(line)) return 'actor';
  return 'type';
}

function extractRet(line: string): string {
  const arrow = line.match(/->\s*([A-Za-z_][\w<>\[\]|&.? ]*)/);
  if (arrow) return arrow[1]!.trim().slice(0, 80);
  const colon = line.match(/:\s*([A-Za-z_][\w<>\[\]|&.? ]*)\s*[{=]?\s*$/);
  if (colon) return colon[1]!.trim().slice(0, 80);
  return '';
}

export function extractSymbols(path: string, source: string, lang?: Lang | null): Symbol[] {
  const effective = lang ?? langOf(path);
  if (!effective) return [];
  if (TS_GRAMMARS.has(effective)) {
    try {
      const syms = extractWithTreeSitter(path, source, effective);
      if (syms.length > 0) return syms;
    } catch {
    }
  }
  return fallbackSymbols(path, source, effective);
}

function extractWithTreeSitter(path: string, source: string, lang: string): Symbol[] {
  const entry = getParser(lang);
  if (!entry) return [];
  const { parser, wanted } = entry;

  const tree = parser.parse(source);

  const decls: TSNode[] = [];
  collectNodes(tree.rootNode, wanted, decls);
  if (decls.length === 0) return [];

  const lines = source.split('\n');
  const allNames = new Set<string>();
  const firstPass: { node: TSNode; name: string; signature: string; ret: string; doc: string; kind: string }[] = [];

  for (const node of decls) {
    const name = nameOf(node);
    if (!name) continue;
    const signature = signatureOf(node, source);
    const ret = retOf(node, signature);
    const doc = docOf(node, lines);
    const kind = KIND_MAP[node.type] ?? node.type;
    allNames.add(name);
    firstPass.push({ node, name, signature, ret, doc, kind });
  }

  const symbols: Symbol[] = firstPass.map((p) => {
    const refs = new Set<string>();
    collectIdentifiers(p.node, refs);
    refs.delete(p.name);
    const filtered = [...refs].filter((r) => allNames.has(r) && r !== p.name);
    return {
      path,
      startLine: p.node.startPosition.row + 1,
      endLine: p.node.endPosition.row + 1,
      name: p.name,
      signature: p.signature,
      ret: p.ret,
      doc: p.doc,
      kind: p.kind,
      refs: filtered,
    };
  });

  return symbols;
}

export function langForPath(path: string): Lang | null {
  return langOf(path);
}
