'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  SKILLS,
  STYLES,
  MAIN_STYLES,
  VOICES,
  findStyle,
  getSkillContent,
  buildSetupPrompt,
  buildPrompt,
} = require('../../electron/worker/templates');

// ---------------------------------------------------------------------------
// v0.2 styles
// ---------------------------------------------------------------------------

test('STYLES matches CONTRACT-V2 exactly: 15 styles, fixed order', () => {
  assert.deepEqual(STYLES, [
    { slug: 'sketch-explainer', name: 'Sketch Explainer' },
    { slug: 'sticky-notes', name: 'Sticky Notes' },
    { slug: 'kinetic-typography', name: 'Kinetic Typography' },
    { slug: 'countdown-top10', name: 'Countdown Top 10' },
    { slug: 'motion-graphics', name: 'Motion Graphics' },
    { slug: 'data-chart', name: 'Data Chart Story' },
    { slug: 'timeline-history', name: 'Timeline History' },
    { slug: 'map-animation', name: 'Map Animation' },
    { slug: 'ai-image-story', name: 'AI Image Story' },
    { slug: 'editorial-collage', name: 'Editorial Collage' },
    { slug: 'comic-story', name: 'Comic Story' },
    { slug: 'stock-image', name: 'Stock Image' },
    { slug: 'stock-footage', name: 'Stock Footage' },
    { slug: 'youtube-clip', name: 'YouTube Clip' },
    { slug: 'saas-promo', name: 'Product Promo' },
  ]);
});

test('MAIN_STYLES is the lazy-setup trio, all real style slugs', () => {
  assert.deepEqual(MAIN_STYLES, ['sketch-explainer', 'sticky-notes', 'kinetic-typography']);
  const slugs = new Set(STYLES.map((s) => s.slug));
  for (const slug of MAIN_STYLES) assert.ok(slugs.has(slug), `${slug} must be a style`);
});

test('every style has bundled skill content', () => {
  for (const s of STYLES) {
    const content = getSkillContent(s.slug);
    assert.equal(typeof content, 'string', `${s.slug} should have bundled content`);
    assert.ok(content.length > 1000, `${s.slug} content should be substantial`);
  }
  assert.equal(getSkillContent('not-a-style'), null);
  assert.equal(findStyle('map-animation').name, 'Map Animation');
  assert.equal(findStyle('nope'), null);
});

test('buildSetupPrompt embeds the full content and the SKILL_READY marker', () => {
  const style = STYLES.find((s) => s.slug === 'sketch-explainer');
  const p = buildSetupPrompt(style);
  assert.ok(p.includes('Muzeel'));
  assert.ok(p.includes('Sketch Explainer'));
  assert.ok(p.includes(getSkillContent('sketch-explainer')), 'full skill content must be embedded');
  assert.ok(p.includes('SKILL_READY sketch-explainer'));
  assert.match(p, /exactly one line: SKILL_READY sketch-explainer/);
  // The marker appears exactly once in the prompt, so the worker's
  // occurrence counting against the echoed prompt works.
  assert.equal(p.split('SKILL_READY sketch-explainer').length - 1, 1);
});

test('buildSetupPrompt also accepts a bare slug', () => {
  const p = buildSetupPrompt('sticky-notes');
  assert.ok(p.includes('Sticky Notes'));
  assert.ok(p.includes('SKILL_READY sticky-notes'));
  assert.ok(p.includes(getSkillContent('sticky-notes')));
});

// ---------------------------------------------------------------------------
// buildPrompt v5 — NAME-BASED prompts: the styles live in the account as
// SAVED skills, so job prompts reference them by name + slug and embed NO
// style-guide content. Production lines carry format / duration / voice.
// SPEED RULES + SFX RULE kept; VIDEO_READY end protocol; NO
// SKILL_NOT_FOUND anywhere.
// ---------------------------------------------------------------------------

// A long verbatim sentence that exists ONLY inside the kinetic-typography
// style guide — if any of it shows up in a job prompt, guide body text
// leaked into the prompt.
const GUIDE_SENTINEL = 'cut the script into short slam phrases, generate the voiceover, '
  + 'land every word on screen at the exact moment it is spoken';

