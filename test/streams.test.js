// End-to-end test of getStreams/getDownload with Jackett, Cinemeta and TorBox replaced by fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

process.env.DATA_FOLDER = mkdtempSync(path.join(tmpdir(), 'jackettio-test-'));
process.env.JACKETT_URL = 'http://jackett.test';
process.env.JACKETT_API_KEY = 'jackett-key';

const hash = (name) => crypto.createHash('sha1').update(name).digest('hex');
const xmlEscape = (str) => str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

// Torrents returned by the indexer for The Rings of Power S2E2 (from the Nuvio screenshot) + valid ones
const RELEASES = [
  'The Lord of the Rings The Rings of Power S03 Season 3 1080p WEBRip AAC5.1 10bits x265-Rapta',
  'The Lord of the Rings The Rings of Power S03E02 The Gift of Men 1080p AMZN WEB-DL DDP5 1 Atmos H 264-FLUX',
  'The Lord of the Rings The Rings of Power S03E06 1080p WEB H264-CAKES',
  'The Lord of the Rings The Rings of Power S03E02 1080p HEVC x265-MeGusta EZTV',
  'The Lord of the Rings The Rings of Power S02E02 1080p HEVC x265-MeGusta',
  'The Lord of the Rings The Rings of Power S02 1080p AMZN WEB-DL DDP5.1 H.264-NTb',
  'The Lord of the Rings The Rings of Power S02 COMPLETE 1080p WEB-DL x264-INCOMPLETE',
  'The Lord of the Rings The Return of the King 2003 1080p BluRay x264'
];

// JoJo S3E18 (Diamond is Unbreakable): part-named packs without season number
const JOJO_RELEASES = [
  'JoJo\'s Bizarre Adventure S03 MULTi 1080p WEB AV1 AAC -Tsundere-Raws (NF)',
  '[Grp] JoJo\'s Bizarre Adventure Diamond is Unbreakable [1080p]',
  '[Grp] JoJo\'s Bizarre Adventure Stardust Crusaders [1080p]',
  '[Other] JoJo\'s Bizarre Adventure Golden Wind [1080p]',
  'JoJo\'s Bizarre Adventure - S05E18'
];
const partFiles = (count) => Array.from({length: count}, (_, i) => ({name: `[Grp] JoJo - ${String(i + 1).padStart(2, '0')} [1080p].mkv`, size: 1e9 + i}));

const files = (season, episodes) => episodes.map(e => ({
  name: `Rings.of.Power/The.Rings.of.Power.S0${season}E0${e}.1080p.mkv`,
  size: 2e9 + e
}));

// What TorBox has in cache
const TORBOX_CACHE = {
  [hash(RELEASES[5])]: files(2, [1, 2, 3, 4, 5, 6, 7, 8]),
  // Season pack missing episode 2: must not be shown as a valid stream
  [hash(RELEASES[6])]: files(2, [1, 3, 4, 5, 6, 7, 8]),
  [hash(RELEASES[2])]: files(3, [6]),
  [hash(JOJO_RELEASES[2])]: partFiles(48)
};

const calls = [];

function rss(items){
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel>
${items.map(title => {
  const infoHash = hash(title);
  const magnet = `magnet:?xt=urn:btih:${infoHash}&dn=${encodeURIComponent(title)}`;
  return `<item><title>${xmlEscape(title)}</title><guid>${infoHash}</guid>
<jackettindexer id="tgx">TGx</jackettindexer><size>4000000000</size><type>public</type>
<link>${xmlEscape(magnet)}</link>
<torznab:attr name="seeders" value="${100 + title.length}"/><torznab:attr name="peers" value="5"/>
<torznab:attr name="infohash" value="${infoHash}"/><torznab:attr name="magneturl" value="${xmlEscape(magnet)}"/></item>`;
}).join('\n')}
</channel></rss>`;
}

const INDEXERS = `<?xml version="1.0" encoding="UTF-8"?><indexers>
<indexer id="tgx" configured="true"><title>TGx</title><type>public</type><language>en-US</language>
<caps><searching><search available="yes" supportedParams="q"/><tv-search available="yes" supportedParams="q,season,ep"/><movie-search available="yes" supportedParams="q"/></searching>
<categories><category id="5000" name="TV"/></categories></caps></indexer></indexers>`;

const JOJO_CINEMETA = {
  meta: {
    name: 'JoJo\'s Bizarre Adventure',
    releaseInfo: '2012-',
    imdb_id: 'tt2359704',
    videos: [[1, 26], [2, 48], [3, 39], [4, 39], [5, 38]].flatMap(([season, count]) => Array.from({length: count}, (_, i) => ({season, number: i + 1, id: `tt2359704:${season}:${i + 1}`})))
  }
};

const CINEMETA = {
  meta: {
    name: 'The Lord of the Rings: The Rings of Power',
    releaseInfo: '2022-',
    imdb_id: 'tt7631058',
    videos: [1, 2, 3].flatMap(season => Array.from({length: 8}, (_, i) => ({season, number: i + 1, id: `tt7631058:${season}:${i + 1}`})))
  }
};

const json = (data, status = 200) => new Response(JSON.stringify(data), {status, headers: {'content-type': 'application/json'}});

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  calls.push({url, init});

  if(url.host == 'jackett.test'){
    if(url.searchParams.get('t') == 'indexers'){
      return new Response(INDEXERS, {headers: {'content-type': 'application/xml'}});
    }
    const releases = /jojo/i.test(url.searchParams.get('q') || '') ? JOJO_RELEASES : RELEASES;
    return new Response(rss(releases), {headers: {'content-type': 'application/xml'}});
  }

  if(url.host == 'v3-cinemeta.strem.io'){
    return json(url.pathname.includes('tt2359704') ? JOJO_CINEMETA : CINEMETA);
  }

  if(url.host == 'api.torbox.app'){
    const route = url.pathname.replace('/v1/api', '');
    if(route == '/torrents/checkcached'){
      const {hashes} = JSON.parse(init.body);
      const data = hashes.filter(h => TORBOX_CACHE[h]).map(h => ({hash: h, name: 'x', size: 1, files: TORBOX_CACHE[h]}));
      return json({success: true, data});
    }
    if(route == '/torrents/mylist' && !url.searchParams.get('id')){
      return json({success: true, data: []});
    }
    if(route == '/torrents/createtorrent'){
      return json({success: true, data: {torrent_id: 42, hash: hash(RELEASES[5])}});
    }
    if(route == '/torrents/mylist' && url.searchParams.get('id') == '42'){
      return json({success: true, data: {
        id: 42, hash: hash(RELEASES[5]), download_finished: true, download_present: true,
        files: TORBOX_CACHE[hash(RELEASES[5])].map((file, i) => ({id: i, name: file.name, short_name: file.name.split('/').pop(), size: file.size}))
      }});
    }
    if(route == '/torrents/requestdl'){
      return json({success: true, data: `https://cdn.torbox.test/${url.searchParams.get('torrent_id')}/${url.searchParams.get('file_id')}`});
    }
  }

  throw new Error(`Unexpected fetch ${url}`);
};

