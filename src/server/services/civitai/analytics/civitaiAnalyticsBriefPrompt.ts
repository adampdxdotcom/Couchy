import type {
  CivitaiAnalyticsBriefAction,
  CivitaiAnalyticsBriefContent,
  CivitaiAnalyticsBriefFinding,
  CivitaiAnalyticsBriefFocus,
  CivitaiAnalyticsBriefFollowup,
} from '../../../../shared/civitaiAnalyticsBriefTypes.ts';
import type { CivitaiAnalyticsDigestResponse } from '../../../../shared/civitaiAnalyticsDigestTypes.ts';
import { selectStrategySignalsForFocus } from './civitaiAnalyticsStrategySignals.ts';
import { buildTimeContextAnchor } from './civitaiAnalyticsTimeContext.ts';

const FOCUS_INSTRUCTIONS: Record<CivitaiAnalyticsBriefFocus, string> = {
  overall:
    'Provide a balanced creator performance brief covering model stickiness, post resonance, visual tag lift, and Buzz/reach momentum.',
  models:
    'Focus deeply on LoRA/model downloads, thumbs-up/collect stickiness ratios, on-site generation multiples, and per-version splits.',
  posts:
    'Stay strictly focused on photo posts & visual content (skip general model download velocity or launch-rate summaries unless directly tied to 48h post-to-download lift). Explicitly contrast top vs bottom posts by reactions per image, compare civitai.com vs civitai.red, analyze visual image themes (citing post count), and compare Model Showcase vs Standalone gallery posts.',
  monetization:
    'Stay strictly focused on Buzz earnings & on-site reach: Buzz generation compensation earned (in Buzz currency, NOT days) per model/version, which models convert downloads into on-site generations (gen-to-download ratio and on-site generation volume), Buzz gained vs spent, Creator Score momentum, and tipping. Do NOT discuss unrelated photo posts, visual tags, or post-to-download lift.',
};

/**
 * Strips URLs, renames ambiguous fields with explicit units (e.g. `buzzCompEarnedBuzz`),
 * and optionally trims off-lens sections so local LLMs stay focused and accurate.
 */
