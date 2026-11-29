// Unit tests for the PromoMag v23 Code nodes changed after the 29 Nov 2026 run review.
// Runs each node's jsCode from the workflow JSON against a mock n8n runtime.
// Usage: node scripts/tests/promomag-v23-nodes.test.js
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const WF = path.join(__dirname, '../../workflows/promomag/promomag-generate-article-telegram-schedule-v23.json');
const wf = JSON.parse(fs.readFileSync(WF, 'utf8'));
const node = (n) => { const x = wf.nodes.find(v => v.name === n); if (!x) throw new Error('no node ' + n); return x; };
const codeOf = (n) => node(n).parameters.jsCode;

// Real Config, evaluated once.
const CFG = run('Config', { input: [{}] })[0].json.cfg;

// runData: { nodeName: [ [items run0], [items run1], ... ] } with items as plain json objects.
function run(name, { input = [], runData = {}, runIndex = 0, mode = 'trigger', staticData = {} } = {}) {
  const wrap = (arr) => arr.map(j => ({ json: j }));
  const $ = (n) => {
    const runs = runData[n];
    return {
      get isExecuted() { return !!(runs && runs.length); },
      first(b, r) { const it = this.all(b, r); if (!it.length) throw new Error('no data for ' + n); return it[0]; },
      all(b, r) {
        if (!runs || !runs.length) throw new Error('node ' + n + ' has not run');
        const idx = r === undefined ? runs.length - 1 : r;
        if (idx >= runs.length) throw new Error('no run ' + idx + ' for ' + n);
        return wrap(runs[idx]);
      }
    };
  };
  const inputItems = wrap(input);
  const $input = { all: () => inputItems, first: () => inputItems[0], item: inputItems[0] };
  // URL is passed as undefined: the n8n Code-node sandbox has no URL global (that is why Pick Source
  // URLs found no sources in staging execution 1556).
  const fn = new Function('$', '$input', '$json', '$runIndex', '$execution', '$getWorkflowStaticData', 'URL', codeOf(name));
  return fn($, $input, (inputItems[0] || {}).json, runIndex, { id: '9999', mode }, () => staticData, undefined);
}

let passed = 0;
const test = (label, f) => { try { f(); passed++; console.log('ok   ' + label); } catch (e) { console.error('FAIL ' + label + '\n     ' + e.message); process.exitCode = 1; } };

// ------------------------------------------------------------------ Add Recent Posts
const wpBody = [
  { id: 2373, title: { rendered: 'Keir Starmer Steps Down: A New Chapter in UK Politics' }, date: '2026-11-10T07:00:32', link: 'https://promomag.co.uk/keir-starmer-steps-down-uk-politics/' },
  { id: 2366, title: { rendered: 'Keir Starmer Resigns to Pursue Global Role' }, date: '2026-11-05T06:02:13', link: 'x' },
  { id: 2390, title: { rendered: 'Small Island Nations Demand More Action at UN Climate Talks' }, date: '2026-11-19T07:23:52', link: 'x' },
  { id: 2384, title: { rendered: 'Intel Faces Shareholder Lawsuit After 29% Stock Plummet' }, date: '2026-11-16T08:22:43', link: 'x' },
  { id: 2393, title: { rendered: 'Tech Stock Sell-Off Deepens as Major Indices Plummet' }, date: '2026-11-21T11:15:47', link: 'x' }
];
const brief = { chatId: 1, researchInput: '1. Headline [BBC] (20 Nov 2026)', category: 'politics' };
test('Add Recent Posts appends the recent titles to the research input', () => {
  const out = run('Add Recent Posts', { input: [{ body: wpBody }], runData: { 'Parse RSS and Build Brief': [[brief]], Config: [[{ cfg: CFG }]] } })[0].json;
  assert.strictEqual(out.recentPosts.length, 5);
  assert.ok(out.researchInput.includes('ALREADY PUBLISHED ON PROMOMAG'));
  assert.ok(out.researchInput.includes('Keir Starmer Resigns to Pursue Global Role (2026-11-05)'));
  assert.strictEqual(out.category, 'politics');
});
test('Add Recent Posts carries on if WordPress could not be read', () => {
  const out = run('Add Recent Posts', { input: [{ error: { message: 'timeout' } }], runData: { 'Parse RSS and Build Brief': [[brief]], Config: [[{ cfg: CFG }]] } })[0].json;
  assert.strictEqual(out.researchInput, brief.researchInput);
  assert.strictEqual(out.recentPosts.length, 0);
  assert.ok(out.recentPostsError.includes('timeout'));
});