function assertNoGuideBody(p, slug) {
  const content = getSkillContent(slug);
  assert.ok(!p.includes(content), `${slug}: full guide must NOT be embedded`);
  assert.ok(!p.includes(content.slice(500, 700)), `${slug}: no slice of the guide body may appear`);
  assert.ok(!p.includes('--- STYLE GUIDE'), 'no STYLE GUIDE sections in v5 prompts');
}

const v5TitleJob = {
  styles: ['kinetic-typography'],
  mode: 'title',
  title: 'Your First Video Will Be Bad',
  idea: 'A motivational push: post the bad first video anyway, consistency wins.',
  voice: 'Helio — Gentle Male',
};

test('v5 single-style prompt: saved skill referenced by name, production lines, no guide body', () => {
  const p = buildPrompt(v5TitleJob);
  assert.match(p, /saved skill/i);
  assert.ok(p.includes('"Kinetic Typography" (style slug: kinetic-typography)'));
  assert.ok(p.includes('Your First Video Will Be Bad'));
  assert.ok(p.includes('post the bad first video anyway'));
  assert.match(p, /write the complete script yourself/i);
  // Production lines (defaults: 9:16 vertical, 30 seconds)
  assert.ok(p.includes('Format: 9:16 vertical'));
  assert.ok(p.includes('Target duration: about 30 seconds'));
  assert.ok(p.includes('Voice: Helio — Gentle Male'));
  // Speed rules + SFX rule
  assert.match(p, /SPEED RULES/);
  assert.match(p, /do NOT browse/i);
  assert.match(p, /do NOT ask me any questions/i);
  assert.match(p, /do NOT write plans/i);
  assert.match(p, /video-generation tool/);
  assert.match(p, /MANDATORY: split the work across as many parallel agents \/ sub-tasks/i);
  assert.match(p, /PACING — the video must be fast-paced/i);
  assert.match(p, /never hold a single visual for more than about 3 seconds/i);
  assert.match(p, /start immediately/i);
  assert.match(p, /never synthesize or generate your own SFX/i);
  assert.match(p, /Pixabay Sound Effects/);
  // No guide body anywhere — and the prompt stays small because of it.
  assert.ok(!p.includes(GUIDE_SENTINEL), 'guide-only sentence must not appear');
  assertNoGuideBody(p, 'kinetic-typography');
  assert.ok(p.length < getSkillContent('kinetic-typography').length, 'prompt must be far smaller than the guide it replaces');
  // End protocol
  assert.match(p, /attached \.mp4 file/);
  const lastLine = p.trim().split('\n').pop();
  assert.ok(lastLine.includes('VIDEO_READY'), `last line was: ${lastLine}`);
  assert.match(lastLine, /exactly one line/);
  assert.ok(!p.includes('SKILL_NOT_FOUND'), 'SKILL_NOT_FOUND must not appear in v5 prompts');
});

test('v5 title prompt without an idea still works', () => {
  const p = buildPrompt({ styles: ['data-chart'], mode: 'title', title: 'Coffee vs Tea', voice: 'Default voice' });
  assert.ok(p.includes('"Data Chart Story" (style slug: data-chart)'));
  assert.ok(p.includes('Coffee vs Tea'));
  assert.match(p, /write the complete script yourself/i);
  assertNoGuideBody(p, 'data-chart');
  assert.ok(!p.includes('SKILL_NOT_FOUND'));
});

test('v5 script prompt: pasted script is used verbatim (user content, not a guide)', () => {
  const script = 'Open on a quiet street. The robot waves at the camera.';
  const p = buildPrompt({ styles: ['ai-image-story'], mode: 'script', script, voice: 'Default voice' });
  assert.ok(p.includes('"AI Image Story" (style slug: ai-image-story)'));
  assert.ok(p.includes(script));
  assert.match(p, /exactly as written/i);
  assert.doesNotMatch(p, /write the complete script yourself/i);
  assertNoGuideBody(p, 'ai-image-story');
  assert.ok(!p.includes('SKILL_NOT_FOUND'));
});

