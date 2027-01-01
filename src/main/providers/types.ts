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
  /**
   * Called with each tool call as soon as the model has finished writing it, in order, while the
   * reply is still coming. Optional to call; every call must also be in the step's result, with the same id.
   * Once one has been reported the step must not start the reply again.
   */
  onToolCall?: (call: ToolCall) => void;
  /** Ask the model to spend as little time reasoning as it allows. */
  fast?: boolean;
}

export interface StepResult {
  toolCalls: ToolCall[];
  /** 'end' = final answer; 'tools' = run toolCalls then step again; 'stopped' = ended early, see note. */
  stop: 'end' | 'tools' | 'stopped';
  /** Shown to the user: why the turn ended early (refusal, length limit, safety block), or a limit of the model it met. */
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
  /**
   * Remembers the conversation as it is now and returns a function that puts it
   * back, dropping whatever was added since. Used for work started on a guess.
   */
  checkpoint(): () => void;
}

export interface Provider {
  readonly id: ProviderId;
  listModels(): Promise<ModelInfo[]>;
  createSession(model: string, seed: SeedMessage[]): ChatSession;
}

/** An error whose message is safe and useful to show to the user as-is. */
export class UserFacingError extends Error {}

/** Shown to the model in place of a screenshot that has been dropped from the history. */
export const OLD_SCREENSHOT = '[An earlier screenshot was here. It has been removed; use the most recent one.]';

/**
 * Old screenshots are the bulk of every request and the model only needs the
 * latest view, so history keeps few of them. Trimming happens in steps rather
 * than every turn, so providers can still reuse their cache of the earlier turns.
 * Returns how many of the oldest images to drop.
 */
export function imagesToDrop(count: number, keep = 2, slack = 2): number {
  return count > keep + slack ? count - keep : 0;
}