export function buildCompactDigestForLlm(
  digest: CivitaiAnalyticsDigestResponse,
  focus: CivitaiAnalyticsBriefFocus = 'overall'
): Record<string, unknown> {
  const portfolio = {
    followers: digest.portfolio.followers,
    followersDelta: digest.portfolio.followersDelta,
    downloads: digest.portfolio.downloads,
    downloadsDelta: digest.portfolio.downloadsDelta,
    onSiteGenerationsTotal: digest.portfolio.generations,
    onSiteGenerationsDelta: digest.portfolio.generationsDelta,
    creatorScore: digest.portfolio.creatorScore,
    creatorScoreDelta: digest.portfolio.creatorScoreDelta,
    ...(digest.creatorJourney?.currentTier
      ? { creatorScoreTier: digest.creatorJourney.currentTier.name }
      : {}),
    ...(digest.creatorJourney?.breakdown
      ? { creatorScoreBreakdown: digest.creatorJourney.breakdown }
      : {}),
    uniqueGenerators30d: digest.portfolio.users30d,
    generationJobs30d: digest.portfolio.jobs30d,
    avgJobCostBuzz: digest.portfolio.avgJobCost,
    buzzCompEarnedBuzz: digest.portfolio.buzzCompWindow,
    buzzGainedBuzz: digest.portfolio.buzzGainedWindow,
    buzzSpentBuzz: digest.portfolio.buzzSpentWindow,
  };

  const models = digest.models.slice(0, 15).map((m) => ({
    id: m.civitaiModelId,
    name: m.name,
    character: m.characterName,
    baseModel: m.baseModel,
    daysSincePublished: m.daysSincePublished ?? null,
    downloadsTotal: m.downloadsTotal,
    downloadsDelta: m.downloadsDelta,
    downloadsPerDay: m.downloadsPerDay,
    thumbsUpRate: m.thumbsUpRate,
    collectRate: m.collectRate,
    onSiteGenerationsTotal: m.generationTotal,
    genPerDownload: m.genPerDownload,
    tippedBuzzTotal: m.tippedBuzzTotal,
    buzzCompEarnedBuzz: m.buzzCompWindow,
    versions: m.versions.slice(0, 5).map((v) => ({
      versionId: v.versionId,
      versionName: v.versionName,
      baseModel: v.baseModel,
      downloadsTotal: v.downloadsTotal,
      downloadsDelta: v.downloadsDelta,
      thumbsUpTotal: v.thumbsUpTotal,
      buzzCompEarnedBuzz: v.buzzCompWindow,
    })),
  }));

  // Only include Civitai growth strategies whose deterministic thresholds actually fired for this lens
  const triggeredStrategySignals = selectStrategySignalsForFocus(
    digest.strategySignals,
    focus,
    4
  ).map((s) => ({
    title: s.title,
    priority: s.priority,
    evidence: s.evidence,
    play: s.play,
  }));

  const basePayload: Record<string, unknown> = {
    generatedAt: digest.generatedAt,
    windowDays: digest.windowDays,
    modelIdFilter: digest.modelIdFilter,
    dataCoverage: digest.dataCoverage,
    portfolio,
    models,
    ...(triggeredStrategySignals.length > 0 ? { triggeredStrategySignals } : {}),
  };

  // Keep the Buzz & Reach lens strictly scoped so local models don't wander into post/tag metrics
  if (focus === 'monetization') {
    return basePayload;
  }

  return {
    ...basePayload,
    topPosts: digest.topPosts.slice(0, 8).map((p) => ({
      postId: p.postId,
      title: p.title,
      domain: p.domain,
      imageCount: p.imageCount,
      isModelShowcase: p.isModelShowcase,
      postCreatedAt: p.postCreatedAt,
      reactionCount: p.reactionCount,
      reactionsPerImage: p.reactionsPerImage,
      commentCount: p.commentCount,
      reactionDeltaWindow: p.reactionDeltaWindow,
      viewsAll: p.viewsAll,
      engagementRate: p.engagementRate,
      tags: p.topVisualTags.slice(0, 6),
    })),
    bottomPosts: digest.bottomPosts.slice(0, 5).map((p) => ({
      postId: p.postId,
      title: p.title,
      domain: p.domain,
      imageCount: p.imageCount,
      isModelShowcase: p.isModelShowcase,
      postCreatedAt: p.postCreatedAt,
      reactionCount: p.reactionCount,
      reactionsPerImage: p.reactionsPerImage,
      tags: p.topVisualTags.slice(0, 5),
    })),
    tagCorrelations: digest.tagCorrelations.slice(0, 12),
    postToDownloadLift: {
      sampleCount: digest.postToDownloadLift.sampleCount,
      excludedLaunchDecayCount: digest.postToDownloadLift.excludedLaunchDecayCount,
      avgLiftPercent: digest.postToDownloadLift.avgLiftPercent,
      events: digest.postToDownloadLift.events.slice(0, 8),
    },
    formatBreakdown: digest.formatBreakdown,
    recentComments: digest.recentComments.slice(0, 10),
  };
}

