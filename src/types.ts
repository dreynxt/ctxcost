import type { AppConfig } from './config.js';
import type { IndexStore } from './store/db.js';
import type { ArtifactStore } from './store/artifacts.js';

export interface ContentBlock {
  type?: string;
  [key: string]: unknown;
}

export interface Message {
  role?: string;
  content?: string | ContentBlock[];
  [key: string]: unknown;
}

export interface Tool {
  name?: string;
  [key: string]: unknown;
}

export interface RequestBody {
  model?: string;
  messages?: Message[];
  tools?: Tool[];
  system?: unknown;
  max_tokens?: number;
  stream?: boolean;
  [key: string]: unknown;
}

export interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

export interface TransformFlags {
  pruneTools: boolean;
  dedupeReads: boolean;
  compressOutputs: boolean;
  compactReads: boolean;
  normalizePrefix: boolean;
  enforceFormat: boolean;
}

export interface PipelineContext {
  sessionId: string;
  project: string;
  turn: number;
  model: string;
  config: AppConfig;
  shadow: boolean;
  index?: IndexStore | null;
  artifacts?: ArtifactStore | null;
  log: (entry: Record<string, unknown>) => void;
}
