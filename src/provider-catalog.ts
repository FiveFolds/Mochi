export type ProviderCategory =
  | 'popular'
  | 'direct'
  | 'routers'
  | 'cloud'
  | 'local'
  | 'custom';

export type ProviderApiStyle = '' | 'chat' | 'anthropic';

export interface ProviderEndpoint {
  id: string;
  label: string;
  baseUrl: string;
  apiStyle?: ProviderApiStyle;
  note?: string;
}

export interface ProviderCatalogEntry {
  id: string;
  name: string;
  category: ProviderCategory;
  description: string;
  apiStyle: ProviderApiStyle;
  baseUrl: string;
  endpoints?: ProviderEndpoint[];
  defaultModel: string;
  suggestedModels: string[];
  requiresKey: boolean;
  isLocal?: boolean;
  docsUrl?: string;
  badge?: string;
}

export const PROVIDER_CATALOG: readonly ProviderCatalogEntry[] = [
  // ---- Popular / Frontier Direct APIs ----
  {
    id: 'openai',
    name: 'OpenAI',
    category: 'popular',
    description: 'GPT-5, GPT-4.1, o3/o4-mini via native Responses API',
    apiStyle: '',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-5',
    suggestedModels: ['gpt-5', 'gpt-5-mini', 'gpt-4.1', 'o4-mini'],
    requiresKey: true,
    docsUrl: 'https://platform.openai.com/api-keys',
    badge: 'Popular',
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    category: 'popular',
    description: 'Claude models via native Anthropic Messages API',
    apiStyle: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-6',
    suggestedModels: ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5'],
    requiresKey: true,
    docsUrl: 'https://console.anthropic.com/',
    badge: 'Popular',
  },
  {
    id: 'google-ai-studio',
    name: 'Google AI Studio (Gemini)',
    category: 'popular',
    description: 'Gemini 2.5 / 3 models via Google AI Studio OpenAI-compatible API',
    apiStyle: 'chat',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-pro',
    suggestedModels: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash'],
    requiresKey: true,
    docsUrl: 'https://aistudio.google.com/apikey',
    badge: 'Popular',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    category: 'popular',
    description: 'DeepSeek V3 / V4 / R1 / Coder direct API',
    apiStyle: 'chat',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    suggestedModels: ['deepseek-chat', 'deepseek-reasoner'],
    requiresKey: true,
    docsUrl: 'https://platform.deepseek.com/api_keys',
    badge: 'Popular',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    category: 'popular',
    description: '200+ frontier & open models behind one API key',
    apiStyle: 'chat',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-sonnet-4.6',
    suggestedModels: ['anthropic/claude-sonnet-4.6', 'openai/gpt-5', 'google/gemini-2.5-pro', 'deepseek/deepseek-chat'],
    requiresKey: true,
    docsUrl: 'https://openrouter.ai/keys',
    badge: 'Popular',
  },
  {
    id: 'xai',
    name: 'xAI (Grok)',
    category: 'popular',
    description: 'Grok models via xAI direct API',
    apiStyle: 'chat',
    baseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-4',
    suggestedModels: ['grok-4', 'grok-3', 'grok-3-mini'],
    requiresKey: true,
    docsUrl: 'https://console.x.ai/',
  },

  // ---- Direct & Regional Model Providers ----
  {
    id: 'zai-glm',
    name: 'Z.AI / GLM (Zhipu)',
    category: 'direct',
    description: 'GLM-4 / GLM-5 models via Zhipu / Z.AI direct API',
    apiStyle: 'chat',
    baseUrl: 'https://api.z.ai/api/paas/v4',
    endpoints: [
      { id: 'global', label: 'Z.AI Global', baseUrl: 'https://api.z.ai/api/paas/v4' },
      { id: 'coding', label: 'Z.AI Coding Plan', baseUrl: 'https://api.z.ai/api/coding/paas/v4' },
      { id: 'china', label: 'Zhipu China (bigmodel.cn)', baseUrl: 'https://open.bigmodel.cn/api/paas/v4' },
    ],
    defaultModel: 'glm-5',
    suggestedModels: ['glm-5', 'glm-4.5', 'glm-4.5-air'],
    requiresKey: true,
  },
  {
    id: 'kimi-moonshot',
    name: 'Kimi / Moonshot',
    category: 'direct',
    description: 'Kimi K2 / K2.5 / Moonshot global, coding plan & China endpoints',
    apiStyle: 'chat',
    baseUrl: 'https://api.moonshot.ai/v1',
    endpoints: [
      { id: 'global', label: 'Moonshot Global', baseUrl: 'https://api.moonshot.ai/v1' },
      { id: 'coding', label: 'Kimi Coding Plan', baseUrl: 'https://api.kimi.com/coding/v1' },
      { id: 'china', label: 'Moonshot China (.cn)', baseUrl: 'https://api.moonshot.cn/v1' },
    ],
    defaultModel: 'kimi-k2-0905-preview',
    suggestedModels: ['kimi-k2-0905-preview', 'kimi-k2-thinking', 'moonshot-v1-128k'],
    requiresKey: true,
  },
  {
    id: 'stepfun',
    name: 'StepFun Step Plan',
    category: 'direct',
    description: 'Agent & coding models via StepFun Step Plan API',
    apiStyle: 'chat',
    baseUrl: 'https://api.stepfun.ai/v1',
    endpoints: [
      { id: 'global', label: 'StepFun Global', baseUrl: 'https://api.stepfun.ai/v1' },
      { id: 'china', label: 'StepFun China (.com)', baseUrl: 'https://api.stepfun.com/v1' },
    ],
    defaultModel: 'step-3',
    suggestedModels: ['step-3', 'step-2-16k'],
    requiresKey: true,
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    category: 'direct',
    description: 'MiniMax M1 / M2 models (Global, Coding Plan & China endpoints)',
    apiStyle: 'chat',
    baseUrl: 'https://api.minimax.io/v1',
    endpoints: [
      { id: 'global', label: 'MiniMax Global', baseUrl: 'https://api.minimax.io/v1' },
      { id: 'anthropic', label: 'MiniMax Anthropic-Compat', baseUrl: 'https://api.minimax.io/anthropic/v1', apiStyle: 'anthropic' },
      { id: 'china', label: 'MiniMax China (.chat)', baseUrl: 'https://api.minimaxi.com/v1' },
    ],
    defaultModel: 'MiniMax-M2.5',
    suggestedModels: ['MiniMax-M2.5', 'MiniMax-M1'],
    requiresKey: true,
  },
  {
    id: 'mistral',
    name: 'Mistral AI',
    category: 'direct',
    description: 'Mistral Large, Codestral & Devstral direct API',
    apiStyle: 'chat',
    baseUrl: 'https://api.mistral.ai/v1',
    defaultModel: 'mistral-large-latest',
    suggestedModels: ['mistral-large-latest', 'codestral-latest', 'mistral-small-latest'],
    requiresKey: true,
  },
  {
    id: 'arcee',
    name: 'Arcee AI',
    category: 'direct',
    description: 'Trinity models via Arcee direct API',
    apiStyle: 'chat',
    baseUrl: 'https://conductor.arcee.ai/v1',
    defaultModel: 'trinity-large',
    suggestedModels: ['trinity-large', 'virtuoso-large'],
    requiresKey: true,
  },
  {
    id: 'meta-muse',
    name: 'Meta Muse Spark',
    category: 'direct',
    description: 'Meta Superintelligence Labs Muse Spark model family',
    apiStyle: 'chat',
    baseUrl: 'https://api.llama.com/compat/v1',
    defaultModel: 'muse-spark',
    suggestedModels: ['muse-spark', 'Llama-4-Maverick-17B-128E-Instruct-FP8'],
    requiresKey: true,
  },
  {
    id: 'upstage',
    name: 'Upstage (Solar API)',
    category: 'direct',
    description: 'Solar Pro & Mini models via Upstage API',
    apiStyle: 'chat',
    baseUrl: 'https://api.upstage.ai/v1',
    defaultModel: 'solar-pro2',
    suggestedModels: ['solar-pro2', 'solar-mini'],
    requiresKey: true,
  },

  // ---- Aggregators, Routers & Inference Clouds ----
  {
    id: 'commandcode-openai',
    name: 'CommandCode (OpenAI-Compatible)',
    category: 'routers',
    description: '20+ frontier & open models via CommandCode OpenAI-compatible API',
    apiStyle: 'chat',
    baseUrl: 'https://api.commandcode.ai/v1',
    defaultModel: 'deepseek/deepseek-v4.1-flash',
    suggestedModels: ['deepseek/deepseek-v4.1-flash', 'deepseek/deepseek-v4-pro', 'glm-5.2'],
    requiresKey: true,
  },
  {
    id: 'commandcode-anthropic',
    name: 'CommandCode (Anthropic Messages)',
    category: 'routers',
    description: 'Claude & compatible models via CommandCode Anthropic Messages API',
    apiStyle: 'anthropic',
    baseUrl: 'https://api.commandcode.ai/v1',
    defaultModel: 'claude-sonnet-4-6',
    suggestedModels: ['claude-sonnet-4-6', 'claude-opus-4-6'],
    requiresKey: true,
  },
  {
    id: 'huggingface',
    name: 'Hugging Face Inference Providers',
    category: 'routers',
    description: 'Open models routed across HF Inference Providers',
    apiStyle: 'chat',
    baseUrl: 'https://router.huggingface.co/v1',
    defaultModel: 'Qwen/Qwen3-235B-A22B',
    suggestedModels: ['Qwen/Qwen3-235B-A22B', 'deepseek-ai/DeepSeek-R1', 'meta-llama/Llama-4-Maverick-17B-128E-Instruct'],
    requiresKey: true,
  },
  {
    id: 'vercel-ai-gateway',
    name: 'Vercel AI Gateway',
    category: 'routers',
    description: 'Multi-model aggregator with unified billing & fallbacks',
    apiStyle: 'chat',
    baseUrl: 'https://ai-gateway.vercel.sh/v1',
    defaultModel: 'anthropic/claude-sonnet-4.6',
    suggestedModels: ['anthropic/claude-sonnet-4.6', 'openai/gpt-5', 'google/gemini-2.5-pro'],
    requiresKey: true,
  },
  {
    id: 'kilo-code',
    name: 'Kilo Code',
    category: 'routers',
    description: 'Kilo Gateway API for coding & agentic models',
    apiStyle: 'chat',
    baseUrl: 'https://api.kilo.ai/api/gateway',
    defaultModel: 'anthropic/claude-sonnet-4.6',
    suggestedModels: ['anthropic/claude-sonnet-4.6', 'deepseek/deepseek-chat'],
    requiresKey: true,
  },
  {
    id: 'opencode',
    name: 'OpenCode (Zen / Go)',
    category: 'routers',
    description: 'OpenCode Zen pay-as-you-go or Go subscription endpoints',
    apiStyle: 'chat',
    baseUrl: 'https://opencode.ai/zen/v1',
    endpoints: [
      { id: 'zen', label: 'OpenCode Zen (Pay-as-you-go)', baseUrl: 'https://opencode.ai/zen/v1' },
      { id: 'go', label: 'OpenCode Go Subscription', baseUrl: 'https://opencode.ai/zen/go/v1' },
    ],
    defaultModel: 'deepseek-v4.1-flash-free',
    suggestedModels: ['deepseek-v4.1-flash-free', 'big-pickle', 'muse-ember-1.1-free'],
    requiresKey: true,
  },
  {
    id: 'ramp-router',
    name: 'Ramp Router',
    category: 'routers',
    description: 'Routes each request to the cheapest model clearing your quality bar',
    apiStyle: 'chat',
    baseUrl: 'https://api.router.com/v1',
    defaultModel: 'auto',
    suggestedModels: ['auto', 'quality', 'fast'],
    requiresKey: true,
  },
  {
    id: 'gmi-cloud',
    name: 'GMI Cloud',
    category: 'routers',
    description: 'Multi-model direct GPU inference API',
    apiStyle: 'chat',
    baseUrl: 'https://api.gmi-serving.com/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V3-0324',
    suggestedModels: ['deepseek-ai/DeepSeek-V3-0324', 'deepseek-ai/DeepSeek-R1'],
    requiresKey: true,
  },
  {
    id: 'actual-computer',
    name: 'Actual Computer',
    category: 'routers',
    description: 'Hosted inference via api.actual.inc or local offline endpoint',
    apiStyle: 'chat',
    baseUrl: 'https://api.actual.inc/v1',
    defaultModel: 'actual-default',
    suggestedModels: ['actual-default'],
    requiresKey: true,
  },
  {
    id: 'deepinfra',
    name: 'DeepInfra',
    category: 'routers',
    description: '100+ fast open-weights models via OpenAI-compatible API',
    apiStyle: 'chat',
    baseUrl: 'https://api.deepinfra.com/v1/openai',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    suggestedModels: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen3-235B-A22B', 'meta-llama/Llama-4-Maverick-17B-128E-Instruct-FP8'],
    requiresKey: true,
  },
  {
    id: 'nebius',
    name: 'Nebius Token Factory',
    category: 'routers',
    description: 'OpenAI-compatible GPU inference on Nebius AI Studio',
    apiStyle: 'chat',
    baseUrl: 'https://api.studio.nebius.com/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    suggestedModels: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen3-235B-A22B'],
    requiresKey: true,
  },
  {
    id: 'ollama-cloud',
    name: 'Ollama Cloud',
    category: 'routers',
    description: 'Cloud-hosted open models on ollama.com',
    apiStyle: 'chat',
    baseUrl: 'https://ollama.com/v1',
    defaultModel: 'qwen3:32b',
    suggestedModels: ['qwen3:32b', 'deepseek-v3.1:671b-cloud', 'gpt-oss:120b-cloud'],
    requiresKey: true,
  },
  {
    id: 'groq',
    name: 'Groq',
    category: 'routers',
    description: 'Ultra-low-latency LPU inference',
    apiStyle: 'chat',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    suggestedModels: ['llama-3.3-70b-versatile', 'qwen-qwq-32b'],
    requiresKey: true,
  },
  {
    id: 'together',
    name: 'Together AI',
    category: 'routers',
    description: 'Serverless & dedicated open-source inference',
    apiStyle: 'chat',
    baseUrl: 'https://api.together.xyz/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    suggestedModels: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen3-235B-A22B-fp8-tput'],
    requiresKey: true,
  },
  {
    id: 'fireworks',
    name: 'Fireworks AI',
    category: 'routers',
    description: 'Fast compound & open-weights inference',
    apiStyle: 'chat',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    defaultModel: 'accounts/fireworks/models/deepseek-v3',
    suggestedModels: ['accounts/fireworks/models/deepseek-v3', 'accounts/fireworks/models/qwen3-235b-a22b'],
    requiresKey: true,
  },
  {
    id: 'cerebras',
    name: 'Cerebras',
    category: 'routers',
    description: 'Wafer-scale high-speed inference',
    apiStyle: 'chat',
    baseUrl: 'https://api.cerebras.ai/v1',
    defaultModel: 'qwen-3-32b',
    suggestedModels: ['qwen-3-32b', 'llama-3.3-70b'],
    requiresKey: true,
  },

  // ---- Enterprise Cloud (Gateway / API Key) ----
  {
    id: 'azure-foundry',
    name: 'Azure Foundry',
    category: 'cloud',
    description: 'OpenAI-style or Anthropic-style endpoint on your Azure AI deployment',
    apiStyle: 'chat',
    baseUrl: 'https://YOUR-RESOURCE.services.ai.azure.com/openai/v1',
    endpoints: [
      { id: 'openai', label: 'Azure OpenAI-Compatible', baseUrl: 'https://YOUR-RESOURCE.services.ai.azure.com/openai/v1', apiStyle: 'chat' },
      { id: 'anthropic', label: 'Azure Anthropic Messages', baseUrl: 'https://YOUR-RESOURCE.services.ai.azure.com/anthropic/v1', apiStyle: 'anthropic' },
    ],
    defaultModel: 'gpt-5',
    suggestedModels: ['gpt-5', 'gpt-4.1', 'claude-sonnet-4-6'],
    requiresKey: true,
  },
  {
    id: 'aws-bedrock',
    name: 'AWS Bedrock (Gateway / API Key)',
    category: 'cloud',
    description: 'Claude, Nova, Llama & DeepSeek via Bedrock OpenAI-compatible gateway or API key',
    apiStyle: 'chat',
    baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1',
    defaultModel: 'anthropic.claude-sonnet-4-6-v1:0',
    suggestedModels: ['anthropic.claude-sonnet-4-6-v1:0', 'amazon.nova-pro-v1:0', 'deepseek.r1-v1:0'],
    requiresKey: true,
  },
  {
    id: 'google-vertex',
    name: 'Google Vertex AI (Gateway / API Key)',
    category: 'cloud',
    description: 'Gemini via Vertex AI OpenAI-compatible endpoint or gateway',
    apiStyle: 'chat',
    baseUrl: 'https://us-central1-aiplatform.googleapis.com/v1beta1/projects/YOUR-PROJECT/locations/us-central1/endpoints/openapi',
    defaultModel: 'google/gemini-2.5-pro',
    suggestedModels: ['google/gemini-2.5-pro', 'google/gemini-2.5-flash'],
    requiresKey: true,
  },

  // ---- Local & Self-Hosted ----
  {
    id: 'ollama-local',
    name: 'Ollama (Local)',
    category: 'local',
    description: 'Local Ollama server (127.0.0.1:11434)',
    apiStyle: 'chat',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen3:32b',
    suggestedModels: ['qwen3:32b', 'qwen3:14b', 'llama3.3:70b', 'gemma3:27b'],
    requiresKey: false,
    isLocal: true,
    badge: 'Local',
  },
  {
    id: 'lmstudio',
    name: 'LM Studio (Local)',
    category: 'local',
    description: 'Local LM Studio server (127.0.0.1:1234)',
    apiStyle: 'chat',
    baseUrl: 'http://127.0.0.1:1234/v1',
    defaultModel: 'local-model',
    suggestedModels: ['local-model'],
    requiresKey: false,
    isLocal: true,
    badge: 'Local',
  },
  {
    id: 'vllm-local',
    name: 'vLLM / llama.cpp (Local)',
    category: 'local',
    description: 'Self-hosted vLLM or llama.cpp OpenAI-compatible server',
    apiStyle: 'chat',
    baseUrl: 'http://127.0.0.1:8000/v1',
    defaultModel: 'default',
    suggestedModels: ['default'],
    requiresKey: false,
    isLocal: true,
    badge: 'Local',
  },

  // ---- Custom ----
  {
    id: 'custom-openai',
    name: 'Custom (OpenAI-Compatible API)',
    category: 'custom',
    description: 'Any OpenAI Responses or Chat Completions compatible endpoint',
    apiStyle: 'chat',
    baseUrl: '',
    defaultModel: '',
    suggestedModels: [],
    requiresKey: true,
  },
  {
    id: 'custom-anthropic',
    name: 'Custom (Anthropic Messages API)',
    category: 'custom',
    description: 'Any Anthropic /v1/messages compatible proxy or gateway',
    apiStyle: 'anthropic',
    baseUrl: '',
    defaultModel: '',
    suggestedModels: [],
    requiresKey: true,
  },
];

