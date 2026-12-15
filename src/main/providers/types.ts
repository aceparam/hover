import type { ModelInfo, ProviderId } from '../../shared/types';
import type { ToolDef } from '../actions/tools';

export interface ImageData {
  mediaType: 'image/jpeg' | 'image/png';
  base64: string;
}

export interface ToolCall {
  id: string;
  name: string;
  /** Parsed input, or undefined when the model's arguments were not valid JSON. */
  input: unknown;
}

export interface ToolResult {
  id: string;
  name: string;
  text: string;
  isError?: boolean;
  image?: ImageData;
}

export interface StepOptions {
  system: string;
  tools: ToolDef[];
  signal: AbortSignal;
  onText: (delta: string) => void;
}

export interface StepResult {
  toolCalls: ToolCall[];
  /** 'end' = final answer; 'tools' = run toolCalls then step again; 'stopped' = ended early, see note. */
  stop: 'end' | 'tools' | 'stopped';
  /** Shown to the user when the turn ended early (refusal, length limit, safety block). */
  note?: string;
}

export interface SeedMessage {
  role: 'user' | 'assistant';
  text: string;
}

/**
 * One conversation with one provider. The session owns the provider-native
 * history and only ever appends to it, so reasoning state that providers
 * require to be replayed unchanged (thinking blocks, encrypted reasoning,
 * thought signatures) is preserved between steps.
 */
export interface ChatSession {
  readonly provider: ProviderId;
  model: string;
  addUser(text: string, image?: ImageData): void;
  addToolResults(results: ToolResult[]): void;
  step(opts: StepOptions): Promise<StepResult>;
}

export interface Provider {
  readonly id: ProviderId;
  listModels(): Promise<ModelInfo[]>;
  createSession(model: string, seed: SeedMessage[]): ChatSession;
}

/** An error whose message is safe and useful to show to the user as-is. */
export class UserFacingError extends Error {}
