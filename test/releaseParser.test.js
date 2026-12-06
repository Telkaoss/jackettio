import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRelease, matchEpisode, titleMatches, findEpisodeFile, locateEpisodeFile, applySeasonInference, absoluteEpisodeNumber} from '../src/lib/releaseParser.js';

const parse = (name) => {
  const {seasons, episodes, complete} = parseRelease(name);
  return {seasons, episodes, complete};
};

test('parses season and episode formats', () => {
  assert.deepEqual(parse('Show.S01E05.1080p.WEB-DL.x264.mkv'), {seasons: [1], episodes: [5], complete: false});
  assert.deepEqual(parse('show.s1e5.hdtv'), {seasons: [1], episodes: [5], complete: false});
  assert.deepEqual(parse('Show S01 E05 1080p'), {seasons: [1], episodes: [5], complete: false});
  assert.deepEqual(parse('Show.S01E05-E07.1080p'), {seasons: [1], episodes: [5, 6, 7], complete: false});
  assert.deepEqual(parse('Show.S01E05-07.1080p'), {seasons: [1], episodes: [5, 6, 7], complete: false});
  assert.deepEqual(parse('Show S01E05E06 720p'), {seasons: [1], episodes: [5, 6], complete: false});
  assert.deepEqual(parse('Show 3x02 2160p'), {seasons: [3], episodes: [2], complete: false});
  assert.deepEqual(parse('Show 1x05-1x07'), {seasons: [1], episodes: [5, 6, 7], complete: false});
  assert.deepEqual(parse('Show.S02E01.DDP5.1.H.264'), {seasons: [2], episodes: [1], complete: false});
});

test('parses season packs', () => {
  assert.deepEqual(parse('Show S02 1080p BluRay'), {seasons: [2], episodes: [], complete: false});
  assert.deepEqual(parse('Show S01-S03 1080p'), {seasons: [1, 2, 3], episodes: [], complete: false});
  assert.deepEqual(parse('Show Season 1-3 Complete 1080p'), {seasons: [1, 2, 3], episodes: [], complete: true});
  assert.deepEqual(parse('Show Seasons 01-03 1080p'), {seasons: [1, 2, 3], episodes: [], complete: false});
  assert.deepEqual(parse('Show 2nd Season - 05 [1080p]'), {seasons: [2], episodes: [5], complete: false});
  assert.deepEqual(parse('Show.Complete.Series.1080p'), {seasons: [], episodes: [], complete: true});
});

test('parses anime numbering without confusing codecs, resolutions and years', () => {
  assert.deepEqual(parse('[SubsPlease] Frieren - 28 (1080p) [ABCDEF12].mkv').episodes, [28]);
  assert.deepEqual(parse('Show - 01v2 [1080p]').episodes, [1]);
  assert.deepEqual(parse('Show [01-12] [1080p]').episodes.length, 12);
  assert.deepEqual(parse('[Sergio00166] JoJo\'s Bizarre Adventure 001-190 (BD 1080p AV1 OPUS)').episodes.length, 190);
  assert.deepEqual(parse('Show 2019 1080p x265 10bit AAC5.1').episodes, []);
  assert.deepEqual(parse('05.mkv').episodes, [5]);
});

test('extracts the title', () => {
  assert.equal(parseRelease('[Reaktor] JoJo\'s Bizarre Adventure - Stardust Crusaders S02 [1080p]').title, 'jojos bizarre adventure stardust crusaders');
  assert.equal(parseRelease('Doctor Who 2005 S13E01').title, 'doctor who');
  assert.equal(parseRelease('1923 S02E03 1080p').title, '1923');
});

test('titleMatches', () => {
  const name = 'The Lord of the Rings: The Rings of Power';
  assert.ok(titleMatches('the lord of the rings the rings of power', [name]));
  assert.ok(titleMatches('jojos bizarre adventure stardust crusaders', ['JoJo\'s Bizarre Adventure']));
  assert.ok(titleMatches('daredevil', ['Marvel\'s Daredevil']) === false);
  assert.ok(titleMatches('agents of shield', ['Marvel\'s Agents of S.H.I.E.L.D.']) === false);
  assert.ok(titleMatches('agents of s h i e l d', ['Marvel\'s Agents of S.H.I.E.L.D.']));
  assert.ok(!titleMatches('the office', ['Ozark']));
  assert.ok(!titleMatches('', ['Ozark']));
});

