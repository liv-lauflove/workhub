import 'server-only';
import { consumeAiQuota } from '@/lib/security-quota';
import type { createClient } from '@/lib/supabase/server';
import {
  WorkloadAuthorizationError,
  resolveAuthorizedWorkloadTeamScope,
} from '@/features/workload/lib/workload-scope';
import {
  DEFAULT_SYSTEM_PROMPT,
  PROMPT_VERSIONS,
  buildSystemPromptWithContext,
  type ChatContextParams,
} from './prompt-templates';
import {
  invokeLlm,
  resolveLlmTarget,
  type InvokeLlmResult,
  type LlmProvider,
} from './llm-client';
import {
  classifyRagIntent,
  buildRagPromptHeader,
  type RagQueryCategory,
} from '../rag/knowledge-extractor';
import {
  getSanitizedTeamWorkloadContext,
  restoreWorkloadAliasesInReply,
  type WorkloadPromptMode,
} from '../rag/workload-aggregator';
import { getPublishedKnowledge } from '../queries/team-knowledge.queries';
import {
  findKnowledgeSections,
  isKnowledgeQuestion,
  knowledgeSources,
  knowledgeSystemPrompt,
  NO_KNOWLEDGE_ANSWER,
  parseKnowledgeMarkdown,
  type KnowledgeSource,
} from '../rag/team-knowledge';
import {
  computeTextDigest,
  generateQueryHash,
  getCachedAiResponse,
  saveCachedAiResponse,
} from '../queries/ai-cache.queries';

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>;
const QUARTER_LABEL_REGEX = /^(?:Q[1-4](?:[\s-]\d{4})?|\d{4}[\s-]?Q[1-4])$/i;

export class AiServiceError extends Error {
  status: number;

  constructor(message: string, status: number = 400) {
    super(message);
    this.name = 'AiServiceError';
    this.status = status;
  }
}

export interface ServerAiIdentityContext {
  userId: string;
  userTeamId: string | null;
  effectiveTeamId: string | null;
  isManagement: boolean;
  workloadMode: WorkloadPromptMode;
  context: ChatContextParams;
}

export interface ExecuteAiChatTurnParams {
  supabase: SupabaseServerClient;
  user: { id: string; email?: string | null };
  prompt: string;
  clientContext?: ChatContextParams;
  requestedTeamId?: string;
  provider?: LlmProvider;
  model?: string;
}

export interface ExecuteAiChatTurnResult {
  reply: string;
  isCached: boolean;
  provider: string;
  model: string;
  category: RagQueryCategory;
  queryHash: string;
  cachedAt?: string;
  sources?: KnowledgeSource[];
  usage?: InvokeLlmResult['usage'];
}

function sanitizeQuarterLabel(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim().slice(0, 32);
  if (!trimmed || !QUARTER_LABEL_REGEX.test(trimmed)) {
    return undefined;
  }
  return trimmed.toUpperCase();
}

/**
 * Derives authoritative user role, workload disclosure tier, and team scope strictly from
 * database profile records on the server, ignoring spoofable client identity fields.
 * Personal names and emails are excluded from outbound LLM prompt context (Issue #157).
 */
export async function resolveServerAiIdentityContext(
  supabase: SupabaseServerClient,
  user: { id: string; email?: string | null },
  options?: {
    requestedTeamId?: string;
    clientContext?: ChatContextParams;
  }
): Promise<ServerAiIdentityContext> {
  const { data: profile } = await supabase
    .from('profiles')
    .select('role, team_id')
    .eq('id', user.id)
    .maybeSingle();

  const userTeamId = profile?.team_id || null;
  const userRole = profile?.role === 'leader' ? 'leader' : 'member';
  const requestedTeamId = options?.requestedTeamId?.trim() || undefined;

  let scope;
  try {
    scope = resolveAuthorizedWorkloadTeamScope(
      { teamId: userTeamId, role: userRole },
      requestedTeamId
    );
  } catch (err) {
    if (err instanceof WorkloadAuthorizationError) {
      throw new AiServiceError(
        err.status === 403
          ? 'Forbidden: Anda tidak memiliki akses ke cakupan tim tersebut.'
          : err.message,
        err.status
      );
    }
    throw err;
  }

  const { effectiveTeamId, isManagement } = scope;

  let teamName: string | undefined;
  if (effectiveTeamId === 'all') {
    teamName = 'Semua Tim (BSA Tech)';
  } else if (effectiveTeamId) {
    const { data: team } = await supabase
      .from('teams')
      .select('name')
      .eq('id', effectiveTeamId)
      .maybeSingle();

    if (requestedTeamId && !team) {
      throw new AiServiceError('Tim yang diminta tidak ditemukan.', 400);
    }

    teamName = team?.name || undefined;
  }

  const sanitizedQuarter = sanitizeQuarterLabel(
    options?.clientContext?.currentQuarter
  );
  const workloadMode: WorkloadPromptMode =
    userRole === 'leader' ? 'aliased' : 'aggregate';

  return {
    userId: user.id,
    userTeamId,
    effectiveTeamId,
    isManagement,
    workloadMode,
    context: {
      userRole,
      teamName,
      currentQuarter: sanitizedQuarter,
    },
  };
}