export const CIVITAI_DOMAIN_RULES = [
  'CIVITAI DOMAIN INTERPRETATION RULES (CRITICAL — AVOID FALSE CONCLUSIONS):',
  '- Buzz colors & comp overlap: Civitai splits Buzz into Blue (free organic SFW engagement), Green (card/membership SFW currency on civitai.com), and Yellow (mature/unrestricted currency, tips, bounties, and civitai.red generation). `buzzCompEarnedBuzz` is the Buzz currency EARNED from on-site generation compensation in the selected window (NEVER a count of days). `buzzCompEarnedBuzz` and `buzzGainedBuzz` are overlapping views from separate endpoints — NEVER subtract `buzzGainedBuzz` from `buzzCompEarnedBuzz` (net wallet flow is only `buzzGainedBuzz` minus `buzzSpentBuzz`).',
  '- Creator Score tiers: 10,000 Creator Score unlocks basic monetization tools (Early Access, Price Steps, licensing fees), whereas 40,000 Creator Score PLUS an active paid Civitai Membership (Bronze/Silver/Gold) is required to enter the Creator Program and bank Buzz toward monthly payouts.',
  '- On-site generations & Buzz comp: Civitai Buzz generation compensation ONLY pays out from paid on-site generation jobs (NOT downloads). If `buzzCompEarnedBuzz > 0`, `onSiteGenerationsTotal > 0`, or `onSiteGenerationsDelta > 0`, users ARE actively generating on-site. If `uniqueGenerators30d` or `generationJobs30d` is `null`, Civitai simply did not expose those summary counters — NEVER claim "zero on-site generations" or "base model incompatibility" when Buzz comp or on-site generation counts are positive.',
  '- Leaderboard distinctions: Top Model Creators uses `sqrt((downloads/10) + (likes*3) + (generations/100))` on PG/PG-13-covered models inside the active rolling window (30-day Season or 90-day Creators, with diminishing returns up to 120 entries). Image boards (Master Generators, Comedians) score SFW image engagement, while Writers / Guide Writers boards score article views, bookmarks, and discussion — never apply model-download math to image or writer leaderboards.',
  '- Thumbs-up norms: 2%–6% thumbs-up per download (0.02–0.06) is normal on Civitai because most downloaders never return to vote. NEVER claim "low thumbs-up rates across all models" when most models sit within or above 2%–6%; only call out specific below-baseline outliers (<2%) relative to the creator\'s own portfolio range.',
  '- Multi-image & Showcase mechanics: Post reaction count is the SUM across all images in the post. ALWAYS compare reactions per image across stacks, domains, tags, or weekdays. Creators only get ONE Model Showcase post per model/version upload (attached to the model page, which naturally gets higher organic traffic than standalone gallery posts) — frame showcase advantages as curating your strongest 5–8 images into each release showcase and pinning top items in Profile Showcase sections (up to 32 items/section), NOT "posting more model showcases instead of standalone posts."',
  '- Visual tags are NOT text captions: Visual tags are WD-ViT tags auto-detected from image pixels (what is visually depicted), NOT post descriptions or hashtags. Always cite post count and recommend visual themes/compositions — NEVER tell the creator to "add these tags to captions."',
  '- Post-to-download lift & launch decay: New LoRAs naturally spike during Days 1–7 ("Newest" feed) and then decay. Never claim a photo post "suppressed" or "caused a drop in" downloads; posts inside the first 7 days of launch are excluded from lift averages.',
  '- Small samples: Do not draw weekday, domain, or stack-size conclusions when a bucket has fewer than 3 posts or is skewed by a single multi-image showcase.',
];

/**
 * Builds the grounded system + user prompt messages for a structured Local LLM performance brief.
 */