// Torrents from the Nuvio screenshots: The Rings of Power S2E2 and JoJo S3E18
test('screenshot: The Rings of Power S2E2 rejects season 3 releases', () => {
  const target = {season: 2, episode: 2, absoluteEpisode: 10};
  const m = (name) => matchEpisode(parseRelease(name), target);
  assert.equal(m('The Lord of the Rings The Rings of Power S03 Season 3 1080p WEBRip AAC5.1 10bits x265-Rapta'), false);
  assert.equal(m('The Lord of the Rings The Rings of Power S03E02 The Gift of Men 1080p AMZN WEB-DL DDP5 1'), false);
  assert.equal(m('The Lord of the Rings The Rings of Power S03E06 1080p WEB H264-CAKES'), false);
  assert.equal(m('The Lord of the Rings The Rings of Power S03E02 1080p HEVC x265-MeGusta EZTV'), false);
  assert.equal(m('The Lord of the Rings The Rings of Power S02E02 1080p HEVC x265-MeGusta'), 'episode');
  assert.equal(m('The.Lord.of.the.Rings.The.Rings.of.Power.S02.COMPLETE.2160p.AMZN.WEB-DL'), 'pack');
});

test('screenshot: JoJo S3E18 rejects other parts and episodes', () => {
  const target = {season: 3, episode: 18, absoluteEpisode: 92};
  const m = (name) => matchEpisode(parseRelease(name), target);
  assert.equal(m('[Reaktor] JoJo\'s Bizarre Adventure - Stardust Crusaders S02 [1080p][x265][10-bit]'), false);
  assert.equal(m('JoJo\'s Bizarre Adventure - S05E18'), false);
  assert.equal(m('JoJo\'s Bizarre Adventure S03 MULTi 1080p WEB AV1 AAC -Tsundere-Raws (NF)'), 'pack');
  assert.equal(m('[Sergio00166] JoJo\'s Bizarre Adventure 001-190 (BD 1080p AV1 OPUS) [Dual Audio]'), 'pack');
  // Episode number without season: kept as unverified ("relative"), the files decide
  assert.equal(m('[Grp] JoJo\'s Bizarre Adventure - 18 [1080p]'), 'relative');
  assert.equal(m('[Grp] JoJo\'s Bizarre Adventure - 19 [1080p]'), false);
  assert.equal(m('[Grp] JoJo\'s Bizarre Adventure - 92 [1080p]'), 'episode');
  assert.equal(m('JoJo\'s Bizarre Adventure Diamond is Unbreakable [1080p]'), 'unknown');
});

test('absoluteEpisodeNumber skips specials', () => {
  const episodes = [
    {season: 0, episode: 1},
    ...Array.from({length: 26}, (_, i) => ({season: 1, episode: i + 1})),
    ...Array.from({length: 48}, (_, i) => ({season: 2, episode: i + 1})),
    ...Array.from({length: 39}, (_, i) => ({season: 3, episode: i + 1}))
  ];
  assert.equal(absoluteEpisodeNumber(episodes, 3, 18), 92);
  assert.equal(absoluteEpisodeNumber(episodes, 1, 1), 1);
  assert.equal(absoluteEpisodeNumber(episodes, 9, 1), 0);
});

test('findEpisodeFile picks the right file or nothing', () => {
  const pack = (season, count, fmt) => Array.from({length: count}, (_, i) => ({
    name: fmt(season, i + 1), size: 1e9 + i
  }));
  const sxe = (s, e) => `Show.S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}.1080p.WEB-DL.x264.mkv`;

  // The old matcher returned S01E05 here ("108" found in "1080p")
  const withoutE08 = pack(1, 10, sxe).filter(f => !f.name.includes('E08'));
  assert.equal(findEpisodeFile(withoutE08, {season: 1, episode: 8}), false);
  assert.equal(findEpisodeFile(pack(1, 10, sxe), {season: 1, episode: 8}).name, sxe(1, 8));

  // Wrong season pack
  assert.equal(findEpisodeFile(pack(2, 10, sxe), {season: 1, episode: 3}), false);

  // Lower case and NxM names
  assert.equal(findEpisodeFile([{name: 'show.s01e05.1080p.mkv', size: 1}], {season: 1, episode: 5}).name, 'show.s01e05.1080p.mkv');
  const nxm = [1, 2, 3].flatMap(s => pack(s, 12, (s, e) => `Show ${s}x${String(e).padStart(2, '0')} 2160p.mkv`));
  assert.equal(findEpisodeFile(nxm, {season: 3, episode: 2}).name, 'Show 3x02 2160p.mkv');
  assert.equal(findEpisodeFile(nxm, {season: 2, episode: 16}), false);

  // Season from folders
  const folders = [
    {name: 'Episode 04.mkv', path: 'Show/Season 1/Episode 04.mkv', size: 2},
    {name: 'Episode 04.mkv', path: 'Show/Season 2/Episode 04.mkv', size: 1}
  ];
  assert.equal(findEpisodeFile(folders, {season: 2, episode: 4}).path, 'Show/Season 2/Episode 04.mkv');

  // Season from the torrent name, anime file names
  const animeSeason = pack(3, 39, (s, e) => `[Grp] JoJo - ${String(e).padStart(2, '0')} [1080p].mkv`);
  const torrentParsed = parseRelease('JoJo\'s Bizarre Adventure S03 1080p');
  assert.equal(findEpisodeFile(animeSeason, {season: 3, episode: 18, absoluteEpisode: 92}, torrentParsed).name, '[Grp] JoJo - 18 [1080p].mkv');

  // Absolute numbering pack
  const absolute = pack(0, 190, (s, e) => `JoJo - ${String(e).padStart(3, '0')} (BD 1080p).mkv`);
  assert.equal(findEpisodeFile(absolute, {season: 3, episode: 18, absoluteEpisode: 92}).name, 'JoJo - 092 (BD 1080p).mkv');

  // Samples and non video files are ignored
  const withSample = [
    {name: 'Show.S01E05.sample.mkv', size: 5e7},
    {name: 'Show.S01E05.nfo', size: 1e3}
  ];
  assert.equal(findEpisodeFile(withSample, {season: 1, episode: 5}), false);

  // Single episode torrent with a meaningless file name
  const single = [{name: 'a1b2c3.mkv', size: 1e9}, {name: 'info.txt', size: 10}];
  assert.equal(findEpisodeFile(single, {season: 1, episode: 5}, parseRelease('Show S01E05 1080p')).name, 'a1b2c3.mkv');
  assert.equal(findEpisodeFile(single, {season: 1, episode: 6}, parseRelease('Show S01E05 1080p')), false);
});