// ------------------------------------------------------------------ Auto-Select Top Topic
const recentPosts = run('Add Recent Posts', { input: [{ body: wpBody }], runData: { 'Parse RSS and Build Brief': [[brief]], Config: [[{ cfg: CFG }]] } })[0].json.recentPosts;
const topic = (title) => ({ title, body: 'Title: ' + title + '\nKey Facts:\n- something long enough to be a topic body for parsing [BBC]' });
const sched = { chatId: 1, isScheduled: true, useTestTopic: false, categorySlug: 'politics-global', categoryLabel: 'Politics' };
const selectRun = (titles, runIndex = 0) => run('Auto-Select Top Topic', { runIndex, runData: {
  'Scheduled Config': [[sched]], Config: [[{ cfg: CFG }]], 'Parse Research Output': [[{ topics: titles.map(topic) }]],
  'Add Recent Posts': [[{ recentPosts }]] } })[0].json;

test('Starmer topic from run 1517 is skipped as a repeat of post 2373', () => {
  const out = selectRun(['Keir Starmer to Stand Down as MP', 'UK Leads Global Action Against Myanmar Military']);
  assert.strictEqual(out.repeats.length, 1);
  assert.strictEqual(out.repeats[0].postId, 2373);
  assert.strictEqual(out.topic.title, 'UK Leads Global Action Against Myanmar Military');
});
test('a different story on the same summit is not a repeat (COP31 collapse vs island nations)', () => {
  const out = selectRun(['COP31 Climate Talks Collapse']);
  assert.strictEqual(out.repeats.length, 0);
  assert.strictEqual(out.topic.title, 'COP31 Climate Talks Collapse');
});
test('fallback: attempt 1 takes the second candidate and hasMore stops at the limit', () => {
  const titles = ['Alpha Bank Fined Over Fraud Controls', 'Beta Airline Suspends Flights', 'Gamma Retailer Rescue Deal Agreed', 'Delta Mine Closure Announced'];
  const a0 = selectRun(titles, 0), a1 = selectRun(titles, 1), a2 = selectRun(titles, 2), a3 = selectRun(titles, 3);
  assert.strictEqual(a0.topic.title, titles[0]); assert.strictEqual(a0.hasMore, true);
  assert.strictEqual(a1.topic.title, titles[1]); assert.strictEqual(a1.hasMore, true);
  assert.strictEqual(a2.topic.title, titles[2]); assert.strictEqual(a2.hasMore, false, 'maxTopicAttempts is 3');
  assert.strictEqual(a3.hasTopic, false);
});
test('all topics repeating means no topic and a skip', () => {
  const out = selectRun(['Keir Starmer Resigns as MP to Pursue Global Role']);
  assert.strictEqual(out.hasTopic, false);
  assert.strictEqual(out.repeats.length, 1);
});
test('manual test run still takes the Config test topic', () => {
  const out = run('Auto-Select Top Topic', { runData: { 'Scheduled Config': [[{ ...sched, useTestTopic: true }]], Config: [[{ cfg: CFG }]] } })[0].json;
  assert.ok(/Naboo/.test(out.topic.title)); assert.strictEqual(out.hasMore, false);
});

// ------------------------------------------------------------------ Parse Dossier staleness
const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const srcText = 'Keir Starmer announced on 1 September that he will stand down as the MP for Holborn and St Pancras. ' +
  'He said he wants to make a difference on the world stage. A by-election will be held in the constituency. ' +
  'Labour said a candidate would be selected in the coming weeks. The announcement was made in a statement on his website.';
const pack = (published) => ({ chatId: 1, isScheduled: true, topicTitle: 'Keir Starmer to stand down', sourceChars: srcText.length,
  sources: [{ id: 'S1', url: 'https://example.com/a', outlet: 'Example News', title: 'Starmer to stand down as MP', published, isPrimary: false, text: srcText }] });