export function buildBriefPromptMessages(params: {
  digest: CivitaiAnalyticsDigestResponse;
  focus: CivitaiAnalyticsBriefFocus;
  customQuestion: string | null;
  nowIso?: string;
  timeZone?: string | null;
}): Array<{ role: string; content: string }> {
  const timeCtx = buildTimeContextAnchor(
    params.nowIso ?? params.digest.generatedAt ?? new Date().toISOString(),
    params.timeZone
  );

  const systemPrompt = [
    'You are an analytical Civitai creator performance strategist reviewing a deterministic local telemetry JSON digest.',
    timeCtx.anchorLine,
    'STRICT GROUNDING & STYLE RULES:',
    '1. Cite ONLY exact numbers, model names, tags, and dates present in the provided JSON digest. Never invent metrics.',
    '2. If a metric is null or image views are inactive, do NOT fabricate it or treat null as zero; mention missing data briefly in caveats if relevant.',
    '3. Respect sample size: if history is under 7 days or sample count is under 3, flag low-sample caveats clearly instead of overstating trends.',
    '4. Write in clear, plain creator-facing English — NEVER paste raw camelCase JSON keys (like `buzzCompEarnedBuzz`, `uniqueGenerators30d`, `genPerDownload`, `thumbsUpRate`, `triggeredStrategySignals`, or `viewsActive`) into headlines, summaries, findings, recommendations, or caveats. Use human labels like "30d Buzz comp", "gen-to-download ratio", "thumbs-up rate", or "image views".',
    '5. When `triggeredStrategySignals` are present in the digest, weave those verified Civitai growth plays into your `recommendations` (tailored specifically to the creator\'s named models and numbers) instead of giving generic advice. Never invent platform strategies that conflict with the triggered signals.',
    '6. Be concrete, concise, and practical — avoid generic marketing fluff.',
    '',
    ...CIVITAI_DOMAIN_RULES,
    '',
    'Respond with ONLY a valid JSON object matching this exact schema (no markdown fences or commentary outside JSON):',
    '{',
    '  "headline": "One punchy 8-16 word headline summarizing the most important takeaway",',
    '  "summary": "2-3 sentence executive synthesis grounded in exact metrics from the digest",',
    '  "findings": [',
    '    { "title": "Short finding title", "detail": "1-2 sentences explaining why it matters", "evidence": "Concise human-readable numbers/models/tags from digest", "sentiment": "positive" | "neutral" | "warning" }',
    '  ],',
    '  "recommendations": [',
    '    { "title": "Concrete next action", "rationale": "1-2 sentences tied directly to observed data", "impact": "high" | "medium" | "low" }',
    '  ],',
    '  "caveats": ["Short plain-English data-coverage or sample-size caveat if applicable"]',
    '}',
    'Provide 3-5 findings and 2-4 recommendations.',
  ].join('\n');

  const compactDigest = buildCompactDigestForLlm(params.digest, params.focus);
  const userLines = [
    `Analysis lens: ${params.focus.toUpperCase()} — ${FOCUS_INSTRUCTIONS[params.focus]}`,
    params.customQuestion ? `Creator's specific question to address: ${params.customQuestion}` : '',
    '',
    'Analytics Digest JSON:',
    JSON.stringify(compactDigest),
  ].filter(Boolean);

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userLines.join('\n') },
  ];
}

/**
 * Builds messages for a follow-up question scoped to a saved brief, current date/time context,
 * and optional read-only SQLite lookup tools.
 */
