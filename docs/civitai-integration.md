# Civitai Integration

Couchy connects to both **`civitai.com`** and **`civitai.red`** using a hybrid of Civitai's public/authenticated REST APIs, **Civitai MCP** (`whoami`, `upload_image`, `create_post`, and `list_comments`), and Civitai's authenticated **tRPC** / multipart upload endpoints for model releases, editing, and articles. All API requests run server-side using your optional `CIVITAI_API_KEY` in `.env`—your key is never sent to the browser.

The Civitai integration allows you to track model performance over time. Currently, there is no way to download historical data for models, so tracking only begins once you have the integration enabled and models in you library uploaded to Civitai.

## The On / Off Switch (`Civitai Activity Notifications`)

You can toggle live Civitai engagement tracking globally at any time under **System &rarr; Civitai Activity Notifications** *(**On** by default)*:

- **When Turned On**:
  - Runs Couchy's **15-minute background sync** (plus on-demand refreshes when opening the Image Inspector or clicking **Refresh Stats** on a LoRA).
  - Shows the amber **Civitai Activity** indicator in the top Status Pill whenever shared posts receive new reactions or comments.
  - Displays the **Civitai Feedback** section inside the desktop Image Inspector (`Published` / `Draft` state, separated Heart vs. Emoji reactions, and collapsible image/post comments).
  - Displays creator attribution (`Uploaded by you` / `@creator`), download/Buzz stats, and collapsible model comments inside each Civitai-linked LoRA's **CivitAI Description** card.
- **When Turned Off**:
  - Pauses background model stats syncing and **hides all Civitai activity alerts, Inspector feedback breakdowns, LoRA engagement metrics, creator badges, and comment threads** across the UI.
  - Preserves your local library, static Civitai/Hugging Face descriptions, external Civitai page links, and manual linking tools without visual clutter.

## Metrics & Data Pulled from Civitai

| Surface | Sync Source | Metrics & Details Pulled |
|---|---|---|
| **Shared Posts & Images** *(Inspector & Gallery)* | Civitai REST (`/api/v1/images?postId=...`) & MCP `list_comments` (`image` / `post`) | - **Publish Status**: `Draft`, `Scheduled`, or `Published` + direct image/post links<br>- **Reaction Breakdown**: **Heart** count shown separately from **Emoji** reactions (**Like**, **Laugh**, **Cry**)<br>- **Comments**: Comment count + plain-text comment threads (author `@username`, timestamp, pinned status, reaction/heart count, reply depth, and matched local stack image)<br>- **Unseen Delta**: Compares live totals against your last-seen counts to flag genuinely new activity |
| **LoRA Models & Creator Uploads** *(LoRA Detail Page & Model Stats)* | Civitai REST (`/api/v1/models`, `/api/v1/model-versions/...`), authenticated tRPC (`model.getAll` / `model.getById`), & MCP `whoami` + `list_comments` (`model`) | - **Creator Attribution**: Author `@username` and automatic **`Uploaded by you`** highlight when matching your Civitai account<br>- **Model Totals**: **Downloads**, **Thumbs Up**, **Thumbs Down** *(shown when > 0)*, **Collections** & **On-Site Generations** *(enriched via authenticated tRPC)*, **Comments**, and **Total Buzz Tipped**<br>- **Matched Version Stats**: Version name, version downloads, version thumbs up, and version index (`1 of N`)<br>- **Model Comments**: Collapsible plain-text comment thread with author, timestamp, pinned badge, and reaction counts |
| **Creator Telemetry & Analytics** *(Growth & Insights)* | Authenticated tRPC (`buzz.getDailyBuzzCompensation`, `buzz.getEarnPotential`, `buzz.getTransactionsReport`, `creatorJourney.getMine`) & optional `/api/v1/creator/engagement` | - **Buzz & Reach**: Daily per-model/version **Generation Compensation** (backfilled 2 prior months on first sync), daily yellow Buzz gained/spent buckets, rolling 30d **Creator Score**, and 30d generator/job totals *(when exposed by Civitai)*<br>- **Engagement Views**: Optional image view counts & engagement rates when your account is enrolled in Civitai's Creator Engagement API *(automatically backs off if rollout-gated with HTTP 404)* |