const facts = (eventDate) => ({ choices: [{ message: { content: JSON.stringify({ headline_event: 'Starmer will stand down', facts: [
  { claim: 'Starmer will stand down as MP', quote: 'Keir Starmer announced on 1 September that he will stand down as the MP for Holborn and St Pancras', source_id: 'S1', event_date: eventDate },
  { claim: 'He wants a world-stage role', quote: 'He said he wants to make a difference on the world stage', source_id: 'S1', event_date: null },
  { claim: 'By-election', quote: 'A by-election will be held in the constituency', source_id: 'S1', event_date: null },
  { claim: 'Candidate selection', quote: 'Labour said a candidate would be selected in the coming weeks', source_id: 'S1', event_date: null }
] }) } }] });
const dossierRun = (eventDate, published) => run('Parse Dossier', { input: [facts(eventDate)],
  runData: { Config: [[{ cfg: CFG }]], 'Build Source Pack': [[pack(published)]] } })[0].json;

test('a story whose newest dated fact is 89 days old is stale and not written', () => {
  const out = dossierRun(day(89), day(2));
  assert.strictEqual(out.sufficient, false);
  assert.strictEqual(out.route, 'sched_fail');
  assert.ok(/stale/.test(out.reason), out.reason);
});
test('a fresh story passes the staleness gate', () => {
  const out = dossierRun(day(1), day(1));
  assert.strictEqual(out.sufficient, true, out.reason);
  assert.strictEqual(out.route, 'sched_ok');
});
test('with no dated fact, an old source publication date makes it stale', () => {
  const out = dossierRun(null, day(40));
  assert.strictEqual(out.sufficient, false); assert.ok(/stale/.test(out.reason));
});
test('dossier sources keep the article title for the sources list', () => {
  assert.strictEqual(dossierRun(day(1), day(1)).dossier.sources[0].title, 'Starmer to stand down as MP');
});

// ------------------------------------------------------------------ Format Scheduled Skip
test('skip message lists each attempt and the repeats', () => {
  const d1 = dossierRun(day(89), day(2));
  const d2 = { ...d1, reason: 'only 2 fact(s) could be confirmed in the source text (minimum 4)', dossier: { topicTitle: 'Second topic' } };
  const out = run('Format Scheduled Skip', { runData: { 'Scheduled Config': [[sched]],
    'Auto-Select Top Topic': [[{ attempt: 0 }], [{ attempt: 1, repeats: [{ title: 'Keir Starmer to Stand Down as MP', matches: 'Keir Starmer Steps Down', date: '2026-11-10' }] }]],
    'Parse Dossier': [[d1], [d2]] } })[0].json;
  assert.ok(out.text.includes('1. Keir Starmer to stand down - the story is stale'));
  assert.ok(out.text.includes('2. Second topic - only 2 fact'));
  assert.ok(out.text.includes('Skipped as repeats'));
  assert.strictEqual(out.topicsTried, 2);
});

// ------------------------------------------------------------------ Prepare Post sources block
test('sources go at the bottom under a one-sentence disclaimer, as a list', () => {
  const out = run('Prepare Post', { input: [{ source: 'scheduled', isPublish: true, verified: true, title: 'T', slug: 't',
    content: 'Para one.\nPara two.', categoryId: 2, sources: [
      { url: 'https://www.bbc.co.uk/news/a', outlet: 'BBC News', title: 'Investors sue Intel', published: '2026-11-16' },
      { url: 'https://www.reuters.com/b', outlet: 'Reuters', title: '', published: '' }] }],
    runData: { Config: [[{ cfg: CFG }]] } })[0].json;
  const c = out.content;
  assert.strictEqual(out.status, 'publish');
  assert.ok(c.indexOf('<p>Para two.</p>') < c.indexOf('pm-sources-note'), 'list after the body');
  assert.ok(c.includes('<em>' + CFG.sourcesDisclaimer + '</em>'));
  assert.ok(/the source articles can be found here:/.test(CFG.sourcesDisclaimer));
  assert.strictEqual((CFG.sourcesDisclaimer.match(/[.!?]/g) || []).length, 0, 'one sentence ending in a colon');
  assert.ok(c.includes('<li><a href="https://www.bbc.co.uk/news/a" target="_blank" rel="noopener">BBC News: Investors sue Intel</a> (16 November 2026)</li>'));
  assert.ok(c.includes('<li><a href="https://www.reuters.com/b" target="_blank" rel="noopener">Reuters</a></li>'));
  assert.ok(c.trim().endsWith('</ul>'));
});
test('no sources still blocks publishing', () => {
  const out = run('Prepare Post', { input: [{ source: 'scheduled', isPublish: true, verified: true, title: 'T', slug: 't', content: 'x', sources: [] }],
    runData: { Config: [[{ cfg: CFG }]] } })[0].json;
  assert.strictEqual(out.status, 'draft');
});

