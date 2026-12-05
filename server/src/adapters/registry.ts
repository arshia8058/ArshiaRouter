import type { ProviderAdapter, ProviderPreset } from './types.js';
import { openaiCompatibleAdapter } from './openai.js';
import { anthropicAdapter } from './anthropic.js';

/**
 * Adapter registry. To add a provider with a non OpenAI-compatible API, implement
 * ProviderAdapter in a new file and register it here.
 */
const adapters = new Map<string, ProviderAdapter>();

export function registerAdapter(adapter: ProviderAdapter): void {
  adapters.set(adapter.id, adapter);
}

export function getAdapter(id: string): ProviderAdapter | undefined {
  return adapters.get(id);
}

export function listAdapters(): ProviderAdapter[] {
  return [...adapters.values()];
}

registerAdapter(openaiCompatibleAdapter);
registerAdapter(anthropicAdapter);

/** Presets only pre-fill the form; they all use a registered adapter. */
export const PRESETS: ProviderPreset[] = [
  { id: 'openai', label: 'OpenAI', adapter: 'openai-compatible', baseUrl: 'https://api.openai.com/v1' },
  { id: 'anthropic', label: 'Anthropic', adapter: 'anthropic', baseUrl: 'https://api.anthropic.com/v1' },
  { id: 'openrouter', label: 'OpenRouter', adapter: 'openai-compatible', baseUrl: 'https://openrouter.ai/api/v1' },
  { id: 'groq', label: 'Groq', adapter: 'openai-compatible', baseUrl: 'https://api.groq.com/openai/v1' },
  { id: 'deepseek', label: 'DeepSeek', adapter: 'openai-compatible', baseUrl: 'https://api.deepseek.com/v1' },
  { id: 'together', label: 'Together AI', adapter: 'openai-compatible', baseUrl: 'https://api.together.xyz/v1' },
  { id: 'mistral', label: 'Mistral', adapter: 'openai-compatible', baseUrl: 'https://api.mistral.ai/v1' },
  { id: 'gemini', label: 'Google Gemini (OpenAI-compatible)', adapter: 'openai-compatible', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  { id: 'xai', label: 'xAI', adapter: 'openai-compatible', baseUrl: 'https://api.x.ai/v1' },
  { id: 'ollama', label: 'Ollama (محلی)', adapter: 'openai-compatible', baseUrl: 'http://127.0.0.1:11434/v1', local: true },
  { id: 'lmstudio', label: 'LM Studio (محلی)', adapter: 'openai-compatible', baseUrl: 'http://127.0.0.1:1234/v1', local: true },
  { id: 'custom', label: 'سفارشی (OpenAI Compatible)', adapter: 'openai-compatible', baseUrl: '' }
];
