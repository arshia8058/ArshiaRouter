import type { ProviderAdapter, ProviderPreset } from './types.js';
import { openaiCompatibleAdapter } from './openai.js';
import { anthropicAdapter } from './anthropic.js';
import { customHttpAdapter } from './customHttp.js';
import { geminiAdapter } from './gemini.js';

/**
 * Adapter (protocol plugin) registry. A new protocol is ONE module that implements
 * ProviderAdapter (see types.ts) plus ONE line in BUILTIN_ADAPTERS below. Nothing else in the
 * core needs to change: the admin API, panel protocol list, gateway, router engine, health
 * checks, model testing, analytics and backup all go through this registry.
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

export const BUILTIN_ADAPTERS: ProviderAdapter[] = [openaiCompatibleAdapter, anthropicAdapter, geminiAdapter, customHttpAdapter];
for (const a of BUILTIN_ADAPTERS) registerAdapter(a);

/** Presets only pre-fill the form; they all use a registered adapter. */
export const PRESETS: ProviderPreset[] = [
  { id: 'openai', label: 'OpenAI', adapter: 'openai-compatible', baseUrl: 'https://api.openai.com/v1' },
  { id: 'anthropic', label: 'Anthropic', adapter: 'anthropic', baseUrl: 'https://api.anthropic.com/v1' },
  { id: 'openrouter', label: 'OpenRouter', adapter: 'openai-compatible', baseUrl: 'https://openrouter.ai/api/v1' },
  { id: 'groq', label: 'Groq', adapter: 'openai-compatible', baseUrl: 'https://api.groq.com/openai/v1' },
  { id: 'deepseek', label: 'DeepSeek', adapter: 'openai-compatible', baseUrl: 'https://api.deepseek.com/v1' },
  { id: 'together', label: 'Together AI', adapter: 'openai-compatible', baseUrl: 'https://api.together.xyz/v1' },
  { id: 'mistral', label: 'Mistral', adapter: 'openai-compatible', baseUrl: 'https://api.mistral.ai/v1' },
  { id: 'gemini-native', label: 'Google Gemini (Native API)', adapter: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' },
  { id: 'gemini', label: 'Google Gemini (OpenAI-compatible)', adapter: 'openai-compatible', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  { id: 'xai', label: 'xAI', adapter: 'openai-compatible', baseUrl: 'https://api.x.ai/v1' },
  { id: 'ollama', label: 'Ollama (محلی)', adapter: 'openai-compatible', baseUrl: 'http://127.0.0.1:11434/v1', local: true },
  { id: 'lmstudio', label: 'LM Studio (محلی)', adapter: 'openai-compatible', baseUrl: 'http://127.0.0.1:1234/v1', local: true },
  { id: 'pollinations', label: 'Pollinations (رایگان، بدون کلید)', adapter: 'openai-compatible', baseUrl: 'https://text.pollinations.ai/openai' },
  { id: 'custom', label: 'سفارشی (OpenAI Compatible)', adapter: 'openai-compatible', baseUrl: '' },
  { id: 'custom-anthropic', label: 'سفارشی (Anthropic Compatible)', adapter: 'anthropic', baseUrl: '' },
  { id: 'custom-gemini', label: 'سفارشی (Gemini Native)', adapter: 'gemini', baseUrl: '' },
  { id: 'custom-http', label: 'سفارشی (Custom HTTP)', adapter: 'custom-http', baseUrl: '' }
];
