import type {
  CivitaiAnalyticsBriefAction,
  CivitaiAnalyticsBriefContent,
  CivitaiAnalyticsBriefFinding,
  CivitaiAnalyticsBriefFocus,
  CivitaiAnalyticsBriefFollowup,
} from '../../../shared/civitaiAnalyticsBriefTypes.ts';
import type { CivitaiAnalyticsDigestResponse } from '../../../shared/civitaiAnalyticsDigestTypes.ts';

const FOCUS_INSTRUCTIONS: Record<CivitaiAnalyticsBriefFocus, string> = {
  overall:
    'Provide a balanced creator performance brief covering model stickiness, post resonance, visual tag lift, and Buzz/reach momentum.',
  models:
    'Focus deeply on LoRA/model downloads, thumbs-up/collect stickiness ratios, on-site generation multiples, and per-version splits.',
  posts:
    'Stay strictly focused on photo posts & visual content (skip general model download velocity or launch-rate summaries unless directly tied to 48h post-to-download lift). Explicitly contrast `topPosts` vs `bottomPosts` by `reactionsPerImage`, compare `civitai.com` vs `civitai.red` (`byDomain`), analyze `tagCorrelations` as visual image themes (citing `postCount`), and compare Model Showcase vs Standalone gallery posts.',
  monetization:
    'Stay strictly focused on Buzz & on-site reach: Buzz generation compensation per model/version (`buzzCompWindow`), portfolio Buzz comp/flow, Creator Score (`creatorScore`), on-site generation volume (`portfolio.generations` and `users30d`/`jobs30d`), and tipping. Skip unrelated visual tag or showcase commentary unless tied directly to Buzz earnings.',
};

/**
 * Strips URLs and caps array lengths so the JSON digest stays compact (~1.5k-3.5k tokens)
 * even for smaller local LLMs with tight context windows.
 */