/** Match an existing baseUrl + apiStyle to the best provider catalog entry. */
export function detectCatalogProvider(baseUrl: string, apiStyle = ''): ProviderCatalogEntry | undefined {
  const normalized = baseUrl.trim().replace(/\/+$/, '').toLowerCase();
  if (!normalized) return undefined;
  const style = apiStyle.trim().toLowerCase();
  // Exact or prefix match on primary baseUrl or any regional endpoint
  for (const entry of PROVIDER_CATALOG) {
    if (entry.category === 'custom') continue;
    const urls = [entry.baseUrl, ...(entry.endpoints?.map((e) => e.baseUrl) ?? [])]
      .filter(Boolean)
      .map((u) => u.replace(/\/+$/, '').toLowerCase());
    for (const u of urls) {
      if (normalized === u || normalized.startsWith(u + '/')) {
        if (entry.id.startsWith('commandcode-')) {
          if ((style === 'anthropic') === (entry.apiStyle === 'anthropic')) return entry;
          continue;
        }
        return entry;
      }
    }
  }
  // Hostname fallback
  try {
    const host = new URL(normalized).hostname;
    for (const entry of PROVIDER_CATALOG) {
      if (entry.category === 'custom' || !entry.baseUrl) continue;
      const urls = [entry.baseUrl, ...(entry.endpoints?.map((e) => e.baseUrl) ?? [])].filter(Boolean);
      for (const u of urls) {
        try {
          if (new URL(u).hostname.toLowerCase() === host) {
            if (entry.id.startsWith('commandcode-')) {
              if ((style === 'anthropic') === (entry.apiStyle === 'anthropic')) return entry;
              continue;
            }
            return entry;
          }
        } catch { /* ignore */ }
      }
    }
  } catch { /* ignore */ }
  return style === 'anthropic'
    ? PROVIDER_CATALOG.find((p) => p.id === 'custom-anthropic')
    : PROVIDER_CATALOG.find((p) => p.id === 'custom-openai');
}