// ------------------------------------------------------------------ Approval
const draft = { chatId: 1, approvalToken: 'tok', safeTitle: 'T', wpMediaId: 2400, title: 'T' };
const route = (query) => run('Approval Router', { input: [{ query }], runData: { 'Sched Store Media': [[draft]] } })[0].json;
const drop = (router) => run('Drop Scheduled Article', { runData: { 'Approval Router': [[router]] } })[0].json;
test('Reject button drops the draft with its own reason and keeps the media ID for deletion', () => {
  const r = route({ action: 'reject', token: 'tok' });
  assert.strictEqual(r.approved, false);
  const d = drop(r);
  assert.strictEqual(d.reason, 'Rejected by you.'); assert.strictEqual(d.wpMediaId, 2400);
});
test('timeout (no query) drops as not approved within 6 hours', () => {
  assert.strictEqual(drop(route(undefined)).reason, 'No valid approval within 6 hours.');
});
test('wrong token cannot publish', () => {
  const r = route({ action: 'publish', token: 'nope' });
  assert.strictEqual(r.approved, false);
});
test('approval message offers Reject and mentions the reminder', () => {
  const p = node('Send Approval Request').parameters;
  const urls = JSON.stringify(p.inlineKeyboard);
  assert.ok(urls.includes('action=reject')); assert.ok(p.text.includes('remind you after 3 hours'));
  assert.strictEqual(node('Wait for Approval').parameters.resumeAmount, 3);
  assert.strictEqual(node('Wait for Approval (final)').parameters.resumeAmount, 3);
});

// ------------------------------------------------------------------ Tag fix (real escaped term_exists payload, execution 1521)
test('Extract Tag ID resolves an existing tag from the real escaped error', () => {
  const err = { error: { code: 'ERR_BAD_REQUEST', message: '400 - "{\\"code\\":\\"term_exists\\",\\"message\\":\\"A term with the name provided already exists in this taxonomy.\\",\\"data\\":{\\"status\\":400,\\"term_id\\":2638},\\"additional_data\\":[2638,2638]}"', name: 'AxiosError', status: 400 } };
  const out = run('Extract Tag ID', { input: [{ body: { id: 5481 } }, err] });
  assert.deepStrictEqual(out.map(o => o.json.tagId), [5481, 2638]);
});

// ------------------------------------------------------------------ Run log
test('Build Run Log records a skipped scheduled run', () => {
  const out = run('Build Run Log', { runData: { 'Scheduled Config': [[sched]], 'Auto-Select Top Topic': [[{ attempt: 2, topic: { title: 'X' } }]],
    'Format Scheduled Skip': [[{ topicsTried: 3, skipReasons: 'a | b | c' }]], 'Send Scheduled Skip': [[{ ok: true }]] } })[0].json;
  assert.strictEqual(out.outcome, 'skipped'); assert.strictEqual(out.runSource, 'scheduled'); assert.strictEqual(out.topicsTried, 3);
});
test('Build Run Log records a published run with tags and tokens', () => {
  const out = run('Build Run Log', { runData: { 'Scheduled Config': [[sched]], 'Auto-Select Top Topic': [[{ attempt: 0, topic: { title: 'X' } }]],
    'Finalise Draft': [[{ verified: true, checkSummary: 'ok', sources: [{}, {}] }]], 'Approval Router': [[{ action: 'publish' }]],
    'Decide Post Action': [[{ action: 'create', title: 'Post T' }]], 'Format Publish Result': [[{ postId: 2410, status: 'publish', link: 'L' }]],
    'Split Tag Names': [[{}, {}, {}]], 'Build Post Payload': [[{ tagIds: [1, 2, 3] }]], 'Sched Store Media': [[{ wpMediaId: 2409 }]],
    'Fact Check': [[{ usage: { total_tokens: 7000 } }]], 'Extract Dossier': [[{ usage: { total_tokens: 6000 } }], [{ usage: { total_tokens: 5000 } }]] } })[0].json;
  assert.strictEqual(out.outcome, 'published'); assert.strictEqual(out.tagsAttached, 3); assert.strictEqual(out.openaiTokens, 18000);
  assert.strictEqual(out.topic, 'Post T'); assert.strictEqual(out.sourceCount, 2);
});

