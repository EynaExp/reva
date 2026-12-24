export const apiTypes = {
  chat: {
    label: 'OpenAI-compatible Chat Completions',
    baseUrl: 'https://api.openai.com/v1',
  },
  responses: {
    label: 'OpenAI Responses',
    baseUrl: 'https://api.openai.com/v1',
  },
  anthropic: {
    label: 'Anthropic Messages',
    baseUrl: 'https://api.anthropic.com/v1',
  },
  gemini: {
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  },
  ollama: {
    label: 'Ollama (native)',
    baseUrl: 'http://localhost:11434',
  },
  'azure-chat': {
    label: 'Azure OpenAI v1 Chat Completions',
    example: 'https://resource.openai.azure.com/openai/v1',
  },
  'azure-responses': {
    label: 'Azure OpenAI v1 Responses',
    example: 'https://resource.openai.azure.com/openai/v1',
  },
};

export function apiTypeOption(mode) {
  const value = String(mode || '').trim().toLowerCase();
  if (Object.hasOwn(apiTypes, value)) return value;
  if (value.includes('responses')) return 'responses';
  return '';
}