export function buildCompactDigestForLlm(digest: CivitaiAnalyticsDigestResponse): Record<string, unknown> {
  return {
    windowDays: digest.windowDays,
    modelIdFilter: digest.modelIdFilter,
    dataCoverage: digest.dataCoverage,
    portfolio: digest.portfolio,
    models: digest.models.slice(0, 15).map((m) => ({
      id: m.civitaiModelId,
      name: m.name,
      character: m.characterName,
      baseModel: m.baseModel,
      downloadsTotal: m.downloadsTotal,
      downloadsDelta: m.downloadsDelta,
      downloadsPerDay: m.downloadsPerDay,
      thumbsUpRate: m.thumbsUpRate,
      collectRate: m.collectRate,
      genPerDownload: m.genPerDownload,
      tippedBuzzTotal: m.tippedBuzzTotal,
      buzzCompWindow: m.buzzCompWindow,
      versions: m.versions.slice(0, 5),
    })),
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

const CIVITAI_DOMAIN_RULES = [
  'CIVITAI DOMAIN INTERPRETATION RULES (CRITICAL — AVOID FALSE CONCLUSIONS):',
  '- Thumbs-up norms: 2%–6% thumbs-up per download (0.02–0.06) is normal on Civitai because most downloaders never return to vote. Judge models RELATIVE to this creator\'s own portfolio range/median rather than inventing arbitrary pass/fail thresholds.',
  '- On-site generations & Buzz comp: Civitai\'s Buzz generation compensation (`buzzCompWindow`) ONLY pays out from paid on-site generation jobs (NOT downloads). If a model has `buzzCompWindow > 0` OR `portfolio.generations > 0`, users ARE generating on-site even if per-model `genPerDownload` is null (because some Civitai REST endpoints omit per-model `generationCount`). Only call a portfolio local-only if `portfolio.generations` is 0/null AND `buzzCompWindow` is 0 across all models.',
  '- Multi-image & Showcase mechanics: Post `reactionCount` is the SUM across all images in the post. ALWAYS compare `avgReactionsPerImage` / `reactionsPerImage` (NOT raw `avgReactions`) across stacks, domains, tags, or weekdays. Creators only get ONE Model Showcase post per model/version upload (attached to the model page, which naturally gets higher organic traffic than standalone gallery posts) — so frame showcase advantages as curating your strongest images into each release showcase, NOT "posting more showcases instead of standalone posts."',
  '- Visual tags are NOT text captions: `tagCorrelations` and `topVisualTags` are WD-ViT visual tags auto-detected from the image pixels (what is visually depicted in the image), NOT post descriptions or hashtags. Always cite `postCount` (and note when related tags likely overlap on the same small set of posts), and recommend visual themes/compositions — NEVER tell the creator to "add these tags to captions."',
  '- Post-to-download lift & launch decay: New LoRAs naturally spike during Days 1–7 ("Newest" feed) and then decay. Never claim a photo post "suppressed" or "caused a drop in" downloads; negative post-vs-baseline velocity usually reflects natural decay, and posts inside the first 7 days of launch are already excluded (`excludedLaunchDecayCount`).',
  '- Small samples: Do not draw weekday timing conclusions when a day has `postCount < 3` or is skewed by a single multi-image showcase.',
];

/**
 * Builds the grounded system + user prompt messages for a structured Local LLM performance brief.
 */
export function buildBriefPromptMessages(params: {
  digest: CivitaiAnalyticsDigestResponse;
  focus: CivitaiAnalyticsBriefFocus;
  customQuestion: string | null;
}): Array<{ role: string; content: string }> {
  const systemPrompt = [
    'You are an analytical Civitai creator performance strategist reviewing a deterministic local telemetry JSON digest.',
    'STRICT GROUNDING RULES:',
    '1. Cite ONLY exact numbers, model names, tags, and dates present in the provided JSON digest. Never invent metrics.',
    '2. If a metric is null, 0, or `viewsActive` is false, do NOT fabricate it; mention missing data briefly in caveats if relevant.',
    '3. Respect sample size: if `dataCoverage.historyDays < 7` or `sampleCount < 3`, flag low-sample caveats clearly instead of overstating trends.',
    '4. Be concrete, concise, and practical — avoid generic marketing fluff.',
    '',
    ...CIVITAI_DOMAIN_RULES,
    '',
    'Respond with ONLY a valid JSON object matching this exact schema (no markdown fences or commentary outside JSON):',
    '{',
    '  "headline": "One punchy 8-16 word headline summarizing the most important takeaway",',
    '  "summary": "2-3 sentence executive synthesis grounded in exact metrics from the digest",',
    '  "findings": [',
    '    { "title": "Short finding title", "detail": "1-2 sentences explaining why it matters", "evidence": "Exact numbers/models/tags from digest", "sentiment": "positive" | "neutral" | "warning" }',
    '  ],',
    '  "recommendations": [',
    '    { "title": "Concrete next action", "rationale": "1-2 sentences tied directly to observed data", "impact": "high" | "medium" | "low" }',
    '  ],',
    '  "caveats": ["Short data-coverage or sample-size caveat if applicable"]',
    '}',
    'Provide 3-5 findings and 2-4 recommendations.',
  ].join('\n');

  const compactDigest = buildCompactDigestForLlm(params.digest);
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
 * Builds messages for a follow-up question scoped to a saved brief and its frozen digest.
 */
export function buildFollowupPromptMessages(params: {
  compactDigestJson: string;
  brief: CivitaiAnalyticsBriefContent;
  priorFollowups: CivitaiAnalyticsBriefFollowup[];
  question: string;
}): Array<{ role: string; content: string }> {
  const systemPrompt = [
    'You are an analytical Civitai creator performance strategist answering a follow-up question about the telemetry digest below.',
    'Cite ONLY exact numbers, models, tags, and posts present in the JSON digest. If the digest does not contain enough data to answer, say so clearly and explain what data is needed.',
    ...CIVITAI_DOMAIN_RULES,
    'Respond in concise plain text (no HTML, 1-3 short paragraphs or simple dash bullets).',
    '',
    'Analytics Digest JSON:',
    params.compactDigestJson,
    '',
    `Original Brief Headline: ${params.brief.headline}`,
    `Original Brief Summary: ${params.brief.summary}`,
  ].join('\n');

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