test('v5 mixture prompt: 2 saved skills listed by name, blended scene by scene', () => {
  const p = buildPrompt({
    styles: ['kinetic-typography', 'data-chart'],
    mode: 'title',
    title: 'How GTA 6 Boosts the Economy',
    voice: 'Helio — Gentle Male',
  });
  assert.match(p, /saved skills/i);
  assert.match(p, /MIXTURE of these styles/);
  assert.ok(p.includes('"Kinetic Typography" (style slug: kinetic-typography)'));
  assert.ok(p.includes('"Data Chart Story" (style slug: data-chart)'));
  assert.match(p, /scene by scene/i);
  assert.match(p, /ONE coherent video with ONE voiceover/);
  assert.match(p, /SPEED RULES/);
  assert.ok(p.includes('VIDEO_READY'));
  assertNoGuideBody(p, 'kinetic-typography');
  assertNoGuideBody(p, 'data-chart');
  assert.ok(!p.includes('SKILL_NOT_FOUND'), 'SKILL_NOT_FOUND must not appear in mixture prompts');
});

test('v5 mixture prompt: deduped, no cap — 5 styles all listed by name, still no guide body', () => {
  const slugs = ['kinetic-typography', 'motion-graphics', 'data-chart', 'data-chart', 'comic-story', 'map-animation'];
  const p = buildPrompt({ styles: slugs, mode: 'title', title: 'Five Ways', voice: 'Helio — Gentle Male' });
  assert.match(p, /MIXTURE of these styles/);
  for (const s of STYLES.filter((x) => slugs.includes(x.slug))) {
    assert.ok(p.includes(`"${s.name}" (style slug: ${s.slug})`), `${s.slug} must be listed by name + slug`);
    assertNoGuideBody(p, s.slug);
  }
  assert.equal(p.split('(style slug: data-chart)').length - 1, 1, 'duplicates are deduped');
  assert.ok(!p.includes('SKILL_NOT_FOUND'));
});

test('v5: a lone styleSlug also produces a name-based v5 prompt', () => {
  const p = buildPrompt({ styleSlug: 'sticky-notes', mode: 'title', title: 'Study Tips', voice: 'Default voice' });
  assert.ok(p.includes('"Sticky Notes" (style slug: sticky-notes)'));
  assert.match(p, /saved skill/i);
  assert.match(p, /SPEED RULES/);
  assertNoGuideBody(p, 'sticky-notes');
  assert.ok(!p.includes('SKILL_NOT_FOUND'));
});

test('v5: every style is referenced by name + slug, with no guide body', () => {
  for (const s of STYLES) {
    const p = buildPrompt({ styles: [s.slug], mode: 'title', title: 'Test Topic', voice: 'Default voice' });
    assert.ok(p.includes(`"${s.name}" (style slug: ${s.slug})`), `${s.slug} prompt should reference ${s.name} by name + slug`);
    assertNoGuideBody(p, s.slug);
    assert.ok(!p.includes('SKILL_NOT_FOUND'), `${s.slug} prompt must not contain SKILL_NOT_FOUND`);
  }
});

test('v5 production lines: every format value maps to its line; unknown/missing defaults to 9:16', () => {
  const base = { styles: ['sketch-explainer'], mode: 'title', title: 'T', voice: 'Helio — Gentle Male' };
  assert.ok(buildPrompt({ ...base, format: '9:16' }).includes('Format: 9:16 vertical'));
  assert.ok(buildPrompt({ ...base, format: '16:9' }).includes('Format: 16:9 widescreen'));
  assert.ok(buildPrompt({ ...base, format: '1:1' }).includes('Format: 1:1 square'));
  assert.ok(buildPrompt({ ...base }).includes('Format: 9:16 vertical'), 'missing format defaults to 9:16 vertical');
  assert.ok(buildPrompt({ ...base, format: '4:5' }).includes('Format: 9:16 vertical'), 'unknown format defaults to 9:16 vertical');
});

test('v5 production lines: custom durationLabel is used; missing defaults to 30 seconds', () => {
  const base = { styles: ['sketch-explainer'], mode: 'title', title: 'T', voice: 'Helio — Gentle Male' };
  assert.ok(buildPrompt({ ...base, durationLabel: '7 minutes' }).includes('Target duration: about 7 minutes'));
  assert.ok(buildPrompt({ ...base, durationLabel: '2 minutes' }).includes('Target duration: about 2 minutes'));
  assert.ok(buildPrompt({ ...base }).includes('Target duration: about 30 seconds'));
});