/**
 * Unified AI chat orchestration used across all chat routes and Server Actions.
 * Guarantees uniform prompt validation, server-derived identity context,
 * isolated cache lookup/persistence, and real-time workload cache bypass.
 */
export async function executeAiChatTurn(
  params: ExecuteAiChatTurnParams
): Promise<ExecuteAiChatTurnResult> {
  const trimmedPrompt = params.prompt?.trim();
  if (!trimmedPrompt) {
    throw new AiServiceError('Prompt pertanyaan tidak boleh kosong.', 400);
  }

  if (trimmedPrompt.length > 4000) {
    throw new AiServiceError(
      'Prompt melebihi batas maksimum 4000 karakter.',
      400
    );
  }

  // 1. Resolve authoritative user identity and authorized team scope on the server
  const serverIdentity = await resolveServerAiIdentityContext(
    params.supabase,
    params.user,
    {
      requestedTeamId: params.requestedTeamId,
      clientContext: params.clientContext,
    }
  );

  // 2. Classify RAG intent and build knowledge & prompt context
  const intent = classifyRagIntent(trimmedPrompt);
  const usesKnowledge = isKnowledgeQuestion(
    trimmedPrompt,
    intent.category === 'workflow'
  );
  const effectiveTeamId = serverIdentity.effectiveTeamId;
  if (usesKnowledge && serverIdentity.context.userRole !== 'leader') {
    throw new AiServiceError(
      'Akses panduan AI dalam pilot ini tersedia untuk leader.',
      403
    );
  }
  if (usesKnowledge && (!effectiveTeamId || effectiveTeamId === 'all')) {
    throw new AiServiceError(
      'Pilih satu tim untuk mencari panduan kerja.',
      400
    );
  }
  await consumeAiQuota(serverIdentity.userId);

  const category = usesKnowledge ? 'workflow' : intent.category;
  const requiresWorkload = !usesKnowledge && intent.requiresWorkload;
  const ragKnowledgeHeader =
    !usesKnowledge && category === 'schema'
      ? buildRagPromptHeader(trimmedPrompt)
      : '';
  const basePromptWithContext = buildSystemPromptWithContext(
    DEFAULT_SYSTEM_PROMPT,
    serverIdentity.context
  );

  let knowledgePrompt = '';
  let knowledgeDocumentId: string | undefined;
  let sources: KnowledgeSource[] | undefined;
  if (usesKnowledge && effectiveTeamId) {
    const document = await getPublishedKnowledge(
      params.supabase,
      effectiveTeamId
    );
    const sections = findKnowledgeSections(
      (document && parseKnowledgeMarkdown(document.markdown)?.sections) || [],
      trimmedPrompt
    );
    if (document && sections.length) {
      knowledgeDocumentId = document.id;
      knowledgePrompt = knowledgeSystemPrompt(sections);
      sources = knowledgeSources(document, sections);
    }
  }

  // 3. Resolve effective LLM target & build isolated query hash before cache lookup
  const llmTarget = resolveLlmTarget({
    provider: params.provider,
    model: params.model,
  });

  const promptVersion = PROMPT_VERSIONS.engineeringManager;
  const scopeTeamKey = serverIdentity.effectiveTeamId ?? 'no-team';
  const contextDigest = computeTextDigest(
    JSON.stringify({
      promptVersion,
      effectiveTeamId: scopeTeamKey,
      workloadMode: serverIdentity.workloadMode,
      category,
      basePromptWithContext,
      ragKnowledgeHeader,
      knowledgePrompt,
      sources,
    })
  );

  const queryHash = generateQueryHash(trimmedPrompt, {
    userId: serverIdentity.userId,
    teamId: scopeTeamKey,
    scope: 'eng-manager',
    provider: llmTarget.provider,
    model: llmTarget.model,
    promptVersion,
    contextDigest,
  });

  if (usesKnowledge && !sources) {
    return {
      reply: NO_KNOWLEDGE_ANSWER,
      isCached: false,
      provider: 'workhub',
      model: 'knowledge-base',
      category,
      queryHash,
    };
  }

  // 4. Lookup owner-isolated cache only for non-real-time queries
  if (!requiresWorkload) {
    const cached = await getCachedAiResponse({
      userId: serverIdentity.userId,
      queryHash,
    });

    if (cached) {
      return {
        reply: cached.responseText,
        isCached: true,
        provider: 'cache',
        model: 'postgres-ai-query-cache',
        category,
        queryHash: cached.queryHash,
        cachedAt: cached.createdAt,
        ...(sources && { sources }),
      };
    }
  }

  // 5. Fetch minimized live workload context when required (Issue #157)
  let workloadBlock = '';
  let localWorkloadAliasMap: Record<string, string> = {};
  if (requiresWorkload || category === 'workload') {
    if (!serverIdentity.effectiveTeamId) {
      workloadBlock =
        '\n\n[KONTEKS BEBAN KERJA]: Pengguna belum tergabung ke tim manapun sehingga tidak ada data beban kerja tim yang tersedia. Jelaskan secara sopan bahwa analisis beban kerja memerlukan keanggotaan tim.';
    } else {
      try {
        const workloadSummary = await getSanitizedTeamWorkloadContext(
          serverIdentity.effectiveTeamId,
          { mode: serverIdentity.workloadMode }
        );
        if (workloadSummary?.formattedContextString) {
          workloadBlock = `\n\n${workloadSummary.formattedContextString}`;
          if (
            serverIdentity.workloadMode === 'aliased' &&
            workloadSummary.localAliasMap
          ) {
            localWorkloadAliasMap = workloadSummary.localAliasMap;
          }
        }
      } catch (err) {
        if (err instanceof WorkloadAuthorizationError) {
          throw new AiServiceError(
            'Forbidden: Anda tidak memiliki akses ke cakupan tim tersebut.',
            err.status
          );
        }
        throw err;
      }
    }
  }

  const compositeSystemPrompt =
    knowledgePrompt ||
    `${basePromptWithContext}${ragKnowledgeHeader}${workloadBlock}`;

  // 6. Invoke LLM (outbound payload never contains real member names or emails)
  const llmResult = await invokeLlm({
    prompt: trimmedPrompt,
    systemPrompt: compositeSystemPrompt,
    provider: llmTarget.provider,
    model: llmTarget.isSimulation ? undefined : llmTarget.model,
  });

  // Locally restore pseudonymous member aliases only for authorized leader/Management replies
  const finalReply =
    serverIdentity.workloadMode === 'aliased'
      ? restoreWorkloadAliasesInReply(llmResult.text, localWorkloadAliasMap)
      : llmResult.text;

  // 7. Persist cache entry isolated by user, team, model, prompt version, and context
  if (!requiresWorkload) {
    await saveCachedAiResponse({
      userId: serverIdentity.userId,
      teamId: serverIdentity.effectiveTeamId,
      cacheScope: knowledgeDocumentId
        ? `knowledge:${knowledgeDocumentId}`
        : `eng-manager:${scopeTeamKey}`,
      provider: llmResult.provider,
      model: llmResult.model,
      promptVersion,
      queryHash,
      queryText: trimmedPrompt,
      responseText: finalReply,
    });
  }

  return {
    reply: finalReply,
    isCached: false,
    provider: llmResult.provider,
    model: llmResult.model,
    category,
    queryHash,
    usage: llmResult.usage,
    ...(sources && { sources }),
  };
}