// JoJo: 26, 48, 39, 39 and 38 episodes. Seasons 3 and 4 have the same count.
const JOJO_COUNTS = {1: 26, 2: 48, 3: 39, 4: 39, 5: 38};
const JOJO_NAMES = {1: 'Phantom Blood & Battle Tendency', 2: 'Stardust Crusaders', 3: 'Diamond is Unbreakable', 4: 'Golden Wind', 5: 'Stone Ocean'};
const jojoTarget = (extra = {}) => ({season: 3, episode: 18, absoluteEpisode: 92, names: ['JoJo\'s Bizarre Adventure'], episodeCounts: JOJO_COUNTS, seasonNames: {}, ...extra});
const partFiles = (count, prefix = '') => Array.from({length: count}, (_, i) => ({
  name: `[Grp] JoJo - ${String(i + 1).padStart(2, '0')} [1080p].mkv`,
  path: `${prefix}[Grp] JoJo - ${String(i + 1).padStart(2, '0')} [1080p].mkv`,
  size: 1e9 + i
}));

test('anime season pack without season number, files numbered per part (metadata without season names)', () => {
  const target = jojoTarget();
  const torrent = parseRelease('[Grp] JoJo\'s Bizarre Adventure Diamond is Unbreakable [1080p]');
  assert.equal(matchEpisode(torrent, target), 'unknown');

  // 39 files: could be season 3 or 4 (same count), shown as unverified
  const diamond = locateEpisodeFile(partFiles(39), target, torrent);
  assert.equal(diamond.file.name, '[Grp] JoJo - 18 [1080p].mkv');
  assert.equal(diamond.verified, false);

  // 48 files: more episodes than season 3 has, it's another part
  assert.equal(locateEpisodeFile(partFiles(48), target, parseRelease('[Grp] JoJo\'s Bizarre Adventure Stardust Crusaders [1080p]')), null);

  // Unique count: verified (season 5 has 38 episodes)
  const stoneOcean = locateEpisodeFile(partFiles(38), {...target, season: 5, absoluteEpisode: 170}, torrent);
  assert.equal(stoneOcean.verified, true);
});

test('anime parts matched with season names (TMDB metadata)', () => {
  const target = jojoTarget({seasonNames: JOJO_NAMES});
  const m = (name) => matchEpisode(applySeasonInference(parseRelease(name), target), target);
  assert.equal(m('[Grp] JoJo\'s Bizarre Adventure Diamond is Unbreakable - 18 [1080p]'), 'episode');
  assert.equal(m('[Grp] JoJo\'s Bizarre Adventure Stardust Crusaders - 18 [1080p]'), false);
  assert.equal(m('[Grp] JoJo\'s Bizarre Adventure Diamond is Unbreakable [1080p]'), 'pack');

  // Complete series pack with one folder per part
  const files = [
    ...partFiles(48, 'JoJo/Stardust Crusaders/'),
    ...partFiles(39, 'JoJo/Diamond is Unbreakable/')
  ];
  const result = locateEpisodeFile(files, target, parseRelease('JoJo\'s Bizarre Adventure Complete [1080p]'));
  assert.equal(result.file.path, 'JoJo/Diamond is Unbreakable/[Grp] JoJo - 18 [1080p].mkv');
  assert.equal(result.verified, true);
});
