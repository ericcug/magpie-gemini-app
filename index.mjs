import {
  BASE_URL,
  MODEL_DEFS,
  PROVIDER_ID,
  PROVIDER_NAME,
  SUBSCRIPTION_LABELS,
  buildConfigModels,
  buildProviderModels,
} from './lib/constants.mjs';
import {
  SHEET_TRIGGER_RE,
  cloakChatBody,
  cloakResponsesBody,
  cloakSchemaDescriptions,
  cloakText,
} from './lib/cloak.mjs';
import { createGeminiFetch, createWebResponseAdapter, mapErrorToHttp } from './lib/fetch.mjs';
import { fetchGoogleIdentity, validateGoogleIdentity } from './lib/identity.mjs';
import {
  computeExpiresAtMs,
  createOAuthMethods,
  detectSubscriptionTier,
  dynamicHttp2Connect,
  refreshOAuthCredential,
  resolveOAuthConfig,
} from './lib/oauth.mjs';
import {
  createToolCodec,
  sanitizeChatRequest,
  sanitizeResponsesRequest,
} from './lib/sanitize.mjs';
import { createUsageHandler, formatMagpieUsage, inferWindowSpan } from './lib/usage.mjs';

const CLOAK_SHEET_OPTION = {
  key: 'cloak_sheet',
  label: 'Work around Gemini "sheet" stall',
  labels: {
    zh: '绕过 Gemini "sheet" 词卡死问题',
    'zh-TW': '繞過 Gemini "sheet" 詞卡死問題',
  },
  description:
    'Insert a zero-width space into standalone "sheet" words in prompts and tool descriptions to prevent Google ProcessQuery from hanging.',
  descriptions: {
    zh: '在提示词与工具描述中的独立单词 "sheet" 内插入零宽空格，避免 Google 上游卡死超时（不修改工具名或参数键）。',
    'zh-TW': '在提示詞與工具描述中的獨立單字 "sheet" 內插入零寬空格，避免 Google 上游卡死逾時（不修改工具名或參數鍵）。',
  },
  default: true,
};

const NATIVE_YOUTUBE_OPTION = {
  key: 'native_youtube',
  label: 'Allow native YouTube analysis',
  labels: {
    zh: '允许原生 YouTube 视频分析',
    'zh-TW': '允許原生 YouTube 影片分析',
  },
  description:
    'Allow requests with native_youtube=true to ask Gemini to inspect a public YouTube video. Off rejects those requests before they reach Google.',
  descriptions: {
    zh: '允许带 native_youtube=true 的请求让 Gemini 分析公开 YouTube 视频；关闭时会在发往 Google 前拒绝这类请求。',
    'zh-TW': '允許帶 native_youtube=true 的請求讓 Gemini 分析公開 YouTube 影片；關閉時會在送往 Google 前拒絕這類請求。',
  },
  default: true,
  placement: 'top',
};

const ALLOW_REMOTE_IMAGES_OPTION = {
  key: 'allow_remote_images',
  label: 'Allow remote image URLs',
  labels: {
    zh: '允许远程图片 URL',
    'zh-TW': '允許遠端圖片 URL',
  },
  description:
    'Download http(s) image URLs from public addresses. Off accepts only data: image URLs and inline image data.',
  descriptions: {
    zh: '从公网地址下载 http(s) 图片 URL；关闭时只接受 data: 图片 URL 和内联图片数据。',
    'zh-TW': '從公網位址下載 http(s) 圖片 URL；關閉時只接受 data: 圖片 URL 和內嵌圖片資料。',
  },
  default: true,
  placement: 'top',
};

const PREFIX_CACHE_OPTION = {
  key: 'prefix_cache',
  label: 'Reuse Gemini conversation prefix (experimental)',
  labels: {
    zh: '复用 Gemini 会话前缀（实验性）',
    'zh-TW': '重複使用 Gemini 會話前綴（實驗性）',
  },
  description:
    'Send only the new messages when a stateless client repeats the same conversation prefix, using a Gemini continuation handle. Off sends the full history every turn.',
  descriptions: {
    zh: '无状态客户端重复同一会话前缀时，只发送新增消息并复用 Gemini continuation handle；关闭时每轮发送完整历史。',
    'zh-TW': '無狀態用戶端重複同一會話前綴時，只傳送新增訊息並重複使用 Gemini continuation handle；關閉時每輪傳送完整歷史。',
  },
  default: false,
  placement: 'top',
};

