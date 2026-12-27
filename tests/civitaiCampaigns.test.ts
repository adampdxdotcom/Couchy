import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'http';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';

let ctx: TempDbContext;
let server: http.Server;
let baseUrl = '';
let db: typeof import('../src/server/db.ts').db;
let advisorTools: typeof import('../src/server/services/civitai/analytics/civitaiAnalyticsLlmTools.ts');

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

before(async () => {
  ctx = await initTempDb('couchy-civitai-campaigns-test');
  ({ db } = await import('../src/server/db.ts'));
  advisorTools = await import('../src/server/services/civitai/analytics/civitaiAnalyticsLlmTools.ts');
  const { civitaiCampaignsRouter } = await import(
    '../src/server/routes/civitaiCampaignsRoutes.ts'
  );

  // Seed realistic local Civitai telemetry snapshots for calibration and quest verification
  const nowIso = new Date().toISOString();
  const earlierIso = daysAgoIso(10);

  db.prepare(
    `INSERT INTO civitai_creator_metric_snapshots
       (captured_at, follower_count, download_count, generation_count, upload_count, thumbs_up_count, tipped_amount_count)
     VALUES (?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?)`
  ).run(earlierIso, 1200, 18000, 500, 14, 4200, 100, nowIso, 1245, 18900, 620, 14, 4350, 120);

  db.prepare(
    `INSERT INTO civitai_leaderboard_snapshots
       (domain, leaderboard_id, leaderboard_title, position, score, captured_at)
     VALUES (?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?)`
  ).run(
    'civitai.com',
    'character',
    'Character Creators',
    52,
    4100,
    earlierIso,
    'civitai.com',
    'character',
    'Character Creators',
    48,
    4350,
    nowIso
  );

  db.prepare(
    `INSERT INTO civitai_model_metric_snapshots
       (civitai_model_id, download_count, thumbs_up_count, comment_count, captured_at)
     VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)`
  ).run('991001', 1000, 140, 12, earlierIso, '991001', 1240, 175, 15, nowIso);

  db.prepare(
    `INSERT INTO civitai_buzz_report_buckets
       (account_type, window_type, bucket_date, gained_buzz, spent_buzz)
     VALUES ('yellow', 'day', ?, 650, 100)`
  ).run(nowIso.slice(0, 10));

  db.prepare(
    `INSERT INTO civitai_account_posts
       (civitai_post_id, username, domain, published_url, post_created_at, stats_synced_at, image_count, reaction_count, comment_count)
     VALUES (?, 'tester', 'civitai.com', ?, ?, ?, 4, 42, 3),
            (?, 'tester', 'civitai.com', ?, ?, ?, 3, 28, 1)`
  ).run(
    70001,
    'https://civitai.com/posts/70001',
    earlierIso,
    earlierIso,
    70002,
    'https://civitai.com/posts/70002',
    earlierIso,
    earlierIso
  );

  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/civitai/campaigns', civitaiCampaignsRouter);

  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  ctx.cleanup();
});