export function buildFollowupPromptMessages(params: {
  compactDigestJson: string;
  brief: CivitaiAnalyticsBriefContent;
  briefCreatedAt?: string;
  priorFollowups: CivitaiAnalyticsBriefFollowup[];
  question: string;
  nowIso?: string;
  timeZone?: string | null;
  toolsEnabled?: boolean;
}): Array<{ role: string; content: string }> {
  const timeCtx = buildTimeContextAnchor(params.nowIso ?? new Date().toISOString(), params.timeZone);
  const toolLines = params.toolsEnabled
    ? [
        'DATABASE LOOKUP TOOLS (IMPORTANT):',
        '- The Analytics Digest JSON below only includes summary highlights (top 8 and bottom 5 posts).',
        '- Whenever the user asks about a specific post, character, date ("today", "this morning", "yesterday", "last week"), or model not completely shown in the digest, CALL the read-only lookup tools (`search_posts`, `get_post_details`, `get_model_history`, `get_portfolio_period`) BEFORE answering.',
        `- Use local YYYY-MM-DD dates anchored to today (${timeCtx.localDateYmd}) when calling date-filtered tools.`,
        '- If a tool returns no matching post or no stats synced yet, tell the user clearly what was searched — NEVER guess, fabricate, or substitute an unrelated post.',
      ]
    : [
        'If the digest does not contain the specific post, character, or date the user asked about, say so clearly — NEVER guess or substitute an unrelated post.',
      ];

  const systemPrompt = [
    'You are an analytical Civitai creator performance strategist answering a follow-up question using the telemetry digest below and any read-only database tool results.',
    timeCtx.anchorLine,
    params.briefCreatedAt ? `Saved brief snapshot generated at: ${params.briefCreatedAt}` : '',
    'Cite ONLY exact numbers, models, tags, dates, and posts present in the digest or returned by tool calls.',
    'Write in plain creator-facing English — never paste raw camelCase JSON field names into your reply.',
    ...toolLines,
    ...CIVITAI_DOMAIN_RULES,
    'Respond in concise plain text (no HTML, 1-3 short paragraphs or simple dash bullets).',
    '',
    'Analytics Digest JSON:',
    params.compactDigestJson,
    '',
    `Original Brief Headline: ${params.brief.headline}`,
    `Original Brief Summary: ${params.brief.summary}`,
  ]
    .filter(Boolean)
    .join('\n');

  const messages: Array<{ role: string; content: string }> = [
    { role: 'system', content: systemPrompt },
  ];

  // Include up to the last 4 Q&A turns to preserve continuity without blowing local context
  for (const turn of params.priorFollowups.slice(-4)) {
    messages.push({ role: 'user', content: turn.question });
    messages.push({ role: 'assistant', content: turn.answer });
  }
  messages.push({ role: 'user', content: params.question });
  return messages;
}

/**
 * Builds prompt messages for standalone live-data Advisor chat grounded in a freshly
 * computed local SQLite analytics digest and read-only SQLite lookup tools.
 */
export function buildLiveAdvisorChatPromptMessages(params: {
  compactDigestJson: string;
  activeCampaignsJson?: string | null;
  priorTurns: Array<{ question: string; answer: string }>;
  question: string;
  nowIso?: string;
  timeZone?: string | null;
  toolsEnabled?: boolean;
}): Array<{ role: string; content: string }> {
  const timeCtx = buildTimeContextAnchor(params.nowIso ?? new Date().toISOString(), params.timeZone);
  const toolLines = params.toolsEnabled
    ? [
        'DATABASE LOOKUP TOOLS (IMPORTANT):',
        '- The Live Analytics Digest JSON below summarizes the selected timeframe (including top 8 and bottom 5 posts).',
        '- Whenever the user asks about a specific post, character, date ("today", "this morning", "yesterday", "last week"), active campaign, or model not fully shown in the digest, CALL the read-only lookup tools (`search_posts`, `get_post_details`, `get_model_history`, `get_portfolio_period`, `get_active_campaign_status`) BEFORE answering.',
        '- You also have `render_chart` to display an inline SVG chart backed by real SQLite data (`creator_score`, `growth`, `model_trend`, or `bar_compare`). Call `render_chart` only when a visual trend or side-by-side comparison clearly adds value, or when the creator explicitly asks for a chart (max 1 chart per reply).',
        `- Use local YYYY-MM-DD dates anchored to today (${timeCtx.localDateYmd}) when calling date-filtered tools.`,
        '- If a tool returns no matching post or no stats synced yet, tell the user clearly what was searched — NEVER guess, fabricate, or substitute an unrelated post.',
      ]
    : [
        'If the live digest does not contain the specific post, character, or date the user asked about, say so clearly — NEVER guess or substitute an unrelated post.',
      ];

  const systemPrompt = [
    'You are an analytical Civitai creator performance advisor chatting directly against the creator\'s live local telemetry database.',
    timeCtx.anchorLine,
    'Cite ONLY exact numbers, models, tags, dates, and posts present in the live digest or returned by tool calls.',
    'Write in clear, plain creator-facing English — never paste raw camelCase JSON field names into your reply.',
    ...toolLines,
    ...CIVITAI_DOMAIN_RULES,
    'Respond in concise plain text (no HTML, 1-3 short paragraphs or simple dash bullets).',
    '',
    'Live Analytics Digest JSON:',
    params.compactDigestJson,
    ...(params.activeCampaignsJson
      ? [
          '',
          'Active Creator Campaigns (tailor recommendations to help advance these goals when relevant):',
          params.activeCampaignsJson,
        ]
      : []),
  ].join('\n');

  const messages: Array<{ role: string; content: string }> = [
    { role: 'system', content: systemPrompt },
  ];

  // Sliding context window of recent turns keeps local LLM prompts fast with no hard thread cap
  for (const turn of params.priorTurns.slice(-6)) {
    messages.push({ role: 'user', content: turn.question });
    messages.push({ role: 'assistant', content: turn.answer });
  }
  messages.push({ role: 'user', content: params.question });
  return messages;
}