// ---------------------------------------------------------------------------
// v0.1 legacy behaviour (current main process still uses it)
// ---------------------------------------------------------------------------

test('SKILLS matches the UI contract exactly', () => {
  assert.deepEqual(
    SKILLS.map(({ id, name, skillName, art }) => ({ id, name, skillName, art })),
    [
      { id: 'sketch', name: 'Sketch Explainer', skillName: 'sketch_explainer_video', art: 'a' },
      { id: 'sticky', name: 'Sticky Notes', skillName: 'sticky_notes_video', art: 'b' },
      { id: 'stockimg', name: 'Stock Images', skillName: 'stock_image_video', art: 'c' },
      { id: 'stockvid', name: 'Stock Footage', skillName: 'stock_video_video', art: 'd' },
      { id: 'promo', name: 'SaaS Promo', skillName: 'saas_promo_video', art: 'e' },
    ]
  );
  for (const s of SKILLS) assert.ok(s.desc && s.desc.length > 0, `${s.id} needs a desc`);
});

const baseJob = {
  theme: 'sketch', inputType: 'title', text: 'Why Banks Freeze Accounts',
  format: '9:16', length: '60s', voice: 'Helio — Calm Male',
};

test('title prompt: names the skill, Muse writes the script', () => {
  const p = buildPrompt(baseJob);
  assert.ok(p.includes('sketch_explainer_video'));
  assert.ok(p.includes('Sketch Explainer'));
  assert.ok(p.includes('Why Banks Freeze Accounts'));
  assert.match(p, /write the complete script yourself/i);
  assert.ok(p.includes('9:16'));
  assert.ok(p.includes('60s'));
  assert.ok(p.includes('Helio — Calm Male'));
  assert.match(p, /attached \.mp4 file/);
});

test('script prompt: pasted script is used exactly', () => {
  const script = 'Imagine your card stops working. No warning at all.';
  const p = buildPrompt({ ...baseJob, inputType: 'script', text: script });
  assert.ok(p.includes(script));
  assert.match(p, /exactly as written/i);
  assert.doesNotMatch(p, /write the complete script yourself/i);
});

test('prompt ends with the VIDEO_READY marker instruction', () => {
  const p = buildPrompt(baseJob);
  const lastLine = p.trim().split('\n').pop();
  assert.ok(lastLine.includes('VIDEO_READY'), `last line was: ${lastLine}`);
  assert.match(lastLine, /exactly one line/);
});

test('legacy prompt no longer uses the removed SKILL_NOT_FOUND protocol', () => {
  const p = buildPrompt(baseJob);
  assert.ok(!p.includes('SKILL_NOT_FOUND'));
});

test('each theme resolves to its own skill', () => {
  for (const s of SKILLS) {
    const p = buildPrompt({ ...baseJob, theme: s.id });
    assert.ok(p.includes(s.skillName), `${s.id} prompt should name ${s.skillName}`);
  }
});

// ---------------------------------------------------------------------------
// v0.4 — setup SAVE instruction, uncapped mixtures, AUTO mode, SFX rule,
// VOICES library.
// ---------------------------------------------------------------------------

test('v4 setup prompt: SAVE the style as a permanent skill, then the marker', () => {
  const style = STYLES.find((s) => s.slug === 'data-chart');
  const p = buildSetupPrompt(style);
  assert.match(p, /permanent skill/i, 'must tell Muse to save the style as a permanent skill');
  assert.match(p, /memory\/skills/, 'must name the account memory/skills as the save location');
  assert.match(p, /under the name "Data Chart Story"/, 'must save it under the style name');
  assert.match(p, /any future chat can use it/i, 'must explain future chats can use it without re-teaching');
  assert.ok(p.includes(getSkillContent('data-chart')), 'full skill content still embedded');
  assert.equal(p.split('SKILL_READY data-chart').length - 1, 1, 'marker still appears exactly once');
});

