import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';

let ctx: TempDbContext;
let briefSvc: typeof import('../src/server/services/civitai/analytics/civitaiAnalyticsBriefService.ts');
let promptSvc: typeof import('../src/server/services/civitai/analytics/civitaiAnalyticsBriefPrompt.ts');

before(async () => {
  ctx = await initTempDb('couchy-analytics-brief-test');
  briefSvc = await import('../src/server/services/civitai/analytics/civitaiAnalyticsBriefService.ts');
  promptSvc = await import('../src/server/services/civitai/analytics/civitaiAnalyticsBriefPrompt.ts');
});

after(() => {
  ctx?.cleanup();
});

describe('Civitai Local LLM analytics briefs (Phase 2B)', () => {
  it('parses fenced JSON and gracefully falls back on freeform prose', () => {
    const fenced = [
      'Here is your brief:',
      '```json',
      JSON.stringify({
        headline: 'Donna Flux LoRA leads 30-day downloads',
        summary: 'Downloads rose +200 with strong 20% collect stickiness.',
        findings: [
          {
            title: 'High collect rate',
            detail: 'Users bookmark Donna LoRA frequently.',
            evidence: '20% collectRate across 250 downloads',
            sentiment: 'positive',
          },
        ],
        recommendations: [
          {
            title: 'Post more outdoor sets',
            rationale: 'Outdoor-tagged posts averaged 50 reactions vs 25 for portraits.',
            impact: 'high',
          },
        ],
        caveats: ['Only 5 days of snapshot history so far.'],
      }),
      '```',
    ].join('\n');

    const parsed = promptSvc.parseBriefLlmOutput(fenced);
    assert.equal(parsed.headline, 'Donna Flux LoRA leads 30-day downloads');
    assert.equal(parsed.findings.length, 1);
    assert.equal(parsed.findings[0].sentiment, 'positive');
    assert.equal(parsed.recommendations.length, 1);
    assert.equal(parsed.recommendations[0].impact, 'high');
    assert.equal(parsed.rawFallbackText, undefined);

    const prose = promptSvc.parseBriefLlmOutput('# Quick Takeaway\nOutdoor sets outperform studio shots by 2x.');
    assert.equal(prose.headline, 'Quick Takeaway');
    assert.ok(prose.rawFallbackText?.includes('Outdoor sets outperform'));
    assert.equal(prose.caveats.length, 1);
  });

  it('rejects generation cleanly when Local LLM is offline', async () => {
    await assert.rejects(
      () =>
        briefSvc.generateCivitaiAnalyticsBrief({
          windowDays: 30,
          deps: {
            statusFn: async () => ({
              online: false,
              selectedModel: '',
              baseUrl: 'http://127.0.0.1:1234',
              error: 'Connection refused',
            }),
          },
        }),
      (err: any) => err?.name === 'CivitaiAnalyticsBriefError' && err?.status === 503
    );
  });

  it('generates, persists, lists, answers scoped follow-ups, and deletes saved briefs', async () => {
    const onlineStatus = async () => ({
      online: true,
      selectedModel: 'qwen3-14b-instruct',
      baseUrl: 'http://127.0.0.1:1234',
      error: null,
    });

    const created = await briefSvc.generateCivitaiAnalyticsBrief({
      windowDays: 30,
      focus: 'posts',
      customQuestion: 'Which visual tags perform best?',
      deps: {
        statusFn: onlineStatus,
        nowIso: '2026-12-13T12:00:00.000Z',
        chatCompletionFn: async () => ({
          modelUsed: 'qwen3-14b-instruct',
          content: JSON.stringify({
            headline: 'Multi-image outdoor sets drive peak engagement',
            summary: 'Outdoor sets average 2x reactions compared to single studio shots.',
            findings: [
              {
                title: 'Tag lift on outdoor',
                detail: 'Posts tagged outdoor outperform baseline.',
                evidence: 'avgReactions=50 across 2 posts',
                sentiment: 'positive',
              },
            ],
            recommendations: [
              {
                title: 'Ship 3-4 image outdoor stacks',
                rationale: 'Matches top historical reaction velocity.',
                impact: 'high',
              },
            ],
            caveats: [],
          }),
        }),
      },
    });

    assert.ok(created.id > 0);
    assert.equal(created.focus, 'posts');
    assert.equal(created.llmModel, 'qwen3-14b-instruct');
    assert.equal(created.customQuestion, 'Which visual tags perform best?');
    assert.equal(created.brief.findings.length, 1);

    const listed = await briefSvc.listCivitaiAnalyticsBriefs({
      limit: 10,
      deps: { statusFn: onlineStatus },
    });
    assert.equal(listed.llm.online, true);
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0].id, created.id);

    // Ask a scoped follow-up question
    const updated = await briefSvc.askCivitaiAnalyticsBriefFollowup({
      briefId: created.id,
      question: 'Should I post on civitai.com or civitai.red?',
      deps: {
        statusFn: onlineStatus,
        nowIso: '2026-12-13T12:05:00.000Z',
        chatCompletionFn: async (req) => {
          assert.ok(String(req.messages[0].content).includes('Analytics Digest JSON'));
          return {
            modelUsed: 'qwen3-14b-instruct',
            content: 'Your civitai.com posts averaged higher reactions in this digest.',
          };
        },
      },
    });

    assert.equal(updated.followups.length, 1);
    assert.equal(updated.followups[0].question, 'Should I post on civitai.com or civitai.red?');
    assert.ok(updated.followups[0].answer.includes('civitai.com'));

    // Delete brief and verify removal
    assert.equal(briefSvc.deleteCivitaiAnalyticsBrief(created.id), true);
    const afterDelete = await briefSvc.listCivitaiAnalyticsBriefs({
      limit: 10,
      deps: { statusFn: onlineStatus },
    });
    assert.equal(afterDelete.items.length, 0);
  });

  it('uses unit-explicit Buzz keys and trims off-lens post metrics for monetization focus', () => {
    const sampleDigest = {
      generatedAt: '2026-12-13T12:00:00.000Z',
      windowDays: 30 as const,
      modelIdFilter: null,
      dataCoverage: {
        historyDays: 11,
        modelSnapshots: 15,
        postSnapshots: 12,
        versionSnapshots: 15,
        buzzCompDays: 8,
        viewsActive: false,
        modelsWithOnSiteGens: 1,
      },
      portfolio: {
        followers: 50,
        followersDelta: 10,
        downloads: 1800,
        downloadsDelta: 349,
        generations: 169,
        generationsDelta: 26,
        creatorScore: 16000,
        creatorScoreDelta: 500,
        users30d: null,
        jobs30d: null,
        avgJobCost: null,
        buzzCompWindow: 214,
        buzzGainedWindow: 300,
        buzzSpentWindow: 20,
      },
      models: [
        {
          civitaiModelId: '101',
          name: 'xnaomix',
          characterName: 'Naomi',
          baseModel: 'Krea 2',
          snapshotCount: 5,
          downloadsTotal: 127,
          downloadsDelta: 88,
          downloadsPerDay: 8.1,
          thumbsUpTotal: 10,
          thumbsUpDelta: 6,
          collectedTotal: 12,
          generationTotal: 45,
          tippedBuzzTotal: 0,
          photoReactionsTotal: 20,
          photoReactionsDelta: 10,
          thumbsUpRate: 0.0787,
          collectRate: 0.0945,
          genPerDownload: 0.35,
          buzzCompWindow: 98,
          versions: [
            {
              versionId: '1011',
              versionName: 'v1.0',
              baseModel: 'Krea 2',
              downloadsTotal: 127,
              downloadsDelta: 88,
              thumbsUpTotal: 10,
              buzzCompWindow: 98,
            },
          ],
        },
      ],
      topPosts: [],
      bottomPosts: [],
      tagCorrelations: [],
      postToDownloadLift: { sampleCount: 3, excludedLaunchDecayCount: 1, avgLiftPercent: -52, events: [] },
      formatBreakdown: { overallAvgReactions: 10, overallAvgReactionsPerImage: 5, byDomain: [], byStackType: [], byPostType: [], byDayOfWeek: [] },
      recentComments: [],
    };

    const monetizationPayload = promptSvc.buildCompactDigestForLlm(sampleDigest, 'monetization') as any;
    assert.equal(monetizationPayload.portfolio.buzzCompEarnedBuzz, 214);
    assert.equal(monetizationPayload.portfolio.buzzCompWindow, undefined);
    assert.equal(monetizationPayload.portfolio.uniqueGenerators30d, null);
    assert.equal(monetizationPayload.models[0].buzzCompEarnedBuzz, 98);
    assert.equal(monetizationPayload.models[0].versions[0].buzzCompEarnedBuzz, 98);
    assert.equal(monetizationPayload.topPosts, undefined);
    assert.equal(monetizationPayload.postToDownloadLift, undefined);
    assert.equal(monetizationPayload.tagCorrelations, undefined);

    const overallPayload = promptSvc.buildCompactDigestForLlm(sampleDigest, 'overall') as any;
    assert.ok(Array.isArray(overallPayload.topPosts));
    assert.ok(overallPayload.postToDownloadLift);
  });

  it('exposes inFlight state while a brief or follow-up is running and clears it on completion', async () => {
    const onlineStatus = async () => ({
      online: true,
      selectedModel: 'qwen3-14b-instruct',
      baseUrl: 'http://127.0.0.1:1234',
      error: null,
    });

    let resolveGen!: (v: { modelUsed: string; content: string }) => void;
    const genPromise = briefSvc.generateCivitaiAnalyticsBrief({
      windowDays: 30,
      customQuestion: 'What moved followers this month?',
      deps: {
        statusFn: onlineStatus,
        chatCompletionFn: () =>
          new Promise((resolve) => {
            resolveGen = resolve;
          }),
      },
    });

    // Wait one tick for statusFn to resolve and chatCompletionFn to start
    await new Promise((r) => setTimeout(r, 10));
    const duringGen = await briefSvc.listCivitaiAnalyticsBriefs({
      limit: 5,
      deps: { statusFn: onlineStatus },
    });
    assert.equal(duringGen.inFlight?.generating, true);
    assert.equal(duringGen.inFlight?.customQuestion, 'What moved followers this month?');

    resolveGen({
      modelUsed: 'qwen3-14b-instruct',
      content: JSON.stringify({
        headline: 'Follower momentum',
        summary: 'Steady growth.',
        findings: [],
        recommendations: [],
        caveats: [],
      }),
    });
    const created = await genPromise;

    let resolveFollowup!: (v: { modelUsed: string; content: string }) => void;
    const followupPromise = briefSvc.askCivitaiAnalyticsBriefFollowup({
      briefId: created.id,
      question: 'Which model gained the most downloads?',
      deps: {
        statusFn: onlineStatus,
        chatCompletionFn: () =>
          new Promise((resolve) => {
            resolveFollowup = resolve;
          }),
      },
    });

    await new Promise((r) => setTimeout(r, 10));
    const duringFollowup = await briefSvc.listCivitaiAnalyticsBriefs({
      limit: 5,
      deps: { statusFn: onlineStatus },
    });
    assert.equal(duringFollowup.inFlight?.generating, false);
    assert.deepEqual(duringFollowup.inFlight?.pendingFollowup, {
      briefId: created.id,
      question: 'Which model gained the most downloads?',
    });

    resolveFollowup({
      modelUsed: 'qwen3-14b-instruct',
      content: 'Model A led downloads.',
    });
    await followupPromise;

    const afterDone = await briefSvc.listCivitaiAnalyticsBriefs({
      limit: 5,
      deps: { statusFn: onlineStatus },
    });
    assert.equal(afterDone.inFlight?.generating, false);
    assert.equal(afterDone.inFlight?.pendingFollowup, null);
    assert.equal(afterDone.items[0].followups.length, 1);
    assert.equal(afterDone.items[0].followups[0].answer, 'Model A led downloads.');
  });

  it('supports standalone live-data Advisor chat beyond 10 turns with sliding context and clear', async () => {
    const chatSvc = await import('../src/server/services/civitai/analytics/civitaiAdvisorChatService.ts');
    const onlineStatus = async () => ({
      online: true,
      selectedModel: 'qwen3-14b-instruct',
      baseUrl: 'http://127.0.0.1:1234',
      error: null,
    });

    let lastSentMessageCount = 0;
    for (let i = 1; i <= 12; i += 1) {
      const turn = await chatSvc.askCivitaiAdvisorLiveChat({
        question: `Live question #${i}`,
        windowDays: 30,
        deps: {
          statusFn: onlineStatus,
          chatCompletionFn: async ({ messages }) => {
            lastSentMessageCount = messages.length;
            return {
              modelUsed: 'qwen3-14b-instruct',
              content: `Live answer #${i}`,
            };
          },
        },
      });
      assert.equal(turn.question, `Live question #${i}`);
      assert.equal(turn.answer, `Live answer #${i}`);
    }

    // System prompt (1) + sliding last 6 Q&A turns (12) + current user question (1) = 14 messages
    assert.equal(lastSentMessageCount, 14);

    const listed = await chatSvc.listCivitaiAdvisorChatMessages({
      limit: 50,
      deps: { statusFn: onlineStatus },
    });
    assert.equal(listed.items.length, 12);
    assert.equal(listed.items[0].question, 'Live question #1');
    assert.equal(listed.items[11].question, 'Live question #12');

    const cleared = chatSvc.clearCivitaiAdvisorChatMessages();
    assert.equal(cleared, 12);
    const afterClear = await chatSvc.listCivitaiAdvisorChatMessages({
      limit: 50,
      deps: { statusFn: onlineStatus },
    });
    assert.equal(afterClear.items.length, 0);
  });
});