const jackettio = await import('../src/lib/jackettio.js');

const userConfig = {
  debridId: 'torbox',
  debridApiKey: 'torbox-key',
  qualities: [0, 720, 1080],
  indexers: ['all'],
  maxTorrents: 10
};

test('series streams only contain releases with the requested episode', async () => {
  const streams = await jackettio.getStreams({...userConfig}, 'series', 'tt7631058:2:2', 'http://addon.test');
  const titles = streams.map(stream => stream.title.split('\n')[0]);

  assert.ok(!titles.some(title => / S03/.test(title)), `season 3 releases found: ${titles.join(' | ')}`);
  assert.ok(!titles.some(title => /Return of the King/.test(title)));
  assert.ok(!titles.some(title => /INCOMPLETE/.test(title)), 'cached pack without the episode must be removed');
  assert.ok(titles.includes(RELEASES[4]));
  assert.ok(titles.includes(RELEASES[5]));

  const pack = streams.find(stream => stream.title.startsWith(RELEASES[5]));
  assert.match(pack.name, /^\[TB⚡\]/);
  assert.match(pack.title, /📄 The\.Rings\.of\.Power\.S02E02\.1080p\.mkv/);
  assert.equal(pack.behaviorHints.filename, 'The.Rings.of.Power.S02E02.1080p.mkv');

  const single = streams.find(stream => stream.title.startsWith(RELEASES[4]));
  assert.match(single.name, /^\[TB⬇️\]/);

  // User config in URLs is base64url (no "/" or "+") and the client IP is not stored
  const encoded = new URL(pack.url).pathname.split('/')[1];
  assert.doesNotMatch(encoded, /[+/=]/);
  assert.equal(JSON.parse(Buffer.from(encoded, 'base64url').toString()).ip, undefined);

  // Structured tv search was used
  assert.ok(calls.some(({url}) => url.host == 'jackett.test' && url.searchParams.get('t') == 'tvsearch' && url.searchParams.get('ep') == '2'));
});

test('download picks the episode file inside the season pack', async () => {
  const streams = await jackettio.getStreams({...userConfig}, 'series', 'tt7631058:2:2', 'http://addon.test');
  const pack = streams.find(stream => stream.title.startsWith(RELEASES[5]));
  const torrentId = new URL(pack.url).pathname.split('/')[5];

  const url = await jackettio.getDownload({...userConfig}, 'series', 'tt7631058:2:2', torrentId);
  // File index 1 is S02E02 in the TorBox file list
  assert.equal(url, 'https://cdn.torbox.test/42/1');
});

test('anime: part-named packs are shown as unverified after verified releases', async () => {
  const streams = await jackettio.getStreams({...userConfig}, 'series', 'tt2359704:3:18', 'http://addon.test');
  const titles = streams.map(stream => stream.title.split('\n')[0]);

  // Explicit other season, and cached pack with 48 episodes (another part): removed
  assert.ok(!titles.includes(JOJO_RELEASES[4]));
  assert.ok(!titles.includes(JOJO_RELEASES[2]));

  // Verified S03 pack first, then the part-named packs without season, with a warning
  assert.equal(titles[0], JOJO_RELEASES[0]);
  assert.ok(titles.includes(JOJO_RELEASES[1]));
  const diamond = streams.find(stream => stream.title.startsWith(JOJO_RELEASES[1]));
  assert.match(diamond.title, /❔ Season not verified/);
  assert.doesNotMatch(streams[0].title, /❔/);
});