// ------------------------------------------------------------------ Sandbox regressions (staging execution 1556)
test('Pick Source URLs finds publisher URLs in a real Bing RSS item without a URL global', () => {
  const xml = '<rss><channel><item><title>What\u2019s Bringing Tropical Sea Turtle Nests North?</title>' +
    '<link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;aid=&amp;tid=6b0c&amp;url=https%3a%2f%2finsideclimatenews.org%2fnews%2f29112026%2folive-ridley-sea-turtles-nesting-north%2f&amp;c=1038&amp;mkt=en-gb</link>' +
    '<pubDate>Sun, 29 Nov 2026 02:01:00 GMT</pubDate><News:Source>Inside Climate News</News:Source></item></channel></rss>';
  const search = { kind: 'news', chatId: 1, isScheduled: true, topicTitle: 'Tropical Sea Turtles Nesting Further North', primary: '', sourcesLine: '' };
  const out = run('Pick Source URLs', { input: [{ data: xml }], runData: { Config: [[{ cfg: CFG }]], 'Build Source Search': [[search]] } });
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].json.host, 'insideclimatenews.org');
  assert.strictEqual(out[0].json.url, 'https://insideclimatenews.org/news/29112026/olive-ridley-sea-turtles-nesting-north/');
});
test('a manual run (n8n mode "test") uses the Config test topic; a scheduled run does not', () => {
  const sc = (mode) => run('Scheduled Config', { mode, runData: { Config: [[{ cfg: CFG }]] } })[0].json.useTestTopic;
  assert.strictEqual(sc('test'), true);
  assert.strictEqual(sc('trigger'), false);
  assert.strictEqual(sc('production'), false);
});
test('no Code node uses the URL global', () => {
  const offenders = wf.nodes.filter(n => n.type === 'n8n-nodes-base.code' && /new URL\(/.test(n.parameters.jsCode || '')).map(n => n.name);
  assert.deepStrictEqual(offenders, []);
});

// ------------------------------------------------------------------ Wiring
const targets = (src, i = 0) => ((wf.connections[src] || {}).main || [])[i].map(e => e.node);
test('wiring: research, fallback loop, approval, drop and log', () => {
  assert.deepStrictEqual(targets('Parse RSS and Build Brief'), ['Fetch Recent Posts']);
  assert.deepStrictEqual(targets('Add Recent Posts'), ['Research Agent']);
  assert.deepStrictEqual(targets('Route Dossier', 3), ['Try Next Topic?']);
  assert.deepStrictEqual(targets('Try Next Topic?', 0), ['Auto-Select Top Topic']);
  assert.deepStrictEqual(targets('Wait for Approval'), ['Answered?']);
  assert.deepStrictEqual(targets('Answered?', 1), ['Send Approval Reminder']);
  assert.deepStrictEqual(targets('Wait for Approval (final)'), ['Approval Router']);
  assert.deepStrictEqual(targets('Drop Scheduled Article'), ['Has Unused Image?']);
  for (const e of ['Send Publish Result', 'Send Dropped Notice', 'Send Scheduled Skip', 'Send Tailor Handoff']) assert.ok(targets(e).includes('Build Run Log'), e);
  const names = new Set(wf.nodes.map(n => n.name));
  for (const [s, c] of Object.entries(wf.connections)) { assert.ok(names.has(s), 'source ' + s); for (const outs of Object.values(c)) for (const o of outs) for (const e of o || []) assert.ok(names.has(e.node), s + ' -> ' + e.node); }
});

console.log('\n' + passed + ' passed' + (process.exitCode ? ', some FAILED' : ''));