## Sharing, Publishing & Scheduling from the Image Inspector

- Click the **Share to Civitai** button next to **Reject** in the Inspector top header bar to open the Share Modal (pre-filled with editable title, primary Civitai `modelVersionId` auto-picked from linked LoRAs/Base Model, target domain **`civitai.com`** vs **`civitai.red`**, tags, and prompt description, plus a preview of embedded resource filenames).
- **Single Image, Entire Stack, or Custom Set (Cross-Stack)**: Share **This Image**, pick frames from the **Entire Stack**, or switch to **Custom Set** (up to 20 images) to browse a mini-gallery with character/favorites/search filters, drill into any stack to pick one or multiple frames and return to the gallery, and review or reorder your **Selected Set** (`#1 Cover` first) apart from the gallery.
- **Edit Existing Posts (Draft, Scheduled, or Published)**: Click **Edit Post** from the Inspector's Civitai Post / Feedback card, from the **Schedule** calendar side panel, or via the smart banner if you click **Share** on an image that already belongs to a Draft or Scheduled post. Edit the post's title, description, and tags (`post.addTag` / `post.removeTag`), append additional local gallery photos up to Civitai's 20-image cap (`post.addImage`), remove remote photos from the post (`image.delete` — local files remain untouched), and reorder all photos (`post.reorderImages`, `#1 Cover` first) without disturbing the scheduled publish time.
- **Save Draft, Publish Now, or Schedule**: Requires `CIVITAI_API_KEY` in `.env` and uploads deterministically from Couchy's backend (`initialize` &rarr; `whoami` &rarr; `upload_image` &rarr; `create_post`, with **zero Local LLM involvement**). Choose **Save Draft** (default), **Publish Now**, or **Schedule** (pick a future date/time in your local timezone—Couchy uploads the post and finalizes the publish/schedule state via Civitai's authenticated `post.update` endpoint, falling back cleanly to a saved draft if Civitai rejects direct publish/schedule). You can also publish, schedule, or reschedule existing drafts directly from the **Civitai Feedback** section in the Inspector.
- **Share Button State Colors & Gallery Filters**: Shifts automatically between **Neutral** (unshared), **Sky Blue** (`Draft`), **Violet** (`Scheduled`), **Emerald Green** (`Published`), and **Amber/Gold** (new unseen likes/reactions or comments), clearing the unseen highlight after you inspect the image. The Gallery filter bar includes a dedicated **Scheduled** Civitai status filter alongside `Draft` and `Published`.
- **Smart Opt-In Eligibility Gates**: All linked characters (**both confirmed and suggested**, including multi-character images) must have **Share on CivitAI** turned **On**; 0-character images require **Share 0-Character Images (Civitai)** enabled in **System** (`Off` by default); and the file on disk must natively contain generation metadata (inline Krea 2 + `4x` ESRGAN PNGs qualify, while standalone upscaled PNGs without generation nodes are blocked). When a character's linked LoRA goes live on Civitai—or is already published on Civitai when added—Couchy automatically enables **Share on CivitAI** for that character while always respecting an explicit manual **Off** override.
- **PNG-First with Multi-Resource Metadata & JPEG + EXIF Fallback**: On upload, Couchy keeps your file on disk untouched and injects an in-memory `parameters` block (`Civitai resources` + `Hashes` + `Lora hashes`) alongside original ComfyUI chunks so Civitai attaches **all** LoRAs (with weights) and the Base Model without appending model/sampler stats to your prompt text. If Civitai rejects PNG payload size (`HTTP 413`), the modal offers a one-click **Retry as High-Quality JPEG + EXIF Metadata** fallback with the same embedded parameters.
- **Manual Downloads (`Insert Civitai Metadata on Export`)**: If you prefer downloading images or **`ZIP`** batches to upload manually, toggle **Insert Civitai Metadata on Export** in **System** *(**Off** by default)* to inject that same `parameters` block in-memory into exported PNGs (or EXIF `UserComment` on JPEG/WebP) without touching your original files on disk.

