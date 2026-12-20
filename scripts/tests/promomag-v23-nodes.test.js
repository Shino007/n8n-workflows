// Unit tests for the PromoMag v23 Code nodes changed after the 29 Nov 2026 run review.
// Runs each node's jsCode from the workflow JSON against a mock n8n runtime.
// Usage: node scripts/tests/promomag-v23-nodes.test.js
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const WF = path.join(__dirname, '../../workflows/promomag/promomag-generate-article-telegram-schedule-v23.json');
const SWAP_WF = path.join(__dirname, '../../workflows/promomag/promomag-featured-image-swap.json');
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
  assert.ok(/Trump signs memo/.test(out.topic.title)); assert.strictEqual(out.hasMore, false);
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
test('timeout on an unverified draft drops it and says why it was not auto-published', () => {
  assert.ok(/not published automatically because the fact check did not pass/.test(drop(route(undefined)).reason));
});
test('timeout on a verified draft publishes it automatically (Config switch on)', () => {
  const r = run('Approval Router', { input: [{ ok: true }], runData: { 'Sched Store Media': [[{ ...draft, verified: true }]], Config: [[{ cfg: CFG }]] } })[0].json;
  assert.strictEqual(r.approved, true); assert.strictEqual(r.isPublish, true); assert.strictEqual(r.autoPublished, true);
});
test('auto-publish can be switched off in Config', () => {
  const off = JSON.parse(JSON.stringify(CFG)); off.schedule.autoPublishVerifiedOnTimeout = false;
  const r = run('Approval Router', { input: [{ ok: true }], runData: { 'Sched Store Media': [[{ ...draft, verified: true }]], Config: [[{ cfg: off }]] } })[0].json;
  assert.strictEqual(r.approved, false);
});
test('a clicked Reject is never overridden by auto-publish', () => {
  const r = run('Approval Router', { input: [{ query: { action: 'reject', token: 'tok' } }], runData: { 'Sched Store Media': [[{ ...draft, verified: true }]], Config: [[{ cfg: CFG }]] } })[0].json;
  assert.strictEqual(r.approved, false); assert.strictEqual(r.autoPublished, false);
});
test('wrong token cannot publish', () => {
  const r = route({ action: 'publish', token: 'nope' });
  assert.strictEqual(r.approved, false);
});
test('approval message offers Reject and mentions the reminder', () => {
  const p = node('Send Approval Request').parameters;
  const urls = JSON.stringify(p.inlineKeyboard);
  assert.ok(urls.includes('action=reject')); assert.ok(p.text.includes('{{ $json.timeoutNote }}'));
  const media = (verified) => run('Sched Store Media', { input: [{ wpMediaId: 5 }], runData: { Config: [[{ cfg: CFG }]],
    'Parse Scheduled Blocks': [[{ chatId: 1, title: 'T', excerpt: 'E', verified, checkSummary: 'ok' }]] } })[0].json;
  assert.ok(/remind you after 3 hours.*published automatically/.test(media(true).timeoutNote));
  assert.ok(/remind you after 3 hours.*discarded/.test(media(false).timeoutNote));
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

// ------------------------------------------------------------------ Finalise Draft auto-correction (execution 1593, 12 Dec)
const memoSource = { url: 'https://uk.finance.yahoo.com/news/trump-signs-memo-boost-ai-214531407.html', outlet: 'Yahoo Finance UK', title: 'Trump Signs Memo', published: '2026-12-11',
  text: 'President Donald Trump signed a memorandum on Friday aimed at strengthening US cybersecurity by increasing the use of artificial intelligence in cyber defences. ' +
        'The memo follows a Wednesday meeting of Trump\'s AI task force with corporate and financial leaders. Senior administration officials said the memorandum breaks significant new ground.' };
const memoBody = [
  'President Donald Trump signed a memorandum on Friday, December 11, 2026, aimed at strengthening US cybersecurity by increasing the use of artificial intelligence in cyber defenses. The memorandum obliges companies to share more information about hacking incidents, according to senior administration officials.',
  '',
  'The signing of the memorandum comes in response to a series of cyberattacks, many of which have been AI-enabled. These incidents, along with various technology snafus, have undermined confidence in digital systems. The administration\'s move seeks to address these vulnerabilities by leveraging AI to bolster defenses against such threats.',
  '',
  'The directive within the memorandum instructs federal civilian agencies to enhance their cybersecurity measures. This includes inventorying internet-facing and high-impact systems, assessing the risks these systems face, and removing systems from the internet when possible. Additionally, agencies are encouraged to replace outdated legacy technology to better secure their networks.',
  '',
  'The Trump administration is also exploring additional strategies to motivate state and local governments to secure critical infrastructure assets more effectively. These considerations are part of a broader effort to ensure the resilience of the nation\'s digital infrastructure.',
  '',
  'The memorandum follows a recent meeting of President Trump\'s AI task force with corporate and financial leaders on December 9, 2026, highlighting the administration\'s commitment to integrating AI into national security strategies. The memorandum breaks significant new ground according to senior administration officials.'
].join('\n');
const memoOutput = '[BLOCK:METADATA]\nTitle: Trump Signs Memo to Enhance Cybersecurity with AI\nSlug: trump-cybersecurity-memo-ai\n[/BLOCK]\n\n[BLOCK:ARTICLE]\n' + memoBody + '\n[/BLOCK]\n\n[BLOCK:SEO]\nx\n[/BLOCK]';
const memoProblem = { claim: "The memorandum follows a recent meeting of President Trump's AI task force with corporate and financial leaders on December 9, 2026.", verdict: 'partial',
  evidence: "The memo follows a Wednesday meeting of Trump's AI task force with corporate and financial leaders", fix: "The memorandum follows a recent meeting of President Trump's AI task force with corporate and financial leaders on Wednesday." };
const assess = (over) => ({ pass: 2, clean: false, counts: { total: 10, supported: 9, partial: 1, unsupported: 0 }, problems: [memoProblem], gateIssues: [],
  chatId: 1, isScheduled: false, output: memoOutput, sources: [memoSource], ...over });
const finalise = (a2) => run('Finalise Draft', { runData: { Config: [[{ cfg: CFG }]], 'Assess Fact Check': [[{ ...a2, pass: 1, counts: a2.counts }]], 'Assess Fact Check (2nd pass)': [[a2]] } })[0].json;

test('today\'s blocked article (1593) is corrected and becomes publishable', () => {
  const out = finalise(assess({}));
  assert.strictEqual(out.verified, true, out.checkSummary);
  assert.ok(out.output.includes('corporate and financial leaders on Wednesday.'));
  assert.ok(!out.output.includes('December 9, 2026'));
  assert.ok(out.output.includes('The memorandum breaks significant new ground'), 'neighbouring sentence kept');
  assert.ok(/automatic correction/.test(out.checkSummary) && /changed "/.test(out.checkSummary));
  assert.ok(out.output.startsWith('[BLOCK:METADATA]') && out.output.includes('[BLOCK:SEO]'));
});
test('a fix whose words are not in the sources is not used; the sentence is removed instead', () => {
  const out = finalise(assess({ problems: [{ ...memoProblem, fix: 'The memorandum follows a secret summit in Geneva with Swiss bankers on Wednesday.' }] }));
  assert.strictEqual(out.verified, true);
  assert.ok(!out.output.includes('Geneva') && !out.output.includes('December 9, 2026'));
  assert.ok(/removed "/.test(out.checkSummary));
});
test('a missing source or unavailable check is never auto-corrected', () => {
  const out = finalise(assess({ gateIssues: ['fact check unavailable (OpenAI error or unparsable reply)'] }));
  assert.strictEqual(out.verified, false); assert.ok(/Not corrected automatically/.test(out.checkSummary));
});
test('an article that would be gutted stays draft-only', () => {
  const many = ['memorandum obliges companies', 'signing of the memorandum comes in response', 'directive within the memorandum instructs', 'administration is also exploring additional strategies',
    'incidents, along with various technology snafus', 'includes inventorying internet-facing'].map(c => ({ claim: 'The ' + c, verdict: 'false', fix: 'remove' }));
  const out = finalise(assess({ problems: many, counts: { total: 10, supported: 4, partial: 0, unsupported: 6 } }));
  assert.strictEqual(out.verified, false); assert.ok(/too many sentences|too little/.test(out.checkSummary), out.checkSummary);
});
test('bracket tags and unsupported "undisclosed" sentences are stripped rather than blocking', () => {
  const body2 = memoBody.replace('defenses.', 'defenses [Reuters, December 2026].') + '\n\nThe cost of the programme remains unclear.';
  const out = finalise(assess({ problems: [], counts: { total: 10, supported: 10, partial: 0, unsupported: 0 }, output: memoOutput.replace(memoBody, body2),
    gateIssues: ['bracket citation tag such as [Outlet, Month Year]', 'says something is undisclosed/unclear that no source says was withheld: "The cost of the programme remains unclear."'] }));
  assert.strictEqual(out.verified, true, out.checkSummary);
  assert.ok(!out.output.includes('[Reuters') && !out.output.includes('remains unclear'));
});
test('a clean draft passes through unchanged', () => {
  const out = finalise(assess({ clean: true, problems: [], counts: { total: 10, supported: 10, partial: 0, unsupported: 0 } }));
  assert.strictEqual(out.verified, true); assert.strictEqual(out.output, memoOutput); assert.ok(/^✅ Fact check passed after one revision/.test(out.checkSummary));
});
test('sentence splitter keeps "U.S." inside its sentence', () => {
  const body3 = memoBody.replace('The Trump administration is also', 'The U.S. Departments of State said the Trump administration is also');
  const p2 = { claim: 'The U.S. Departments of State said the Trump administration is also exploring additional strategies', verdict: 'false', fix: 'remove' };
  const out = finalise(assess({ problems: [p2], output: memoOutput.replace(memoBody, body3) }));
  assert.ok(!out.output.includes('Departments of State') && out.output.includes('These considerations are part'), out.output);
});

// ------------------------------------------------------------------ Telegram phrasing
const stage = (text) => run('Detect Stage', { input: [{ message: { text, chat: { id: 77 } } }], runData: { Config: [[{ cfg: CFG }]] },
  staticData: { session_77: { stage: 'ARTICLE_READY' } } })[0].json;
test('"Can you edit and post" and "fix and publish" publish; "Post to wordpress" stays a draft', () => {
  assert.strictEqual(stage('Can you edit and post').isPublish, true);
  assert.strictEqual(stage('fix it and publish').isPublish, true);
  assert.strictEqual(stage('Publish').isPublish, true);
  assert.strictEqual(stage('Post to wordpress').isPublish, false);
  assert.strictEqual(stage('Post to wordpress').isWPIntent, true);
});

// ------------------------------------------------------------------ Source picking (titles from runs 1562-1580)
const pick = (topicTitle, items, primary = '') => {
  const xml = '<rss><channel>' + items.map(([u, t]) => '<item><title>' + t + '</title><link>' + u + '</link><pubDate>Mon, 07 Dec 2026 10:00:00 GMT</pubDate></item>').join('') + '</channel></rss>';
  return run('Pick Source URLs', { input: [{ data: xml }], runData: { Config: [[{ cfg: CFG }]], 'Build Source Search': [[{ kind: 'news', chatId: 1, isScheduled: true, topicTitle, primary, sourcesLine: '' }]] } })
    .map(o => o.json.host).filter(Boolean);
};
test('homepages, travel advice and job pages are no longer picked as sources', () => {
  assert.deepStrictEqual(pick("Malta's EU ETS Changes", [['https://www.visitmalta.com/en/', 'Visit Malta - The Official Tourism Site for Malta, Gozo and Comino'],
    ['https://www.gov.uk/foreign-travel-advice/malta', 'Malta travel advice - GOV.UK'],
    ['https://www.independent.com.mt/articles/2026-12-03/local-news/ets', 'Maltese consumers, industry to face additional EUR16.5m EU-imposed ETS changes cost']]),
    ['independent.com.mt']);
  assert.deepStrictEqual(pick('Joe Rogan Ends Political Guest Appearances on Podcast', [['https://www.joe.co.uk/', 'JOE | News, Sport, Movies and Life'],
    ['https://www.tmz.com/2026/12/02/joe-rogan-politics-podcast/', "Joe Rogan Says He's Sick of Politics, Wants It Off His Podcast"]], 'Joe Rogan'), ['tmz.com']);
  assert.deepStrictEqual(pick('Reboxed Secures £1.1 Million Funding for Refurbished Tech', [['https://reboxed.co/', 'Refurbished iPhones & Refurbished Samsungs: Buy & Recycle Reboxed'],
    ['https://find-and-update.company-information.service.gov.uk/company/12084995', 'REBOXED LTD overview - Find and update company information - GOV.UK'],
    ['https://www.businesscloud.co.uk/news/reboxed-raises-1-1m/', 'Reboxed raises £1.1m funding to launch refurbished tech mobile plans']], 'Reboxed'), ['businesscloud.co.uk']);
  assert.deepStrictEqual(pick('Postponement of Palestinian Elections', [['https://jobs.service.gov.uk/job/123', 'View job - Committee Specialist - Education Policy'],
    ['https://www.gov.uk/', 'Welcome to GOV.UK']]), []);
});

// ------------------------------------------------------------------ Research failure fallback, repeats, news window
test('research with no topics falls back to recent headlines instead of failing (run 1582)', () => {
  const d = (n) => new Date(Date.now() - n * 86400000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const brief = '1. UK-Israel relations: E1 settlement plan, trade and sanctions [The House of Commons Library] (' + d(2) + ')\n\n2. Joint statement on Iran [Canada.ca] (' + d(40) + ')\n\n3. Burson Promotes Fiona Holroyde to UK Head [Burson] (' + d(5) + ')';
  const out = run('Auto-Select Top Topic', { runData: { 'Scheduled Config': [[sched]], Config: [[{ cfg: CFG }]], 'Parse Research Output': [[{ topics: [], researchError: '' }]],
    'Add Recent Posts': [[{ recentPosts }]], 'Parse RSS and Build Brief': [[{ researchInput: brief }]] } })[0].json;
  assert.strictEqual(out.hasTopic, true); assert.strictEqual(out.fromHeadlines, true);
  assert.ok(/E1 settlement/.test(out.topic.title)); assert.strictEqual(out.candidates, 2, 'the 40-day-old headline is excluded');
});
test('no topics and no recent headlines gives a skip, not an error', () => {
  const out = run('Auto-Select Top Topic', { runData: { 'Scheduled Config': [[sched]], Config: [[{ cfg: CFG }]], 'Parse Research Output': [[{ topics: [] }]],
    'Add Recent Posts': [[{ recentPosts }]], 'Parse RSS and Build Brief': [[{ researchInput: '' }]] } })[0].json;
  assert.strictEqual(out.hasTopic, false); assert.strictEqual(out.researchFailed, true);
  const skip = run('Format Scheduled Skip', { runData: { 'Scheduled Config': [[sched]], 'Auto-Select Top Topic': [[out]] } })[0].json;
  assert.ok(/Research produced no topics/.test(skip.text));
});
test('a new development on a covered story is not a repeat (UN Climate Talks Collapse vs post 2390)', () => {
  const out = selectRun(['UN Climate Talks Collapse']);
  assert.strictEqual(out.repeats.length, 0); assert.strictEqual(out.topic.title, 'UN Climate Talks Collapse');
  assert.strictEqual(selectRun(['Keir Starmer to Stand Down as MP']).repeats.length, 1, 'plain repeats still caught');
});
test('the Google News feed is limited to the last 7 days', () => {
  const out = run('Build News Query', { runData: { Config: [[{ cfg: CFG }]], 'Scheduled Config': [[{ newsQuery: 'UK politics' }]] } })[0].json;
  assert.ok(decodeURIComponent(out.newsUrl).includes('UK politics when:7d'), out.newsUrl);
});
test('prompts: relative dates, British English, no closing commentary, fact-check date rule', () => {
  for (const n of ['Write Article', 'Write Scheduled Article']) {
    const sm = node(n).parameters.options.systemMessage;
    assert.ok(/keep that wording/.test(sm) && /British English/.test(sm) && /No closing commentary/.test(sm), n);
  }
  for (const n of ['Extract Draft', 'Extract Revised Draft']) assert.ok(/correctly converts a weekday/.test(codeOf(n)), n);
  assert.ok(/do not apologise and do not stop/.test(node('Research Agent').parameters.options.systemMessage));
});

// ------------------------------------------------------------------ Image command targeting
// 14 Dec: "image change to cyber" went to post 2488. 19 Dec: "Update image for NOAA" was not understood, and
// "Image sea" went to the five-day-old Russia article instead of NOAA post 2502, published a minute earlier.
const imgStage = (text, session, article) => run('Detect Stage', { input: [{ message: { text, chat: { id: 77 } } }], runData: { Config: [[{ cfg: CFG }]] },
  staticData: { session_77: session, ...(article ? { article_77: article } : {}) } })[0].json;
const russia = { title: 'UK Accuses Russia of Cyberattack on Energy Sector, Sanctions FSB Center 16', wpMediaId: 2490,
  content: 'The UK accused Russia of a cyberattack on the energy sector.', createdAt: Date.now() - 600000 };
test('"image change to cyber" on a fresh unposted article targets that article and searches "cyber"', () => {
  const d = imgStage('image change to cyber', { stage: 'ARTICLE_READY' }, russia);
  assert.strictEqual(d.isImage, true); assert.strictEqual(d.imageQuery, 'cyber'); assert.strictEqual(d.imageForSession, true);
  assert.ok(d.imageSessionTime > 0);
});
test('just after posting (under 2 hours) the image still goes to that article', () => {
  const d = imgStage('image power station', { stage: 'ARTICLE_READY' }, { ...russia, postedId: 2491, postedAt: Date.now() - 60000 });
  assert.strictEqual(d.imageForSession, true); assert.strictEqual(d.imageQuery, 'power station'); assert.strictEqual(d.imageSessionPostId, 2491);
});
test('19 Dec "Image sea": a session article over 24 hours old (or with no creation time) is not the target', () => {
  assert.strictEqual(imgStage('Image sea', { stage: 'ARTICLE_READY' }, { ...russia, createdAt: undefined }).imageForSession, false);
  assert.strictEqual(imgStage('Image sea', { stage: 'ARTICLE_READY' }, { ...russia, createdAt: Date.now() - 5 * 86400000 }).imageForSession, false);
  assert.strictEqual(imgStage('image cyber', { stage: 'ARTICLE_READY' }, { ...russia, postedId: 2491, postedAt: Date.now() - 5 * 3600000 }).imageForSession, false);
  assert.strictEqual(imgStage('image president trump', { stage: 'IDLE' }, null).imageForSession, false);
});
test('19 Dec "Update image for NOAA" is understood: target NOAA, no search term needed', () => {
  const d = imgStage('Update image for NOAA', { stage: 'ARTICLE_READY' }, russia);
  assert.strictEqual(d.isImage, true); assert.strictEqual(d.isWPIntent, false); assert.strictEqual(d.isUnknown, false);
  assert.strictEqual(d.imageTitleHint, 'NOAA'); assert.strictEqual(d.imageQuery, ''); assert.strictEqual(d.imageForSession, false);
});
test('plain wording: "new picture for 2502 to ocean floor", "change the image for the NOAA article"', () => {
  const a = imgStage('new picture for 2502 to ocean floor', { stage: 'IDLE' }, null);
  assert.strictEqual(a.isImage, true); assert.strictEqual(a.imagePostId, 2502); assert.strictEqual(a.imageQuery, 'ocean floor');
  const b = imgStage('Can you change the image for the NOAA article', { stage: 'IDLE' }, null);
  assert.strictEqual(b.isImage, true); assert.strictEqual(b.imageTitleHint, 'NOAA'); assert.strictEqual(b.imageQuery, '');
});
test('"for <title words>" and "for <post ID>" still work; "image" alone is allowed', () => {
  const a = imgStage('image cyber attack for russia', { stage: 'ARTICLE_READY' }, russia);
  assert.strictEqual(a.imageForSession, false); assert.strictEqual(a.imageTitleHint, 'russia'); assert.strictEqual(a.imageQuery, 'cyber attack');
  const b = imgStage('image president trump for 2483', { stage: 'IDLE' }, null);
  assert.strictEqual(b.imagePostId, 2483); assert.strictEqual(b.imageQuery, 'president trump');
  const c = imgStage('image change it', { stage: 'ARTICLE_READY' }, russia);
  assert.strictEqual(c.isImage, true); assert.strictEqual(c.imageQuery, '');
  assert.strictEqual(imgStage('image california forest', { stage: 'IDLE' }, null).imageQuery, 'california forest');
});
test('ordinary messages are not image commands', () => {
  assert.strictEqual(imgStage('publish to wordpress', { stage: 'ARTICLE_READY' }, russia).isImage, false);
  assert.strictEqual(imgStage('post to WordPress with the image', { stage: 'ARTICLE_READY' }, russia).isImage, false);
  assert.strictEqual(imgStage('2', { stage: 'AWAITING_TOPIC' }, null).isImage, false);
});

const choose = (detect, wpBody) => run('Choose Image Target', { input: [wpBody === undefined ? { error: { message: 'timeout' } } : { body: wpBody }],
  runData: { 'Detect Stage': [[detect]] } })[0].json;
const iso = (ms) => new Date(ms).toISOString().slice(0, 19);
test('choose target: the Telegram article wins only if it is newer than the newest WordPress post', () => {
  const d = { imageForSession: true, imageSessionTime: Date.now() - 3600000, imageSessionPostId: 0, imagePostId: 0, imageTitleHint: '', imageQuery: 'sea' };
  const older = choose(d, [{ id: 2500, date_gmt: iso(Date.now() - 7200000) }]);
  assert.strictEqual(older.imageForSession, true); assert.strictEqual(older.imagePostId, 0);
  const newer = choose(d, [{ id: 2502, date_gmt: iso(Date.now() - 60000) }]);
  assert.strictEqual(newer.imageForSession, false); assert.strictEqual(newer.imagePostId, 2502);
  const own = choose({ ...d, imageSessionPostId: 2491 }, [{ id: 2491, date_gmt: iso(Date.now()) }]);
  assert.strictEqual(own.imageForSession, true);
  assert.strictEqual(choose(d, undefined).imageForSession, true, 'WordPress unreachable: keep the session decision');
});
test('choose target: no session goes to the newest post by ID; a title hint is left to Image Swap', () => {
  const d = { imageForSession: false, imagePostId: 0, imageTitleHint: '' };
  assert.strictEqual(choose(d, [{ id: 2505, date_gmt: iso(Date.now()) }]).imagePostId, 2505);
  assert.strictEqual(choose({ ...d, imageTitleHint: 'noaa' }, [{ id: 2505, date_gmt: iso(Date.now()) }]).imagePostId, 0);
  assert.strictEqual(choose({ ...d, imagePostId: 2483 }, [{ id: 2505, date_gmt: iso(Date.now()) }]).imagePostId, 2483);
});
test('the session image step passes the owner\'s term and the article context to the picker', () => {
  const q = run('Build Pixabay Query', { runData: { 'Choose Image Target': [[{ imageForSession: true, imageQuery: 'cyber security grid' }]],
    'Telegram Trigger': [[{ message: { chat: { id: 77 } } }]] }, staticData: { article_77: { ...russia, imageDescription: 'An office building' } } })[0].json;
  assert.strictEqual(q.query, 'cyber security grid'); assert.strictEqual(q.userTerm, 'cyber security grid'); assert.strictEqual(q.requested, true);
  assert.ok(q.summary.includes('cyberattack on the energy sector'));
  const blank = run('Build Pixabay Query', { runData: { 'Choose Image Target': [[{ imageForSession: true, imageQuery: '' }]],
    'Telegram Trigger': [[{ message: { chat: { id: 77 } } }]] }, staticData: { article_77: { ...russia } } })[0].json;
  assert.strictEqual(blank.requested, true); assert.strictEqual(blank.userTerm, '');
  const sd = { article_77: { ...russia, postedId: 2491 } };
  const m = run('Store WP Media ID', { input: [{ body: { id: 2500, source_url: 'https://promomag.co.uk/x.jpg' } }],
    runData: { 'Build Pixabay Query': [[{ ...q, chatId: 77, isScheduled: false }]],
      'Parse Pixabay Result': [[{ hasPixabay: true, imageReason: 'Shows a power grid control room.' }]] }, staticData: sd })[0].json;
  assert.strictEqual(m.postedId, 2491); assert.strictEqual(sd.article_77.wpMediaId, 2500); assert.strictEqual(m.why, 'Shows a power grid control room.');
});
test('the normal writing flow is not a request and has no owner term', () => {
  const q = run('Build Pixabay Query', { runData: { 'Telegram Trigger': [[{ message: { chat: { id: 77 } } }]] },
    staticData: { article_77: { ...russia, imageDescription: 'Electricity pylons at dusk over a substation' } } })[0].json;
  assert.strictEqual(q.requested, false); assert.strictEqual(q.userTerm, ''); assert.strictEqual(q.imageDescription, 'Electricity pylons at dusk over a substation');
});
test('picker result: a found image goes ahead; none or a failed picker falls through to DALL-E', () => {
  const rd = { 'Telegram Trigger': [[{ message: { chat: { id: 77 } } }]] };
  const ok = run('Parse Pixabay Result', { input: [{ found: true, imageUrl: 'https://pixabay.com/a.jpg', query: 'deep sea', reason: 'Seabed.', pickedBy: 'ai' }], runData: rd })[0].json;
  assert.strictEqual(ok.hasPixabay, true); assert.strictEqual(ok.imageUrl, 'https://pixabay.com/a.jpg'); assert.strictEqual(ok.imageReason, 'Seabed.');
  assert.strictEqual(run('Parse Pixabay Result', { input: [{ found: false, pickedBy: 'ai-none', reason: 'None fit.' }], runData: rd })[0].json.hasPixabay, false);
  assert.strictEqual(run('Parse Pixabay Result', { input: [{ error: { message: 'sub-workflow failed' } }], runData: rd })[0].json.hasPixabay, false);
});
test('session articles record when they were written', () => {
  assert.ok(/createdAt: Date\.now\(\)/.test(codeOf('Parse Blocks')));
  assert.ok(/createdAt: Date\.now\(\)/.test(codeOf('Approval Router')));
});
test('publishing from Telegram records the post on the session article', () => {
  const sd = { article_77: { ...russia } };
  run('Format Publish Result', { input: [{ body: { id: 2491, status: 'publish', link: 'L' } }],
    runData: { 'Decide Post Action': [[{ chatId: 77, source: 'interactive', title: 'T', action: 'create' }]] }, staticData: sd });
  assert.strictEqual(sd.article_77.postedId, 2491); assert.ok(sd.article_77.postedAt > 0);
});
test('wiring: image intent checks the newest post, then splits; images come from the picker', () => {
  const targets = (src, i = 0) => ((wf.connections[src] || {}).main || [])[i].map(e => e.node);
  assert.deepStrictEqual(targets('Is Image Intent?'), ['Fetch Newest Post']);
  assert.deepStrictEqual(targets('Fetch Newest Post'), ['Choose Image Target']);
  assert.deepStrictEqual(targets('Choose Image Target'), ['Image For Session Article?']);
  assert.deepStrictEqual(targets('Image For Session Article?', 0), ['Build Pixabay Query']);
  assert.deepStrictEqual(targets('Image For Session Article?', 1), ['Call Image Swap']);
  assert.deepStrictEqual(targets('Build Pixabay Query'), ['Pick Image']);
  assert.deepStrictEqual(targets('Pick Image'), ['Parse Pixabay Result']);
  assert.deepStrictEqual(targets('Has Pixabay Image?', 1), ['Build DALL-E Prompt']);
  assert.deepStrictEqual(targets('Is Scheduled Image?', 1), ['Already Posted?']);
  assert.ok(!wf.nodes.some(n => n.name === 'Fetch Pixabay API'), 'v23 no longer calls Pixabay itself');
  assert.strictEqual(node('Pick Image').parameters.options.waitForSubWorkflow, true);
  assert.strictEqual(node('Pick Image').onError, 'continueRegularOutput');
});
test('every Telegram node retries (07:00 run 1606 failed on one ECONNRESET)', () => {
  for (const f of [WF, SWAP_WF]) {
    const bad = JSON.parse(fs.readFileSync(f, 'utf8')).nodes.filter(n => n.type === 'n8n-nodes-base.telegram' && !(n.retryOnFail && n.maxTries >= 3)).map(n => n.name);
    assert.deepStrictEqual(bad, [], f);
  }
});

// ------------------------------------------------------------------ PromoMag Image Picker sub-workflow
const PICKER_WF = path.join(__dirname, '../../workflows/promomag/promomag-image-picker.json');
const picker = JSON.parse(fs.readFileSync(PICKER_WF, 'utf8'));
const runPicker = (name, { input = [], runData = {} } = {}) => {
  const code = picker.nodes.find(n => n.name === name).parameters.jsCode;
  const $ = (n) => ({
    first: () => { const r = runData[n]; if (!r) throw new Error('node ' + n + ' has not run'); return { json: r[0] }; },
    all: () => (runData[n] || []).map(j => ({ json: j }))
  });
  const items = input.map(j => ({ json: j }));
  return new Function('$', '$input', 'URL', code)($, { all: () => items, first: () => items[0] }, undefined);
};
const noaa = { title: "NOAA Certifies The Metals Company's Deep-Sea Mining Application",
  summary: '<p>NOAA has certified an application by The Metals Company to mine the deep seabed in the Pacific.</p>',
  imageDescription: 'Vast expanse of the Pacific Ocean with a research vessel navigating the waters under a clear blue sky.',
  userTerm: '', category: 'Environment' };
const chat = (content) => ({ choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }] });
test('picker: input is cleaned and the planner gets title, summary, scene and user term', () => {
  const p = runPicker('Prepare Picker Input', { input: [{ ...noaa, userTerm: 'Sea!' }] })[0].json;
  assert.strictEqual(p.summary.startsWith('NOAA has certified'), true); assert.strictEqual(p.userTerm, 'sea');
  assert.strictEqual(p.request.model, 'gpt-4o-mini'); assert.strictEqual(p.request.response_format.type, 'json_object');
  assert.ok(p.request.messages[1].content.includes('USER TERM: sea'));
});
test('picker: planned searches are trimmed to 3 words; the owner\'s term is always searched', () => {
  const prep = runPicker('Prepare Picker Input', { input: [{ ...noaa, userTerm: 'sea' }] })[0].json;
  const items = runPicker('Build Search Items', { input: [chat({ queries: ['Deep Sea Mining Ship', 'ocean floor', 'deep sea mining ship'] })],
    runData: { 'Prepare Picker Input': [prep] } }).map(x => x.json.query);
  assert.deepStrictEqual(items, ['deep sea mining', 'sea']);
});
test('picker: with an owner term, only photos from searches containing it are offered', () => {
  const prep = runPicker('Prepare Picker Input', { input: [{ ...noaa, userTerm: 'sea' }] })[0].json;
  const h = (id) => ({ id, tags: 't', largeImageURL: 'https://pixabay.com/' + id + '.jpg', previewURL: 'https://cdn.pixabay.com/' + id + '.jpg' });
  const c = runPicker('Collect Candidates', { input: [{ hits: [h(1)] }, { hits: [h(2), h(3)] }],
    runData: { 'Prepare Picker Input': [prep], 'Build Search Items': [{ query: 'polymetallic nodules' }, { query: 'deep sea' }] } })[0].json;
  assert.deepStrictEqual(c.candidates.map(x => x.id), [2, 3]);
  assert.ok(/identifiable person/.test(c.request.messages[0].content) && /foreign banknotes/.test(c.request.messages[0].content));
});
test('picker: planner down falls back to scene words (NOAA got "vast expanse pacific" before)', () => {
  const prep = runPicker('Prepare Picker Input', { input: [noaa] })[0].json;
  const items = runPicker('Build Search Items', { input: [{ error: { message: '429' } }], runData: { 'Prepare Picker Input': [prep] } });
  assert.deepStrictEqual(items.map(x => x.json.query), ['pacific ocean research']); assert.strictEqual(items[0].json.plannedBy, 'fallback');
});
const hit = (id, tags) => ({ id, tags, largeImageURL: 'https://pixabay.com/get/' + id + '_1280.jpg', previewURL: 'https://cdn.pixabay.com/' + id + '_150.jpg' });
test('picker: results are interleaved (best of each search first), de-duplicated and capped at 9', () => {
  const prep = runPicker('Prepare Picker Input', { input: [noaa] })[0].json;
  const searches = [{ query: 'deep sea mining' }, { query: 'ocean floor' }, { query: 'research ship' }];
  const res = [{ hits: [hit(1, 'ship'), hit(2, 'sea'), hit(3, 'x'), hit(4, 'x')] }, { hits: [hit(2, 'sea'), hit(5, 'seabed'), hit(6, 'x'), hit(7, 'x')] },
    { error: { message: 'timeout' } }];
  const c = runPicker('Collect Candidates', { input: res, runData: { 'Prepare Picker Input': [prep], 'Build Search Items': searches } })[0].json;
  assert.deepStrictEqual(c.candidates.map(x => x.id), [1, 2, 5, 3, 6, 4, 7]);
  assert.strictEqual(c.candidates[2].query, 'ocean floor'); assert.strictEqual(c.hasCandidates, true);
  const imgs = c.request.messages[1].content.filter(p => p.type === 'image_url');
  assert.strictEqual(imgs.length, 7); assert.strictEqual(imgs[0].image_url.detail, 'low'); assert.ok(imgs[0].image_url.url.includes('cdn.pixabay.com'));
  assert.strictEqual(c.request.model, 'gpt-4o'); assert.ok(/choice 0/.test(c.request.messages[0].content));
  const none = runPicker('Collect Candidates', { input: [{ hits: [] }], runData: { 'Prepare Picker Input': [prep], 'Build Search Items': [{ query: 'x' }] } })[0].json;
  assert.strictEqual(none.hasCandidates, false);
});
test('picker: tag rules drop illustrations, euro notes and animals unless the story is about them', () => {
  const prep = runPicker('Prepare Picker Input', { input: [{ title: 'FCA Withdraws Defence of Car Finance Scheme', summary: 'UK motorists.' }] })[0].json;
  const hs = [{ id: 1, tags: 'toy-car, euro, banknote', largeImageURL: 'a' }, { id: 2, tags: 'piggy bank, illustration', largeImageURL: 'b' },
    { id: 3, tags: 'manta, wildlife, sea', largeImageURL: 'c' }, { id: 4, tags: 'car, dealership, pound', largeImageURL: 'd' }];
  const c = runPicker('Collect Candidates', { input: [{ hits: hs }], runData: { 'Prepare Picker Input': [prep], 'Build Search Items': [{ query: 'car finance' }] } })[0].json;
  assert.deepStrictEqual(c.candidates.map(x => x.id), [4]);
  const eu = runPicker('Prepare Picker Input', { input: [{ title: 'Eurozone inflation falls', summary: 'The euro rose.' }] })[0].json;
  const e = runPicker('Collect Candidates', { input: [{ hits: hs }], runData: { 'Prepare Picker Input': [eu], 'Build Search Items': [{ query: 'x' }] } })[0].json;
  assert.ok(e.candidates.some(x => x.id === 1));
});
test('picker: the model\'s choice is used; 0 means none; failures fall back to the top result', () => {
  const prep = runPicker('Prepare Picker Input', { input: [noaa] })[0].json;
  const coll = { candidates: [{ n: 1, id: 1, query: 'a', tags: 't1', imageUrl: 'u1' }, { n: 2, id: 5, query: 'b', tags: 't2', imageUrl: 'u2' }], queries: ['a', 'b'], plannedBy: 'ai' };
  const rd = { 'Collect Candidates': [coll], 'Prepare Picker Input': [prep] };
  const two = runPicker('Finalise Pick', { input: [chat({ choice: 2, reason: 'Shows the seabed.' })], runData: rd })[0].json;
  assert.deepStrictEqual([two.found, two.imageUrl, two.query, two.pickedBy, two.reason], [true, 'u2', 'b', 'ai', 'Shows the seabed.']);
  const zero = runPicker('Finalise Pick', { input: [chat({ choice: 0, reason: 'All are beaches.' })], runData: rd })[0].json;
  assert.deepStrictEqual([zero.found, zero.pickedBy], [false, 'ai-none']);
  const failed = runPicker('Finalise Pick', { input: [{ error: { message: 'Invalid image URL' } }], runData: rd })[0].json;
  assert.deepStrictEqual([failed.found, failed.imageUrl, failed.pickedBy], [true, 'u1', 'fallback']);
  const odd = runPicker('Finalise Pick', { input: [chat({ choice: 7 })], runData: rd })[0].json;
  assert.strictEqual(odd.imageUrl, 'u1');
  const withTerm = runPicker('Finalise Pick', { input: [chat({ choice: 0 })],
    runData: { ...rd, 'Prepare Picker Input': [{ ...prep, userTerm: 'sea' }] } })[0].json;
  assert.strictEqual(withTerm.found, true, 'an owner request always gets an image');
  const empty = runPicker('Finalise Pick', { input: [{ hasCandidates: false }], runData: { ...rd, 'Collect Candidates': [{ candidates: [], queries: ['zzz'] }] } })[0].json;
  assert.deepStrictEqual([empty.found, empty.reason], [false, 'No Pixabay results for: zzz']);
});
test('picker wiring, error handling and no real key in git', () => {
  const t = (src, i = 0) => ((picker.connections[src] || {}).main || [])[i].map(e => e.node);
  assert.deepStrictEqual(t('Called by PromoMag'), ['Prepare Picker Input']);
  assert.deepStrictEqual(t('Plan Searches'), ['Build Search Items']);
  assert.deepStrictEqual(t('Search Pixabay'), ['Collect Candidates']);
  assert.deepStrictEqual(t('Any Candidates?', 0), ['Pick Best Image']);
  assert.deepStrictEqual(t('Any Candidates?', 1), ['Finalise Pick']);
  assert.deepStrictEqual(t('Pick Best Image'), ['Finalise Pick']);
  for (const n of ['Plan Searches', 'Search Pixabay', 'Pick Best Image']) {
    const x = picker.nodes.find(v => v.name === n);
    assert.strictEqual(x.onError, 'continueRegularOutput', n); assert.ok(x.retryOnFail, n);
  }
  assert.ok(picker.nodes.find(v => v.name === 'Search Pixabay').parameters.url.includes('key=REDACTED_API_KEY'));
  const v23Ref = node('Pick Image').parameters.workflowId.value;
  const swapRef = JSON.parse(fs.readFileSync(SWAP_WF, 'utf8')).nodes.find(n => n.name === 'Pick Image').parameters.workflowId.value;
  assert.strictEqual(v23Ref, swapRef);
  if (picker.id) assert.strictEqual(v23Ref, picker.id, 'callers point at the picker workflow');
});

// ------------------------------------------------------------------ Image Swap sub-workflow
const swap = JSON.parse(fs.readFileSync(SWAP_WF, 'utf8'));
const runSwap = (name, { input = [], runData = {}, staticData = {} } = {}) => {
  const code = swap.nodes.find(n => n.name === name).parameters.jsCode;
  const $ = (n) => ({ first: () => ({ json: (runData[n] || [[{}]])[0][0] }) });
  const items = input.map(j => ({ json: j }));
  return new Function('$', '$input', '$getWorkflowStaticData', 'URL', code)($, { all: () => items, first: () => items[0] }, () => staticData, undefined);
};
const recent = { body: [
  { id: 2491, status: 'publish', title: { rendered: 'UK Accuses Russia of Cyberattack on Energy Sector, Sanctions FSB Center 16' }, featured_media: 2490, excerpt: { rendered: '<p>The UK accused Russia&#8217;s FSB.</p>' } },
  { id: 2488, status: 'publish', title: { rendered: 'Gotye Sues Doechii for $10 Million Over Sample Dispute' }, featured_media: 2487 },
  { id: 2483, status: 'publish', title: { rendered: 'Trump Signs Memo to Enhance Cybersecurity with AI' }, featured_media: 2482 }] };
test('image swap: filler words stripped, targets passed through, no term needed', () => {
  const r = runSwap('Normalise Request', { input: [{ chatId: 1, query: 'change to cyber', imageTitleHint: 'trump' }] })[0].json;
  assert.strictEqual(r.query, 'cyber'); assert.strictEqual(r.titleHint, 'trump'); assert.strictEqual(r.valid, true);
  const e = runSwap('Normalise Request', { input: [{ chatId: 1, query: '', imageTitleHint: 'noaa' }] })[0].json;
  assert.strictEqual(e.valid, true); assert.strictEqual(e.query, '');
});
test('image swap: title hint picks the matching post and hands it to the picker', () => {
  const c = runSwap('Select Post', { input: [recent], runData: { 'Normalise Request': [[{ chatId: 1, query: 'sea', titleHint: 'russia' }]] } })[0].json;
  assert.strictEqual(c.ok, true); assert.strictEqual(c.postId, 2491); assert.strictEqual(c.title, c.postTitle);
  assert.strictEqual(c.summary, "The UK accused Russia's FSB."); assert.strictEqual(c.userTerm, 'sea');
});
test('image swap: no hint takes the newest; an unmatched hint says so; a post ID reads that post', () => {
  assert.strictEqual(runSwap('Select Post', { input: [recent], runData: { 'Normalise Request': [[{ chatId: 1, query: '', titleHint: '' }]] } })[0].json.postId, 2491);
  const d = runSwap('Select Post', { input: [recent], runData: { 'Normalise Request': [[{ chatId: 1, query: 'x', titleHint: 'banana' }]] } })[0].json;
  assert.strictEqual(d.ok, false); assert.ok(/No recent post has "banana"/.test(d.reason));
  assert.ok(/posts\/' \+ \$json\.postId/.test(swap.nodes.find(n => n.name === 'Fetch Latest Post').parameters.url));
  assert.ok(swap.nodes.find(n => n.name === 'Fetch Latest Post').parameters.url.includes('excerpt'));
  const p = runSwap('Select Post', { input: [{ body: recent.body[2] }], runData: { 'Normalise Request': [[{ chatId: 1, query: '', postId: 2483, titleHint: '' }]] } })[0].json;
  assert.strictEqual(p.postId, 2483);
});
test('image swap: the picker\'s image is offered with its reason; no image explains why', () => {
  const post = { ok: true, chatId: 1, postId: 2502, postTitle: 'NOAA Certifies Deep-Sea Mining', postStatus: 'publish', previousMediaId: 2501 };
  const sd = {};
  const c = runSwap('Prepare Candidate', { input: [{ found: true, imageUrl: 'https://pixabay.com/a.jpg', query: 'deep sea', reason: 'Shows the seabed.' }],
    runData: { 'Select Post': [[post]] }, staticData: sd })[0].json;
  assert.deepStrictEqual([c.ok, c.postId, c.imageUrl, c.why, c.query], [true, 2502, 'https://pixabay.com/a.jpg', 'Shows the seabed.', 'deep sea']);
  assert.strictEqual(sd.imageSwapToken_1, c.confirmToken);
  const n = runSwap('Prepare Candidate', { input: [{ found: false, reason: 'All the photos were beaches.' }], runData: { 'Select Post': [[post]] } })[0].json;
  assert.strictEqual(n.ok, false); assert.ok(/beaches/.test(n.reason) && /for 2502/.test(n.reason));
  assert.strictEqual(runSwap('Prepare Candidate', { input: [{ error: { message: 'x' } }], runData: { 'Select Post': [[post]] } })[0].json.ok, false);
});
test('image swap wiring: post first, then the picker; no Pixabay call of its own', () => {
  const t = (src, i = 0) => ((swap.connections[src] || {}).main || [])[i].map(e => e.node);
  assert.deepStrictEqual(t('Fetch Latest Post'), ['Select Post']);
  assert.deepStrictEqual(t('Post Found?', 0), ['Pick Image']);
  assert.deepStrictEqual(t('Post Found?', 1), ['Send No Candidate']);
  assert.deepStrictEqual(t('Pick Image'), ['Prepare Candidate']);
  assert.ok(!swap.nodes.some(n => n.name === 'Fetch Pixabay'));
  const names = new Set(swap.nodes.map(n => n.name));
  for (const [s, c] of Object.entries(swap.connections)) { assert.ok(names.has(s), s); for (const outs of Object.values(c)) for (const o of outs) for (const e of o || []) assert.ok(names.has(e.node), s + ' -> ' + e.node); }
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