describe('Civitai Campaigns engine, routes, LLM coach fallback, and Advisor tool', () => {
  it('returns calibrated telemetry baselines and enforces active slot & target validation', async () => {
    const calRes = await fetch(`${baseUrl}/api/civitai/campaigns/calibration`);
    assert.equal(calRes.status, 200);
    const cal = (await calRes.json()) as {
      activeSlots: { hasPrimary: boolean; hasSideQuest: boolean };
      baselines: { followersCurrent: number; followers30dDelta: number; buzz30dEarned: number };
      leaderboards: Array<{ leaderboardId: string; currentPosition: number }>;
      models: Array<{ civitaiModelId: string; currentDownloads: number }>;
    };

    assert.equal(cal.activeSlots.hasPrimary, false);
    assert.equal(cal.activeSlots.hasSideQuest, false);
    assert.equal(cal.baselines.followersCurrent, 1245);
    assert.equal(cal.baselines.followers30dDelta, 45);
    assert.equal(cal.baselines.buzz30dEarned, 650);
    assert.equal(cal.leaderboards[0]?.leaderboardId, 'character');
    assert.equal(cal.leaderboards[0]?.currentPosition, 48);
    assert.equal(cal.models[0]?.civitaiModelId, '991001');
    assert.equal(cal.models[0]?.currentDownloads, 1240);

    // Invalid leaderboard target (higher rank number than current #48 -> 400)
    const badRes = await fetch(`${baseUrl}/api/civitai/campaigns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slot: 'primary',
        title: 'Invalid Rank Push',
        archetype: 'leaderboard_climb',
        metricKind: 'leaderboard_rank',
        durationDays: 14,
        targetValue: 60,
        targetDomain: 'civitai.com',
        targetLeaderboardId: 'character',
        targetLeaderboardTitle: 'Character Creators',
      }),
    });
    assert.equal(badRes.status, 400);
  });

  it('tracks inverted leaderboard progress, auto-verifies quests, enforces 1+1 slot limits, and exposes Advisor tool', async () => {
    // 1. Create Primary Campaign: climb from #48 -> #28
    const createPrimaryRes = await fetch(`${baseUrl}/api/civitai/campaigns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slot: 'primary',
        title: 'Character Top-28 Sprint',
        archetype: 'leaderboard_climb',
        metricKind: 'leaderboard_rank',
        coachTone: 'tactical',
        durationDays: 14,
        targetValue: 28,
        targetDomain: 'civitai.com',
        targetLeaderboardId: 'character',
        targetLeaderboardTitle: 'Character Creators',
        scheduleNotes: 'Post Tue/Thu/Sun evenings',
        quests: [
          {
            questType: 'publish_posts',
            title: 'Publish 2 showcase posts',
            targetCount: 2,
            actionTab: 'showcase',
          },
          {
            questType: 'custom_checklist',
            title: 'Refresh model banner art',
            targetCount: 1,
            actionTab: 'upload',
          },
        ],
      }),
    });
    assert.equal(createPrimaryRes.status, 201);
    const { campaign: primary } = (await createPrimaryRes.json()) as {
      campaign: {
        id: number;
        baselineValue: number;
        targetValue: number;
        lowerIsBetter: boolean;
        quests: Array<{ id: number; questType: string; completed: boolean }>;
      };
    };
    assert.equal(primary.baselineValue, 48);
    assert.equal(primary.targetValue, 28);
    assert.equal(primary.lowerIsBetter, true);
    assert.equal(primary.quests.length, 2);

    // 2. Attempting a second Primary Campaign must return 409 Conflict
    const dupPrimaryRes = await fetch(`${baseUrl}/api/civitai/campaigns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slot: 'primary',
        title: 'Duplicate Primary',
        archetype: 'buzz_run',
        metricKind: 'buzz_earned',
        durationDays: 14,
        targetValue: 1000,
      }),
    });
    assert.equal(dupPrimaryRes.status, 409);

    // 3. Create 1 Side Quest (allowed alongside Primary)
    const createSideRes = await fetch(`${baseUrl}/api/civitai/campaigns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slot: 'side_quest',
        title: 'Weekly Consistency Run',
        archetype: 'consistency_engagement',
        metricKind: 'posts_published',
        coachTone: 'arcade',
        durationDays: 7,
        targetValue: 2,
      }),
    });
    assert.equal(createSideRes.status, 201);

    // 4. Attempting a second Side Quest must return 409 Conflict
    const dupSideRes = await fetch(`${baseUrl}/api/civitai/campaigns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slot: 'side_quest',
        title: 'Duplicate Side Quest',
        archetype: 'buzz_run',
        metricKind: 'buzz_earned',
        durationDays: 7,
        targetValue: 500,
      }),
    });
    assert.equal(dupSideRes.status, 409);

    // 5. Simulate live progress: rank improves from #48 to #38 (50% progress) and 2 posts publish inside window
    await new Promise((r) => setTimeout(r, 15));
    const inWindowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO civitai_leaderboard_snapshots
         (domain, leaderboard_id, leaderboard_title, position, score, captured_at)
       VALUES ('civitai.com', 'character', 'Character Creators', 38, 4900, ?)`
    ).run(inWindowIso);

    db.prepare(
      `INSERT INTO civitai_account_posts
         (civitai_post_id, username, domain, published_url, post_created_at, stats_synced_at, image_count, reaction_count, comment_count)
       VALUES (?, 'tester', 'civitai.com', 'https://civitai.com/posts/70101', ?, ?, 4, 65, 4),
              (?, 'tester', 'civitai.com', 'https://civitai.com/posts/70102', ?, ?, 4, 90, 6)`
    ).run(70101, inWindowIso, inWindowIso, 70102, inWindowIso, inWindowIso);

    // Toggle manual checklist quest
    const manualQuest = primary.quests.find((q) => q.questType === 'custom_checklist')!;
    const toggleRes = await fetch(
      `${baseUrl}/api/civitai/campaigns/${primary.id}/quests/${manualQuest.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ completed: true }),
      }
    );
    assert.equal(toggleRes.status, 200);

    // Verify GET /api/civitai/campaigns reflects 50% inverted rank progress & both quests done
    const listRes = await fetch(`${baseUrl}/api/civitai/campaigns`);
    assert.equal(listRes.status, 200);
    const listPayload = (await listRes.json()) as {
      activePrimary: {
        id: number;
        currentValue: number;
        deltaValue: number;
        progressPct: number;
        paceSeries: Array<{ date: string; targetPaceValue: number }>;
        quests: Array<{ questType: string; currentCount: number; completed: boolean }>;
      };
      activeSideQuest: { id: number; currentValue: number; progressPct: number };
    };
    assert.equal(listPayload.activePrimary.currentValue, 38);
    assert.equal(listPayload.activePrimary.deltaValue, 10);
    assert.equal(listPayload.activePrimary.progressPct, 50);
    assert.ok(listPayload.activePrimary.paceSeries.length >= 14);
    const publishQuest = listPayload.activePrimary.quests.find(
      (q) => q.questType === 'publish_posts'
    )!;
    assert.equal(publishQuest.currentCount, 2);
    assert.equal(publishQuest.completed, true);
    assert.equal(listPayload.activeSideQuest.currentValue, 2);
    assert.equal(listPayload.activeSideQuest.progressPct, 100);

    // 6. Advisor read-only tool returns both active campaigns
    const toolResult = advisorTools.executeInsightsLlmTool(
      'get_active_campaign_status',
      '{}',
      { nowIso: new Date().toISOString(), timeZone: 'UTC' }
    );
    const toolJson = JSON.stringify(toolResult);
    assert.ok(toolJson.includes('Character Top-28 Sprint'));
    assert.ok(toolJson.includes('Weekly Consistency Run'));

    // 7. Run Coach Plan Draft (fallback safe when local LLM offline) and Check-In with Arcade tone
    const draftRes = await fetch(`${baseUrl}/api/civitai/campaigns/plan-draft`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        archetype: 'model_push',
        metricKind: 'model_downloads',
        targetModelId: '991001',
        durationDays: 14,
        coachTone: 'arcade',
      }),
    });
    assert.equal(draftRes.status, 200);
    const draft = (await draftRes.json()) as {
      title: string;
      recommendedTargetValue: number;
      quests: Array<{ title: string }>;
    };
    assert.ok(draft.title.length > 0);
    assert.ok(draft.recommendedTargetValue > 1240);
    assert.ok(draft.quests.length > 0);

    const checkinRes = await fetch(
      `${baseUrl}/api/civitai/campaigns/${primary.id}/checkin`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ coachTone: 'arcade' }),
      }
    );
    assert.equal(checkinRes.status, 200);
    const checkinPayload = (await checkinRes.json()) as {
      checkin: {
        id: number;
        coachTone: string;
        headline: string;
        proposedQuests: Array<{ title: string; accepted?: boolean }>;
      };
    };
    assert.equal(checkinPayload.checkin.coachTone, 'arcade');
    assert.ok(checkinPayload.checkin.headline.length > 0);

    // Accept first halftime proposed quest if present
    if (checkinPayload.checkin.proposedQuests.length > 0) {
      const acceptRes = await fetch(
        `${baseUrl}/api/civitai/campaigns/${primary.id}/checkins/${checkinPayload.checkin.id}/accept-quest`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ questIndex: 0 }),
        }
      );
      assert.equal(acceptRes.status, 200);
      const acceptedData = (await acceptRes.json()) as {
        campaign: { quests: Array<{ source: string }> };
      };
      assert.ok(acceptedData.campaign.quests.some((q) => q.source === 'llm_coach'));
    }

    // 8. Complete & archive Primary Campaign into Hall of Fame -> frees Primary slot
    const completeRes = await fetch(
      `${baseUrl}/api/civitai/campaigns/${primary.id}/complete`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ generateDebrief: true }),
      }
    );
    assert.equal(completeRes.status, 200);
    const completedData = (await completeRes.json()) as {
      campaign: {
        status: string;
        mvpSummary: { topPostId: number | null; topPostReactions: number } | null;
        debrief: { headline: string; takeaways: string[] } | null;
      };
    };
    assert.equal(completedData.campaign.status, 'ended_early');
    assert.equal(completedData.campaign.mvpSummary?.topPostId, 70102);
    assert.equal(completedData.campaign.mvpSummary?.topPostReactions, 90);
    assert.ok(completedData.campaign.debrief && completedData.campaign.debrief.takeaways.length > 0);

    // Confirm Primary slot is now free and campaign appears in archived Hall of Fame
    const afterArchiveRes = await fetch(`${baseUrl}/api/civitai/campaigns`);
    const afterArchive = (await afterArchiveRes.json()) as {
      activePrimary: unknown;
      archived: Array<{ id: number }>;
    };
    assert.equal(afterArchive.activePrimary, null);
    assert.ok(afterArchive.archived.some((a) => a.id === primary.id));
  });

  it('injects Civitai platform tactical playbook, domain rules, and strategy signals into Coach prompts', async () => {
    const playbookMod = await import('../src/server/services/civitai/campaigns/civitaiCampaignPlaybook.ts');
    const coachMod = await import('../src/server/services/civitai/campaigns/civitaiCampaignCoachService.ts');
    const serviceMod = await import('../src/server/services/civitai/campaigns/civitaiCampaignService.ts');

    // Verify each archetype & leaderboard category has distinct Civitai platform-specific mechanics
    assert.match(
      playbookMod
        .getArchetypeTacticalPlaybook('leaderboard_climb', 'leaderboard_rank', 'character', 'Character Creators')
        .join('\n'),
      /thumbs-up.*3x.*30-day Season/is
    );
    assert.match(
      playbookMod
        .getArchetypeTacticalPlaybook('leaderboard_climb', 'leaderboard_rank', 'writers', 'Guide Writers')
        .join('\n'),
      /article views, bookmarks/i
    );
    assert.match(
      playbookMod
        .getArchetypeTacticalPlaybook('leaderboard_climb', 'leaderboard_rank', 'images-overall', 'Master Generators')
        .join('\n'),
      /Master Generators.*5–8 standout frames/is
    );
    assert.match(
      playbookMod
        .getArchetypeTacticalPlaybook('leaderboard_climb', 'leaderboard_rank', 'creators-90d', 'Creators (90 Days)')
        .join('\n'),
      /90-day rolling window/i
    );
    assert.match(
      playbookMod.getArchetypeTacticalPlaybook('model_push', 'model_downloads').join('\n'),
      /ONE Model Showcase|Profile Showcase/i
    );
    assert.match(
      playbookMod.getArchetypeTacticalPlaybook('follower_sprint', 'followers_delta').join('\n'),
      /civitai\.com.*civitai\.red/i
    );
    assert.match(
      playbookMod.getArchetypeTacticalPlaybook('buzz_run', 'buzz_earned').join('\n'),
      /Blue Buzz.*Green Buzz.*Yellow Buzz.*Price Steps/is
    );
    assert.match(
      playbookMod.getArchetypeTacticalPlaybook('consistency_engagement', 'posts_published').join('\n'),
      /reaction splitting|WD-ViT/i
    );

    // Spy on LLM prompt messages for both Plan Draft and Coach Check-In
    const capturedPrompts: Array<{ system: string; user: string }> = [];
    const mockDeps = {
      statusFn: async () => ({
        online: true,
        baseUrl: 'http://127.0.0.1:1234',
        selectedModel: 'test-local-llm',
      }),
      completionFn: async (opts: { messages: Array<{ role: string; content: unknown }> }) => {
        const system = String(opts.messages.find((m) => m.role === 'system')?.content ?? '');
        const user = String(opts.messages.find((m) => m.role === 'user')?.content ?? '');
        capturedPrompts.push({ system, user });
        if (system.includes('Campaign plan')) {
          return {
            content: JSON.stringify({
              title: 'Buzz Remix Push',
              recommendedTargetValue: 1200,
              rationale: 'Pushes on-site Remix generations on top models.',
              scheduleNotes: 'Pin PG-13 cover on civitai.com and post Remix showcases Thu/Fri.',
              quests: [
                {
                  questType: 'publish_posts',
                  title: 'Publish 3 Remix-ready showcase posts',
                  description: 'Keep stacks to 5-8 frames with clean generation metadata.',
                  targetCount: 3,
                  actionTab: 'showcase',
                },
                {
                  questType: 'schedule_showcase_posts',
                  title: 'Queue 2 peak-day drops',
                  description: 'Space posts cleanly across the window.',
                  targetCount: 2,
                  actionTab: 'schedule',
                },
              ],
            }),
            modelUsed: 'test-local-llm',
          };
        }
        return {
          content: JSON.stringify({
            headline: 'Lock in Remix metadata for Buzz lift',
            summary: 'Momentum is building; focus on on-site generator visibility.',
            actions: [
              {
                title: 'Audit on-site generator settings',
                detail: 'Verify your top models have Remix metadata and PG-13 covers.',
                actionTab: 'stats',
              },
            ],
            proposedQuests: [],
          }),
          modelUsed: 'test-local-llm',
        };
      },
    };

    const plan = await coachMod.generateCampaignPlanDraft(
      {
        archetype: 'buzz_run',
        metricKind: 'buzz_earned',
        durationDays: 14,
        coachTone: 'tactical',
      },
      mockDeps
    );
    assert.equal(plan.usedFallback, false);
    assert.equal(capturedPrompts.length, 1);
    assert.match(capturedPrompts[0].system, /CIVITAI PLATFORM TACTICAL PLAYBOOK \(BUZZ_RUN/i);
    assert.match(capturedPrompts[0].system, /CIVITAI DOMAIN INTERPRETATION RULES/i);

    const buzzCampaign = serviceMod.createCampaign({
      slot: 'primary',
      title: 'Buzz Remix Push',
      archetype: 'buzz_run',
      metricKind: 'buzz_earned',
      durationDays: 14,
      targetValue: 1200,
    });

    const checkinResult = await coachMod.runCampaignCheckin(buzzCampaign.id, {
      coachTone: 'tactical',
      deps: mockDeps,
    });
    assert.equal(checkinResult.checkin.headline, 'Lock in Remix metadata for Buzz lift');
    assert.equal(capturedPrompts.length, 2);
    assert.match(capturedPrompts[1].system, /CIVITAI PLATFORM TACTICAL PLAYBOOK \(BUZZ_RUN/i);
    assert.match(capturedPrompts[1].system, /CIVITAI DOMAIN INTERPRETATION RULES/i);
    assert.match(capturedPrompts[1].system, /PACE DIRECTIVE/i);
    assert.ok(capturedPrompts[1].user.includes('triggeredStrategySignals'));
  });
});