## Automatic Matching & Manual LoRA Linking

- **15-Minute Creator Auto-Match**: When `CIVITAI_API_KEY` is configured and **Civitai Activity Notifications** is **On**, Couchy resolves your Civitai handle via `whoami`, scans your published models, and matches unlinked local LoRAs by **SHA-256 / AutoV2** file hashes—automatically linking Civitai URLs, model/version IDs, descriptions, non-destructive trigger words, and connected **Character** profiles.
- **Manual Linking Fallback (`Link Civitai` / `Change Link`)**: If a local LoRA was re-saved or quantized and its file hash differs from Civitai, open the LoRA's **CivitAI Description** card and click **Link Civitai** to either:
  1. **Paste URL / Version ID**: Enter any `civitai.com` or `civitai.red` model URL, download link, or numeric Version ID.
  2. **My Civitai Uploads**: Browse your authenticated Civitai uploads list and bind the matching version in one click.

## Civitai Workspace Tab (Profile Rail, Model Upload, Schedule, Model Stats, Growth, Insights & Articles)

When `CIVITAI_API_KEY` is configured in `.env`, a dedicated **Civitai** workspace tab appears in the top navigation bar with a narrow sticky **Creator Profile** rail on the left and a six-tab workspace (**Model Upload**, **Schedule**, **Model Stats**, **Growth**, **Insights**, **Articles**) on the right (remembering your last-used tab while defaulting to **Model Upload**):

### Left Rail: Creator Profile
Displays your connected Civitai account summary—compact cover banner, avatar, bio, social links, and **Refresh / Profile / Account** actions—ordered with:
1. **Creator Totals First**: Models, followers, following, downloads, reactions, generations, Buzz tipped, and Couchy local sync counts.
2. **Badges (5 Newest + Expand)**: Sorted newest-first with the 5 most recent shown by default and an inline **Show all / Show fewer** toggle.
3. **Leaderboard (Top 5 + Expand)**: Shows your top 5 leaderboard positions with an inline **Show all / Show fewer** toggle.

### Tab 1: Model Upload (`Model Uploader & Releases`)
Manage your own LoRA releases from a single unified workspace (`Upload LoRA` and `Drafts & Scheduled` sub-tabs). Third-party Civitai LoRAs downloaded from other creators are automatically excluded from the local LoRA picker.

- **Upload Destination (`New Model` | `Add Version` | `Edit Existing`)**:
  - **New Model**: Choose an unuploaded local LoRA (auto-prefilled with linked character details, base model, and trigger words), fill out model metadata, tags, content flags, licensing, and version settings, optionally attach up to 20 ordered sample images from the linked character's gallery with a rich-text **Post** editor (headings, formatting, lists, alignment, links, colors, and code blocks), and choose **Save Draft**, **Schedule Release**, or **Publish Now**. Runs a live 5-step pipeline (`model` &rarr; `version` &rarr; multipart `.safetensors` upload &rarr; sample images &amp; scan check &rarr; finalize) with resumable retry on error without duplicating remote drafts.
  - **Add Version**: Upload a new local `.safetensors` version and sample post onto one of your existing Civitai models.
  - **Edit Existing**: Pick any of your **Draft**, **Scheduled**, or **Published** Civitai models and versions (or click **Edit** on a card in **Drafts & Scheduled**) to load its live metadata and attached showcase post into the same workspace. Update model details, version metadata, and rich-text **Post** title/content, and optionally **append new local gallery sample images** to the showcase post (picking from the linked character or any character gallery). Saving preserves the model's current publish status; destructive actions (deleting models or posts, swapping `.safetensors` files, or removing/reordering existing images) remain restricted with direct **Open on Civitai** links.
- **Drafts & Scheduled**: Lists your Draft models, Scheduled models, and Published models with Draft/Scheduled versions—offering inline **Edit**, **Schedule / Reschedule**, **Publish Now**, and direct Civitai Wizard links.

### Tab 2: Schedule (Unified Release & Post Calendar)
View and manage all upcoming **Scheduled** models, versions, and image posts alongside drafts in one chronological schedule view—supporting inline **Edit**, **Reschedule**, and **Publish Now** actions.

