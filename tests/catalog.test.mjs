import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULTS, ROUTES, SCOPE_LABELS, groupPapers, filterPapers, normalizeSearch, sortPapers, readState, stateQuery, resourcesFor, trainingValue, bibtexFor, markdownFor, paperKey } from '../assets/catalog.mjs';

const data = JSON.parse(readFileSync(new URL('../data/papers.json', import.meta.url)));
const metadata = JSON.parse(readFileSync(new URL('../data/paper_details.json', import.meta.url)));
const papers = groupPapers(data.entries, metadata.papers);
const select = filters => filterPapers(papers, filters);

test('all contributions survive paper-level grouping', () => {
  assert.equal(papers.length, 80);
  assert.equal(data.entries.length, 95);
  assert.equal(papers.reduce((n, p) => n + p.entries.length, 0), data.entry_count);
  assert.equal(new Set(data.entries.map(e => e.id)).size, data.entry_count);
});

test('every paper has a concise, sourced, reviewed summary and controlled task tags', () => {
  assert.deepEqual(Object.keys(metadata.papers).sort(), papers.map(p => p.key).sort());
  for (const paper of papers) {
    const d = paper.detail;
    assert.ok(d.summary.split(/\s+/).length >= 12 && d.summary.split(/\s+/).length <= 40, paper.key);
    assert.ok(d.tasks.length > 0 && d.tasks.every(t => metadata.task_vocabulary.includes(t)));
    assert.equal(new Set(d.tasks).size, d.tasks.length);
    assert.match(d.reviewed_on, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(d.evidence.includes('Abstract'));
    assert.match(d.source_url, /^https:\/\//);
    if (paper.arxiv_id) {
      const source = new URL(d.source_url);
      assert.equal(source.origin, 'https://arxiv.org');
      const match = source.pathname.match(/^\/(?:abs|html|pdf)\/(\d{4}\.\d{4,5})v\d+$/);
      assert.equal(match?.[1], paper.arxiv_id);
    } else {
      assert.ok([paper.paper_url, paper.paper_url + '.pdf'].includes(d.source_url));
    }
    assert.equal(d.published_on.slice(0, 7), paper.date.split('/').reverse().join('-'));
    assert.match(d.added.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(d.added.commit, /^[a-f0-9]{40}$/);
  }
});

test('contribution descriptions are concise, distinct within each paper, and searchable', () => {
  for (const paper of papers) {
    for (const entry of paper.entries) {
      const words = entry.description.split(/\s+/).length;
      assert.ok(words >= 12 && words <= 40, entry.id);
    }
    assert.equal(new Set(paper.entries.map(e => e.description)).size, paper.entries.length, paper.key);
  }
  assert.equal(select({ search: 'Harmonic RoPE', type: 'mitigation' })[0].key, '2503.15871');
  const tdpo = data.entries.find(e => e.name === 'Video-thinking (TDPO)');
  assert.ok(tdpo.description.includes('thinking-based direct preference optimization'));
  assert.ok(metadata.papers['2503.19622'].summary.includes('thinking-based'));
});

test('contribution types match the reviewed catalog totals', () => {
  for (const type of ['benchmark', 'mitigation', 'analysis']) {
    assert.equal(select({ type }).reduce((n, p) => n + p.matches.length, 0), data[type + '_count']);
  }
});

test('filters cannot borrow training status from a different contribution', () => {
  assert.equal(select({ type: 'benchmark', training: 'yes' }).length, 0);
  assert.equal(select({ type: 'benchmark', training: 'no' }).length, 0);
  assert.equal(select({ type: 'benchmark', training: 'na' }).length, 36);
  const result = select({ search: 'DINO-HEAL', type: 'mitigation', training: 'yes' });
  assert.equal(result.length, 1);
  assert.equal(result[0].matches.length, 1);
  assert.equal(result[0].entries.length, 2);
});

test('all metadata filters can be combined on a real contribution', () => {
  const target = data.entries.find(e => e.name === 'DINO-HEAL');
  const f = Object.fromEntries(['type', 'mechanism', 'category', 'subtype', 'venue'].map(k => [k, target[k]]));
  const result = select({ ...f, year: String(target.year), resource: 'code', training: 'yes', task: 'Motion Understanding' });
  assert.equal(result.length, 1);
  assert.equal(result[0].key, '2412.03735');
});

test('all query terms match independently and case-insensitively', () => {
  assert.ok(select({ search: 'temporal DINO' }).some(p => p.key === '2412.03735'));
  assert.deepEqual(select({ search: 'temporal DINO' }).map(p => p.key), select({ search: 'dino TEMPORAL' }).map(p => p.key));
  assert.equal(select({ search: 'DINO nonexistentzz' }).length, 0);
});

test('VideoLLM spelling variants have identical results', () => {
  const variants = ['VideoLLMs', 'video llm', 'Vid-LLM', 'Video-LLMs', 'video large language models'];
  for (const term of variants) {
    assert.equal(normalizeSearch(term), 'videollm');
    assert.deepEqual(select({ search: term }).map(p => p.key), select({ search: variants[0] }).map(p => p.key));
  }
});

test('old method names remain searchable but current training flags win', () => {
  const vissres = select({ search: 'STSCD' });
  assert.equal(vissres.length, 1);
  assert.equal(vissres[0].entries[0].name, 'ViSSRes');
  assert.equal(trainingValue(vissres[0].entries[0]), 'no');
  assert.equal(select({ search: 'STSCD', training: 'yes' }).length, 0);
  assert.equal(select({ search: 'VideoPLR' })[0].entries[0].name, 'Video-DPL');
});

test('contribution aliases are searchable only within matching contributions', () => {
  const benchmark = { ...data.entries.find(e => e.type === 'benchmark'),
    title: 'A neutral paper title', name: 'Current dataset', description: 'Dataset description',
    aliases: ['LegacyDatasetName'] };
  const method = { ...benchmark, id: 'alias-test-method', type: 'mitigation',
    name: 'Current method', description: 'Method description', training_free: '\u2714',
    aliases: ['LegacyMethodName'] };
  const grouped = groupPapers([benchmark, method], {});
  assert.equal(filterPapers(grouped, { search: 'legacydatasetname', type: 'benchmark' }).length, 1);
  assert.equal(filterPapers(grouped, { search: 'LegacyMethodName', type: 'mitigation' }).length, 1);
  assert.equal(filterPapers(grouped, { search: 'LegacyMethodName', type: 'benchmark' }).length, 0);
  assert.equal(filterPapers(grouped, { search: 'LegacyDatasetName', type: 'mitigation' }).length, 0);
  assert.equal(filterPapers(grouped, { search: 'LegacyDatasetName' }).length, 1);
  const noAliases = { ...benchmark };
  delete noAliases.aliases;
  assert.equal(filterPapers(groupPapers([noAliases], {}), { search: 'Current dataset' }).length, 1);
});

test('missing resource filters and resource merging are consistent', () => {
  for (const p of select({ resource: 'code' })) assert.ok(resourcesFor(p).some(r => r.kind === 'code'));
  for (const p of select({ resource: 'missing-code' })) assert.ok(p.matches.every(e => !e.resources.code));
  const sample = select({ search: '2412.03735' })[0];
  const links = resourcesFor(sample);
  assert.equal(links.length, new Set(links.map(r => r.kind + r.url)).size);
});

test('resource links do not leak across nonmatching contributions', () => {
  const sample = structuredClone(data.entries.find(e => e.type === 'benchmark'));
  const other = { ...sample, id: 'test-method', type: 'mitigation', training_free: '\u2714', resources: { ...sample.resources, code: 'https://example.com/method' } };
  sample.resources.code = null;
  const grouped = groupPapers([sample, other], metadata.papers);
  assert.equal(filterPapers(grouped, { type: 'benchmark', resource: 'code' }).length, 0);
  assert.ok(!resourcesFor(filterPapers(grouped, { type: 'benchmark' })[0]).some(r => r.kind === 'code'));
});

test('sorting is chronological, stable, and does not mutate the input', () => {
  const snapshot = papers.map(p => p.key);
  const old = sortPapers(papers, 'oldest');
  const recent = sortPapers(papers, 'newest');
  assert.equal(old[0].key, '2303.02961');
  assert.equal(recent[0].key, '2611.36990');
  assert.deepEqual(papers.map(p => p.key), snapshot);
  const titles = sortPapers(papers, 'title').map(p => p.title);
  assert.deepEqual(titles, [...titles].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));
});

test('recently added uses repository history, not publication date', () => {
  const results = sortPapers(papers, 'added');
  assert.deepEqual(new Set(results.slice(0, 4).map(p => p.key)),
    new Set(['2611.04728', '2611.36990', '2611.24267', '2611.26972']));
  assert.equal(results[0].detail.added.date, metadata.papers['2611.36990'].added.date);
  const a = { ...papers[0], key: 'old-recent', detail: { published_on: '2020-01', added: { date: '2026-10-01' } } };
  const b = { ...papers[0], key: 'new-earlier', detail: { published_on: '2026-09', added: { date: '2026-09-01' } } };
  const unknown = { ...a, key: 'unknown', detail: { published_on: '2026-10' } };
  assert.deepEqual(sortPapers([b, unknown, a], 'added').map(p => p.key), ['old-recent', 'new-earlier', 'unknown']);
});

test('shared URLs round-trip every filter, sort, view, and tab', () => {
  const f = { ...DEFAULTS, search: 'video llm A&B', task: 'Video QA', route: 'Decoding', scope: 'direct', type: 'mitigation', mechanism: 'Dynamic Distortion', category: 'Spatiotemporal Dynamics', subtype: 'Event Misordering', training: 'yes', venue: 'CVPR 2025', year: '2024', resource: 'code', sort: 'added', view: 'cards', tab: 'guide' };
  assert.deepEqual(readState(stateQuery(f)), f);
  assert.equal(stateQuery(DEFAULTS), '');
  assert.equal(readState('?sort=bad&view=bad&tab=bad').sort, 'newest');
  assert.equal(readState('?resource=missing-code').resource, 'missing-code');
});

test('technical routes are controlled, evidence-backed, and contribution-specific', () => {
  for (const entry of data.entries) {
    if (entry.type !== 'mitigation') {
      assert.equal(entry.routes, undefined);
      continue;
    }
    assert.ok(entry.routes.length && entry.routes.every(r => ROUTES.includes(r)), entry.name);
    assert.equal(new Set(entry.routes).size, entry.routes.length);
    assert.equal(entry.routes.includes('Training'), trainingValue(entry) === 'no', entry.name);
    assert.ok(metadata.papers[paperKey(entry)].source_url);
  }
  assert.equal(select({ type: 'benchmark', route: 'Training' }).length, 0);
  assert.equal(select({ training: 'yes', route: 'Training' }).length, 0);
  assert.equal(select({ search: 'DINO-HEAL', route: 'Grounding' })[0].matches.length, 1);
  assert.ok(select({ search: 'TriCD', route: 'Decoding', training: 'no' }).length);
  assert.equal(select({ route: 'Unknown' }).length, 0);
});

test('relevance judgments retain evidence and leave related-work decisions pending', () => {
  for (const paper of papers) {
    const review = paper.detail.scope_review;
    assert.ok(Object.hasOwn(SCOPE_LABELS, review.scope));
    assert.ok(review.reason && review.evidence.includes('Abstract'));
    assert.match(review.source_url, /^https:\/\//);
    assert.match(review.reviewed_on, /^\d{4}-\d{2}-\d{2}$/);
    const expected = paper.key === '2405.13382' ? 'retain-original-survey' :
      (review.scope === 'related' ? 'pending-manual-review' : 'retain');
    assert.equal(review.decision, expected);
  }
  assert.equal(select({ scope: 'related' }).length, 8);
  assert.equal(select({ scope: 'direct' }).length + select({ scope: 'broader' }).length + select({ scope: 'related' }).length, papers.length);
  for (const key of ['2501.00584', '2604.20937', '2601.07761', '2604.20473']) {
    assert.equal(metadata.papers[key].scope_review.scope, 'broader', key);
  }
  assert.equal(select({ scope: 'unknown' }).length, 0);
  const missing = structuredClone(papers[0]);
  delete missing.detail.scope_review;
  assert.equal(filterPapers([missing], { scope: 'direct' }).length, 0);
  assert.equal(filterPapers([missing], { scope: 'unreviewed' }).length, 1);
});

test('reading guide uses the verified thinking-based TDPO definition', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('thinking-based direct preference optimization'));
  assert.ok(!html.includes('temporal preference optimization'));
});

test('empty and unknown queries do not silently show all papers', () => {
  assert.equal(select({ venue: 'Unknown venue' }).length, 0);
  assert.equal(select({ subtype: 'Unknown subtype' }).length, 0);
  assert.equal(select({ task: 'Unknown task' }).length, 0);
  assert.equal(select({ search: '   ' }).length, papers.length);
  assert.equal(select({ search: '---' }).length, 0);
  assert.equal(select({ search: '\u4e2d\u6587' }).length, 0);
});

test('citations retain identity and do not invent venue metadata', () => {
  const p = papers.find(p => p.key === '2412.03735');
  const bib = bibtexFor(p);
  assert.ok(bib.includes('archivePrefix = {arXiv}'));
  assert.ok(bib.includes(p.detail.authors[0]));
  assert.ok(!bib.includes('journal =') && !bib.includes('booktitle ='));
  assert.ok(markdownFor(p).includes(p.paper_url));
  const special = { ...p, title: 'A & B: 50% {test}_$' };
  assert.ok(bibtexFor(special).includes('A \\& B: 50\\% \\{test\\}\\_\\$'));
});

test('November additions retain verified scope, training requirements, and resources', () => {
  const arp = select({ search: 'ARP-CD', type: 'mitigation', training: 'yes', route: 'Decoding' });
  assert.equal(arp.length, 1);
  assert.equal(arp[0].key, '2610.19728');
  assert.equal(arp[0].detail.scope_review.scope, 'direct');
  assert.equal(arp[0].entries[0].resources.code, null);
  assert.equal(select({ search: 'OmniCapBench' }).length, 0);
  assert.equal(select({ search: 'OmniCapBench', training: 'yes' }).length, 0);
  for (const id of ['2610.33807', '2610.31466', '2610.28829', '2610.26069', '2610.26275']) {
    assert.ok(!papers.some(p => p.key === id), id);
  }
});

test('strict benchmark scope keeps named datasets searchable and detection correctly typed', () => {
  for (const [oldName, newName] of [['KPM-Bench', 'KPM-HA'], ['Vript', 'Vript-HAL'],
    ['FactVC', 'ActivityNet-Fact / YouCook2-Fact'], ['DualFact', 'YouCook3-Fact / CraftBench-Fact']]) {
    assert.ok(select({ search: oldName, type: 'benchmark' }).some(p => p.matches.some(e => e.name === newName)), oldName);
  }
  assert.equal(select({ search: 'VideoHEDGE', type: 'benchmark' }).length, 0);
  assert.equal(select({ search: 'VideoHEDGE', type: 'analysis' }).length, 1);
  for (const key of ['2609.29607', '2609.36628']) {
    assert.equal(select({ search: key, type: 'benchmark' }).length, 0);
    assert.equal(select({ search: key, type: 'mitigation' }).length, 1);
  }
});

test('original-survey benchmarks remain ordinary searchable contributions', () => {
  for (const name of ['OVBench', 'VideoHallu', 'RoadSocial']) {
    const exact = select({ search: name, type: 'benchmark' }).filter(p => p.matches.some(e => e.name === name));
    assert.equal(exact.length, 1);
  }
  for (const key of ['2501.00584', '2505.01481']) {
    assert.equal(select({ search: key, type: 'benchmark' }).length, 1);
    assert.equal(select({ search: key, type: 'mitigation' }).length, 1);
  }
  assert.equal(metadata.papers['2503.21459'].added.date, '2026-08-05');
});

test('previous contributor resources and exclusions are preserved', () => {
  const motion = papers.find(p => p.key === '2606.23061');
  assert.ok(motion.detail.source_url.endsWith('v2'));
  assert.ok(motion.detail.summary.includes('Perceive-Parse-Verify'));
  assert.ok(motion.entries.every(e => e.resources.code === 'https://github.com/Leocoding0971/MotionHalluc'));
  assert.ok(motion.entries.every(e => e.resources.dataset === 'https://huggingface.co/datasets/motionhalluc/MotionHalluc'));
  assert.ok(papers.find(p => p.key === '2609.21521').detail.source_url.endsWith('v2'));
  const distraction = data.entries.find(e => e.name === 'DistractionBench');
  assert.equal(distraction.resources.code, 'https://github.com/lab-flair/video-llm-boe');
  assert.equal(distraction.resources.dataset, 'https://huggingface.co/datasets/lab-flair/VideoLLM-BoE');
  assert.ok(!data.entries.some(e => ['2605.08974', '2609.35368', '2609.34330', '2609.12818', '2609.03756'].includes(e.arxiv_id)));
  assert.ok(data.entries.every(e => metadata.papers[paperKey(e)]));
});