const DEFAULT_MAX_CONCURRENCY = 4;

function normalizePluginOptions(options) {
  const raw = options && typeof options === 'object' ? options : {};
  const maxConcurrency =
    Number.isInteger(raw.maxConcurrency) &&
    raw.maxConcurrency >= 1 &&
    raw.maxConcurrency <= 64
      ? raw.maxConcurrency
      : DEFAULT_MAX_CONCURRENCY;
  const timeoutMs =
    Number.isInteger(raw.timeoutMs) &&
    raw.timeoutMs >= 5000 &&
    raw.timeoutMs <= 600_000
      ? raw.timeoutMs
      : undefined;
  const maxImages =
    Number.isInteger(raw.maxImages) &&
    raw.maxImages >= 1 &&
    raw.maxImages <= 256
      ? raw.maxImages
      : 24;
  const maxPromptBytes =
    Number.isInteger(raw.maxPromptBytes) &&
    raw.maxPromptBytes >= 0 &&
    raw.maxPromptBytes <= 16 * 1024 * 1024
      ? raw.maxPromptBytes
      : 0;
  return { maxConcurrency, timeoutMs, maxImages, maxPromptBytes };
}

const GeminiAppPlugin = async (input = {}, options = {}) => {
  const pluginOptions = normalizePluginOptions(options);
  const client = input?.client;
  const getOption = (key) => input?.magpie?.option?.(PROVIDER_ID, key);

  return {
    config: async (cfg) => {
      cfg.provider ??= {};
      cfg.provider[PROVIDER_ID] ??= {
        name: PROVIDER_NAME,
        npm: '@ai-sdk/openai-compatible',
        api: BASE_URL,
        models: buildConfigModels(),
      };
    },

    auth: {
      provider: PROVIDER_ID,
      maxConcurrency: pluginOptions.maxConcurrency,
      refreshLead: 5 * 60 * 1000,
      options: [
        CLOAK_SHEET_OPTION,
        NATIVE_YOUTUBE_OPTION,
        ALLOW_REMOTE_IMAGES_OPTION,
        PREFIX_CACHE_OPTION,
      ],
      methods: createOAuthMethods(),
      refresh: async (auth) => refreshOAuthCredential(auth),
      usage: createUsageHandler({ client }),
      async loader(getAuth) {
        return {
          baseURL: BASE_URL,
          fetch: createGeminiFetch(getAuth, {
            getOption,
            timeoutMs: pluginOptions.timeoutMs,
            maxImages: pluginOptions.maxImages,
            maxPromptBytes: pluginOptions.maxPromptBytes,
          }),
        };
      },
    },

    provider: {
      id: PROVIDER_ID,
      async models(_given, { auth, signal } = {}) {
        let tier =
          auth?.type === 'oauth' && typeof auth.subscriptionTier === 'string'
            ? auth.subscriptionTier
            : 'unknown';
        if (
          tier === 'unknown' &&
          auth?.type === 'oauth' &&
          typeof auth.access === 'string' &&
          auth.access
        ) {
          tier = await detectSubscriptionTier(auth.access, {
            signal,
            connect: dynamicHttp2Connect,
          });
          if (tier !== 'unknown') {
            await client?.auth?.set?.({
              path: { id: PROVIDER_ID },
              body: { ...auth, subscriptionTier: tier },
            });
          }
        }
        return buildProviderModels(tier);
      },
    },
  };
};

export default {
  id: 'opencode-gemini-app-auth',
  server: GeminiAppPlugin,
};

export const _internal = {
  BASE_URL,
  MODEL_DEFS,
  PROVIDER_ID,
  PROVIDER_NAME,
  SHEET_TRIGGER_RE,
  SUBSCRIPTION_LABELS,
  buildConfigModels,
  buildProviderModels,
  cloakChatBody,
  cloakResponsesBody,
  cloakSchemaDescriptions,
  cloakText,
  computeExpiresAtMs,
  createGeminiFetch,
  createOAuthMethods,
  createToolCodec,
  createUsageHandler,
  createWebResponseAdapter,
  detectSubscriptionTier,
  dynamicHttp2Connect,
  fetchGoogleIdentity,
  formatMagpieUsage,
  inferWindowSpan,
  mapErrorToHttp,
  refreshOAuthCredential,
  resolveOAuthConfig,
  sanitizeChatRequest,
  sanitizeResponsesRequest,
  validateGoogleIdentity,
};