### Tab 3: Model Stats (Full-Width Chart & 6×2 Model Grid)
- **Top Panel (Selected Model Stats & D/W/M/Y Trends)**: Displays model metadata (including Base Model), separated **Downloads**, **Model Thumbs Up / Down**, **Photo Reactions** (aggregated across linked published posts and kept distinct from model thumbs-up), **Collections**, **Comments** (model vs. post separated), **Generations / Buzz Tipped**, and a full-width **D / W / M / Y** trend chart (**Growth (+)** and **Total** toggles) backed by local SQLite snapshots (`civitai_model_metric_snapshots`). Includes quick **Prev / Next** stepping and **Sync Stats**.
- **Uploaded Models Grid (6×2 + Vertical Scroll)**: Directly below the chart, browse **all models uploaded to your Civitai account** (both character-linked and standalone) in a 6-column, 2-row grid with vertical overflow scrolling and inline search filtering.

### Tab 4: Growth (Creator Growth, Leaderboard History & Release Drop Overlays)
Analyze how each model release affects your overall Civitai account performance over **D / W / M / Y** windows in either **Growth (+)** or **Total** mode:

- **Tracked Account Metrics**: Toggleable KPI cards and chart chips for **Leaderboard Placement** (inverted rank axis with `#1` at the top, board selector across both `civitai.com` and `civitai.red`, and clean gaps on unranked days), **Followers**, **Downloads**, **Generations**, and **Total Models**—backed by local deduplicated SQLite snapshots (`civitai_creator_metric_snapshots` and `civitai_leaderboard_snapshots`).
- **Model Release Drop Markers**: Vertical dashed markers pinpoint when each model published on Civitai; hover to inspect the drop or click any marker to toggle its download overlay.
- **Overlay Model Downloads (Up to 3)**: Overlay up to 3 models' individual download curves directly onto the overarching chart using the searchable picker below the graph to compare launches side by side.

### Tab 5: Insights (Analytics Digest, Stats for Nerds & Local LLM Briefs)
Combines a deterministic local analytics engine (computed purely from your SQLite snapshots with zero LLM involvement) with an optional, on-demand **Local LLM Performance Brief** card:

- **Timeframe & Model Scope**: Switch between **`7d`**, **`30d`**, **`90d`**, and **`1y`** windows, and optionally filter the entire digest and AI brief down to a **single LoRA model** (or view **All Models**).
- **Portfolio & Reach KPI Strip**: Summarizes **Account Downloads** (with window delta), **30d Generators** *(shows `—` when Civitai omits generator summary counters despite active Buzz comp)*, **Gen Comp** (Buzz earned from paid on-site generations in the window), **Creator Score** (with delta), and **On-Site Gens** (with delta).
- **Model Stickiness & Conversion Ratios**: Sortable per-model table with expandable per-version rows showing total downloads, window delta, downloads/day velocity, **Like %** (thumbs-up rate), **Collect %** (tRPC-enriched collect rate), **Gen/DL** (on-site generation multiple), and **Buzz** earned in the selected window.
- **Post Resonance, Visual Tag Lift & Format Breakdown**:
  - **Top / Bottom Posts**: Ranked by **reactions per image** (normalizing multi-image stacks fairly against single images) with `civitai.com` vs. `civitai.red` badges, **Showcase** vs. **Standalone** badges, and view engagement rate when active.
  - **Visual Tag Correlations**: Correlates Couchy's local **WD-ViT visual image tags** (auto-detected from image pixels—not captions) against average reactions per image and baseline multiples across posts.
  - **Format & Timing Breakdown**: Compares `civitai.com` vs. `civitai.red`, multi-image stacks vs. single images, Model Showcases vs. Standalone posts, and day-of-week averages.
  - **48h Photo-to-Model Download Lift**: Measures whether posting linked photos lifted a model's 48h download velocity over its prior baseline, automatically excluding models inside their first 7 days of launch so natural "Newest" feed decay does not skew lift averages.