test('v5 auto prompt: catalog of all 15 names + slugs only, Muse chooses the saved style(s) itself', () => {
  const p = buildPrompt({
    auto: true,
    styles: [],
    mode: 'title',
    title: 'Why the Ocean Glows at Night',
    idea: 'Bioluminescence explained simply',
    voice: 'Aria — Warm Female',
  });
  // The catalog lists every style by name + slug — and nothing more of them.
  for (const s of STYLES) {
    assert.ok(p.includes(`"${s.name}" (style slug: ${s.slug})`), `${s.slug} must be in the auto catalog`);
    assertNoGuideBody(p, s.slug);
  }
  assert.ok(!p.includes(GUIDE_SENTINEL), 'guide-only sentence must not appear in auto prompts');
  assert.match(p, /saved as skills in this account/i);
  assert.match(p, /YOU choose the style/);
  assert.match(p, /actively consider BLENDING two or three saved skills/i, 'Muse may pick multiple styles');
  assert.match(p, /do not ask me which style/i, 'Muse must not ask which style to use');
  assert.match(p, /do not announce your choice/i, 'Muse must not announce the choice');
  assert.ok(p.includes('Why the Ocean Glows at Night'));
  assert.ok(p.includes('Bioluminescence explained simply'));
  // Production lines
  assert.ok(p.includes('Format: 9:16 vertical'));
  assert.ok(p.includes('Target duration: about 30 seconds'));
  assert.ok(p.includes('Voice: Aria — Warm Female'), 'voice line uses the voice display name');
  assert.match(p, /SPEED RULES/);
  const lastLine = p.trim().split('\n').pop();
  assert.ok(lastLine.includes('VIDEO_READY'), `last line was: ${lastLine}`);
  assert.ok(!p.includes('SKILL_NOT_FOUND'));
});

test('v5 auto prompt in script mode: script used verbatim, catalog still names-only', () => {
  const script = 'Some nights, the sea itself lights up.';
  const p = buildPrompt({ auto: true, styles: [], mode: 'script', script, voice: 'Helio — Gentle Male' });
  assert.ok(p.includes(script));
  assert.match(p, /exactly as written/i);
  for (const s of STYLES) {
    assert.ok(p.includes(`"${s.name}" (style slug: ${s.slug})`), `${s.slug} must be in the auto catalog`);
    assertNoGuideBody(p, s.slug);
  }
  assert.match(p, /YOU choose the style/);
});

test('v5 SFX rule: present in manual and auto job prompts', () => {
  const manual = buildPrompt(v5TitleJob);
  assert.match(manual, /never synthesize or generate your own SFX/i);
  assert.match(manual, /Pixabay Sound Effects/);
  assert.match(manual, /Mixkit/);
  assert.match(manual, /freesound\.org/);
  assert.match(manual, /license-free sound effects/i);
  const auto = buildPrompt({ auto: true, styles: [], mode: 'title', title: 'T', voice: 'Helio — Gentle Male' });
  assert.match(auto, /never synthesize or generate your own SFX/i);
  assert.match(auto, /Pixabay Sound Effects/);
});

test('v4 VOICES: the 12-voice Muse library with ids, display names and descs', () => {
  assert.equal(VOICES.length, 12);
  assert.deepEqual(VOICES.map((v) => v.id), [
    'helio', 'aria', 'melody', 'magnus', 'isabella', 'casper',
    'atlas', 'marisol', 'miles', 'lumi', 'ronan', 'paloma',
  ]);
  assert.deepEqual(VOICES.map((v) => v.name), [
    'Helio — Gentle Male',
    'Aria — Warm Female',
    'Melody — Dynamic Sparkler',
    'Magnus — Deep British Male',
    'Isabella — Soothing British Female',
    'Casper — Storyteller Male',
    'Atlas — Enthusiastic British Male',
    'Marisol — Bright Female',
    'Miles — Smooth Male',
    'Lumi — Bubbly Female',
    'Ronan — Casual Male',
    'Paloma — Light British Female',
  ]);
  for (const v of VOICES) {
    assert.ok(v.desc && v.desc.length > 0, `${v.id} needs a desc`);
  }
  assert.equal(VOICES[0].desc, 'Gentle, friendly male');
  assert.equal(VOICES[0].id, 'helio', 'helio is the default voice');
});