function normalizeSentiment(raw: unknown): 'positive' | 'neutral' | 'warning' {
  const s = String(raw || '').toLowerCase().trim();
  if (s === 'positive' || s === 'warning') return s;
  return 'neutral';
}

function normalizeImpact(raw: unknown): 'high' | 'medium' | 'low' {
  const s = String(raw || '').toLowerCase().trim();
  if (s === 'high' || s === 'low') return s;
  return 'medium';
}

/**
 * Extracts and validates structured JSON from a Local LLM response, gracefully falling back
 * to a clean summary card if a smaller model outputs plain text/markdown instead of strict JSON.
 */
export function parseBriefLlmOutput(rawContent: string): CivitaiAnalyticsBriefContent {
  const trimmed = rawContent.trim();
  const candidates: string[] = [trimmed];

  // Try extracting fenced ```json ... ``` block or outermost { ... }
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) candidates.unshift(fenceMatch[1].trim());
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;

      const headline = String(parsed.headline || '').trim();
      const summary = String(parsed.summary || '').trim();
      const findings: CivitaiAnalyticsBriefFinding[] = Array.isArray(parsed.findings)
        ? parsed.findings
            .map((f: any) => ({
              title: String(f?.title || '').trim(),
              detail: String(f?.detail || '').trim(),
              evidence: f?.evidence ? String(f.evidence).trim() : null,
              sentiment: normalizeSentiment(f?.sentiment),
            }))
            .filter((f) => Boolean(f.title && f.detail))
            .slice(0, 6)
        : [];
      const recommendations: CivitaiAnalyticsBriefAction[] = Array.isArray(parsed.recommendations)
        ? parsed.recommendations
            .map((r: any) => ({
              title: String(r?.title || '').trim(),
              rationale: String(r?.rationale || '').trim(),
              impact: normalizeImpact(r?.impact),
            }))
            .filter((r) => Boolean(r.title && r.rationale))
            .slice(0, 5)
        : [];
      const caveats: string[] = Array.isArray(parsed.caveats)
        ? parsed.caveats.map((c) => String(c || '').trim()).filter(Boolean).slice(0, 5)
        : [];

      if (headline || summary || findings.length > 0) {
        return {
          headline: headline || 'Performance Analysis Brief',
          summary: summary || (findings[0]?.detail ?? ''),
          findings,
          recommendations,
          caveats,
        };
      }
    } catch {
      // Try next candidate
    }
  }

  // Graceful fallback when a smaller local model replies in plain prose
  const cleanText = trimmed.replace(/^```[\w]*\n?|```$/g, '').trim();
  const firstLine = cleanText.split(/\r?\n/).find((l) => l.trim().length > 0) || 'Performance Analysis Brief';
  return {
    headline: firstLine.replace(/^#+\s*/, '').slice(0, 120),
    summary: cleanText.slice(0, 500),
    findings: [],
    recommendations: [],
    caveats: ['Model returned freeform text instead of structured JSON; showing raw response below.'],
    rawFallbackText: cleanText,
  };
}