- **Raw Analytics Digest JSON**: Collapsible inspector at the bottom showing the exact compact JSON digest (with estimated token count and one-click **Copy JSON**) for external inspection or custom workflows.
- **On-Demand Local LLM Performance Briefs**:
  - Runs only when you click **Analyze with Local LLM** (never in the background) using your configured Local LLM endpoint in **System &rarr; Local LLM**.
  - Choose an analysis lens—**Overall**, **Models**, **Posts & Tags**, or **Buzz & Reach**—plus an optional custom question. Before calling the LLM, Couchy deterministically evaluates conditional **Civitai growth strategy signals** (40K Creator Program gate, leaderboard thumbs-up weighting, peer on-site/Remix conversion gaps, `.com` vs. `.red` dual-domain funneling, showcase reaction splitting, release pacing, and version-update opportunities) and passes only the signals that actually fired for that lens alongside exact digest metrics.
  - Outputs a structured card with a **Headline**, **Executive Summary**, **Key Findings** (with evidence & sentiment), **Recommended Next Moves** (ranked High / Medium / Low), and **Data Caveats**—automatically persisted to local SQLite (`civitai_analytics_briefs`) with a **Saved Brief History** switcher and inline **Follow-Up Q&A** scoped to that brief's frozen digest.

### Tab 6: Articles (Visual Card Gallery & Editor)
Browse, draft, and edit Civitai articles directly from Couchy using the same rich-text editor:

- **Card Gallery Default View**: Opens to a visual card grid of your Civitai articles displaying each article's featured cover image, **All / Draft / Published** status filters, live engagement stats (**Views**, **Reactions**, **Comments**, **Saves**, and **Buzz Tipped**), inline **Edit** and external **Civitai** actions, and a **New Article** button in the header (with an **All Articles** button to return to the gallery when editing).
- **Rich Formatting & Inline Gallery Images**: Format articles with headings (`H1`–`H3`), bold/italic/underline/strikethrough, text colors, lists, blockquotes, code blocks, alignment, links, and an **Insert Gallery Image** toolbar button that uploads a chosen Couchy gallery photo to Civitai's CDN and inserts it directly into the article body.
- **Lossless Civitai Media, Widget & Attachment Preservation**: When editing an existing article, Couchy renders Civitai's embedded images (including custom media blocks, `<figure>` captions, and bare image UUIDs) directly inside the editor and preserves custom Civitai widgets, tables, embeds, file attachments, and original publish dates untouched on save—with an automatic warning if a preserved block is accidentally deleted before saving.
- **Cover Image Picker**: Select an optional cover image directly from your Couchy gallery (with optional character filtering) or keep an article's existing Civitai cover when editing.
- **Draft-First Workflow**: New articles default to **Save Draft** (with optional **Publish on Civitai** and direct **Open Article** / **Edit on Civitai** links) so you can preview or add Civitai-specific widgets—such as Model embeds or Image Carousels—on Civitai before publishing.

## Privacy & Safety Guardrails

- **Explicit User-Initiated Publishing**: Inspector sharing defaults to **Save Draft** and only publishes or schedules a post when you explicitly choose **Publish Now** or **Schedule** (with automatic fallback to a saved draft if Civitai rejects the publish step). Couchy never auto-publishes in the background or replies to comments.
- **Non-Destructive Model & Article Management**: **Model Uploader & Releases** and **Articles** only perform explicit user-initiated uploads, metadata/content edits, additive image uploads, and draft/publish/schedule actions. Couchy never deletes models, versions, posts, articles, or images, and never overwrites uploaded weight files—directing you to Civitai for those actions.
- **Respectful Sharing Controls**: Unlinked characters and **Share 0-Character Images (Civitai)** in **System** default to **Off**; characters whose LoRAs are live on Civitai auto-enable sharing unless you manually toggle **Share on CivitAI** **Off**, which Couchy always respects.
- **Public vs. Keyed Features**: Public REST lookups (linking by public URL/Version ID and refreshing public model stats) work without an API key; private uploads/scheduling, MCP comment threads, `whoami`, the **Civitai** workspace tab (uploader, editing, articles, drafts, and performance tracking), and **My Civitai Uploads** require `CIVITAI_API_KEY`.
