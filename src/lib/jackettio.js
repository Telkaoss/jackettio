import pLimit from 'p-limit';
import {sortBy, bytesToSize, wait, promiseTimeout, encodeUserConfig} from './util.js';
import config from './config.js';
import cache from './cache.js';
import {updateUserConfigWithMediaFlowIp, applyMediaflowProxyIfNeeded} from './mediaflowProxy.js';
import * as meta from './meta.js';
import * as jackett from './jackett.js';
import * as debrid from './debrid.js';
import * as torrentInfos from './torrentInfos.js';
import {parseRelease, titleMatches, matchEpisode, locateEpisodeFile, applySeasonInference, absoluteEpisodeNumber, isVideoFile} from './releaseParser.js';

const slowIndexers = {};

const actionInProgress = {
  getTorrents: {},
  getDownload: {}
};

// Codec, source and audio shown in the stream description
function extractMediaInfo(name){
  const find = (patterns) => (patterns.find(([pattern]) => pattern.test(name)) || [null, ''])[1];
  return {
    codecInfo: find([
      [/hevc|[xh]\.?265/i, 'H265'],
      [/avc|[xh]\.?264/i, 'H264'],
      [/\bav1\b/i, 'AV1']
    ]),
    sourceInfo: find([
      [/remux/i, 'REMUX'],
      [/blu-?ray|bdrip/i, 'BLURAY'],
      [/web[ ._-]?dl/i, 'WEB-DL'],
      [/webrip/i, 'WEBRIP'],
      [/\bweb\b/i, 'WEB'],
      [/hdtv/i, 'HDTV'],
      [/dvdrip/i, 'DVDRIP']
    ]),
    audioInfo: find([
      [/dts[ ._-]?hd/i, 'DTS-HD'],
      [/dts[ ._-]?x/i, 'DTS:X'],
      [/atmos/i, 'ATMOS'],
      [/truehd/i, 'TRUEHD'],
      [/dd\+|ddp|e[-_]?ac[-_]?3/i, 'DD+'],
      [/\bdd\b|\bac3\b/i, 'DD'],
      [/\bdts\b/i, 'DTS'],
      [/\baac/i, 'AAC']
    ])
  };
}

function parseStremioId(stremioId){
  const [id, season, episode] = `${stremioId}`.split(':');
  return {id, season: parseInt(season || 0), episode: parseInt(episode || 0)};
}

async function getMetaInfos(type, stremioId, language){
  const {id, season, episode} = parseStremioId(stremioId);
  if(type == 'movie'){
    return meta.getMovieById(id, language);
  }else if(type == 'series'){
    const metaInfos = await meta.getEpisodeById(id, season, episode, language);
    metaInfos.absoluteEpisode = absoluteEpisodeNumber(metaInfos.episodes, season, episode);
    return metaInfos;
  }else{
    throw new Error(`Unsupported type ${type}`);
  }
}

function episodeTarget(metaInfos){
  const episodeCounts = {};
  (metaInfos.episodes || []).filter(e => e.season > 0).forEach(e => episodeCounts[e.season] = (episodeCounts[e.season] || 0) + 1);
  return {
    season: metaInfos.season,
    episode: metaInfos.episode,
    absoluteEpisode: metaInfos.absoluteEpisode || 0,
    names: metaInfos.names?.length ? metaInfos.names : [metaInfos.name],
    seasonNames: metaInfos.seasonNames || {},
    episodeCounts
  };
}

// Releases without season information are shown after the verified ones, with a warning
const VERIFIED_MATCHES = ['episode', 'pack'];

function verifiedFirst(torrents){
  return torrents.filter(t => !t.unverified).concat(torrents.filter(t => t.unverified));
}

// Episode file of a series torrent from a file list. Returns false when the torrent must be removed.
function checkEpisodeFiles(torrent, files, target){
  const result = locateEpisodeFile(files, target, torrent.parsed);
  if(!result)return false;
  torrent.file = result.file;
  torrent.unverified = !result.verified && !VERIFIED_MATCHES.includes(torrent.match);
  return true;
}

async function mergeDefaultUserConfig(userConfig){
  config.immulatableUserConfigKeys.forEach(key => delete userConfig[key]);
  userConfig = Object.assign({}, config.defaultUserConfig, userConfig);
  userConfig = await updateUserConfigWithMediaFlowIp(userConfig);
  return userConfig;
}

// Moves the items matching `filter` (max `max` items) to the top of the list
function priotizeItems(allItems, filter, max){
  max = max || 0;
  const items = allItems.filter(filter);
  if(max > 0)items.splice(max);
  if(!items.length)return allItems;
  return items.concat(allItems.filter(item => !items.includes(item)));
}

function getSlowIndexerStats(indexerId){
  slowIndexers[indexerId] = (slowIndexers[indexerId] || []).filter(item => new Date() - item.date < config.slowIndexerWindow);
  return {count: slowIndexers[indexerId].length};
}

async function timeoutIndexerSearch(indexerId, promise, timeout){
  const start = new Date();
  const res = await promiseTimeout(promise, timeout).catch(err => {
    console.log(`Indexer ${indexerId} search failed: ${err.message || err}`);
    return [];
  });
  const duration = new Date() - start;
  if(timeout > config.slowIndexerDuration){
    if(duration > config.slowIndexerDuration){
      console.log(`Slow indexer detected : ${indexerId} : ${duration}ms`);
      (slowIndexers[indexerId] = slowIndexers[indexerId] || []).push({duration, date: new Date()});
    }else{
      slowIndexers[indexerId] = [];
    }
  }
  return res;
}

async function selectIndexers(userConfig, type, stremioId){
  const filterSlowIndexer = (indexer) => config.slowIndexerRequest <= 0 || getSlowIndexerStats(indexer.id).count < config.slowIndexerRequest;

  const indexers = await jackett.getIndexers();
  let availableIndexers = indexers.filter(indexer => indexer.searching[type].available);
  const availableFastIndexers = availableIndexers.filter(filterSlowIndexer);
  if(availableFastIndexers.length)availableIndexers = availableFastIndexers;
  const userIndexers = availableIndexers.filter(indexer => (userConfig.indexers.includes(indexer.id) || userConfig.indexers.includes('all')));

  if(userIndexers.length)return userIndexers;
  if(availableIndexers.length){
    console.log(`${stremioId} : User defined indexers "${userConfig.indexers.join(', ')}" not available, fallback to all "${type}" indexers`);
    return availableIndexers;
  }
  if(indexers.length)return indexers;
  throw new Error(`${stremioId} : No indexer configured in jackett`);
}

function uniqueTorrents(torrents){
  const seen = new Set();
  return torrents.filter(torrent => {
    const keys = [torrent.guid, torrent.infoHash].filter(Boolean);
    if(!keys.length || keys.some(key => seen.has(key)))return false;
    keys.forEach(key => seen.add(key));
    return true;
  });
}

async function searchMovie(userConfig, metaInfos, indexers){
  const {indexerTimeoutSec} = userConfig;
  if(!metaInfos.name)return [];

  const results = await Promise.all(indexers.map(indexer =>
    timeoutIndexerSearch(indexer.id, jackett.searchMovieTorrents({indexer, name: metaInfos.name}), indexerTimeoutSec*1000)
  ));

  // Allow if the detected year is within the range [requested year - 1, requested year + 1]
  const filterYear = (torrent) => !torrent.year || !metaInfos.year || Math.abs(torrent.year - metaInfos.year) <= 1;
  return uniqueTorrents(results.flat()).filter(filterYear);
}

async function searchSeries(userConfig, metaInfos, indexers){
  const {indexerTimeoutSec} = userConfig;
  const {name, imdb_id: imdbId, season, episode} = metaInfos;
  const target = episodeTarget(metaInfos);
  const timeout = indexerTimeoutSec*1000;

  const searches = indexers.flatMap(indexer => [
    timeoutIndexerSearch(indexer.id, jackett.searchEpisodeTorrents({indexer, name, imdbId, season, episode}), timeout),
    timeoutIndexerSearch(indexer.id, jackett.searchSeasonTorrents({indexer, name, imdbId, season}), timeout),
    timeoutIndexerSearch(indexer.id, jackett.searchSerieTorrents({indexer, name}), timeout)
  ]);

  const torrents = uniqueTorrents((await Promise.all(searches)).flat());

  return torrents.filter(torrent => {
    torrent.parsed = parseRelease(torrent.name);
    if(!titleMatches(torrent.parsed.title, target.names))return false;
    applySeasonInference(torrent.parsed, target);
    torrent.match = matchEpisode(torrent.parsed, target);
    if(!torrent.match)return false;
    torrent.unverified = !VERIFIED_MATCHES.includes(torrent.match);
    // A release can't be older than the series
    if(torrent.year && metaInfos.year && torrent.year < metaInfos.year - 1)return false;
    return true;
  });
}

async function getTorrents(userConfig, metaInfos, debridInstance){

  while(actionInProgress.getTorrents[metaInfos.stremioId]){
    await wait(500);
  }
  actionInProgress.getTorrents[metaInfos.stremioId] = true;

  try {

    const {qualities, excludeKeywords, maxTorrents, sortCached, sortUncached, priotizePackTorrents, priotizeLanguages} = userConfig;
    const {type, stremioId} = metaInfos;
    const target = type == 'series' ? episodeTarget(metaInfos) : null;

    const filterSearch = (torrent) => {
      if(!qualities.includes(torrent.quality))return false;
      const normalize = (str) => `${str}`.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const torrentWords = ` ${normalize(torrent.name)} `;
      return !excludeKeywords.map(normalize).filter(Boolean).find(word => torrentWords.includes(` ${word} `));
    };
    const filterLanguage = (torrent) => {
      if(priotizeLanguages.length == 0)return true;
      return torrent.languages.find(lang => ['multi'].concat(priotizeLanguages).includes(lang.value));
    };

    const indexers = await selectIndexers(userConfig, type, stremioId);
    console.log(`${stremioId} : ${indexers.length} indexers selected : ${indexers.map(indexer => indexer.title).join(', ')}`);

    let torrents = type == 'movie'
      ? await searchMovie(userConfig, metaInfos, indexers)
      : await searchSeries(userConfig, metaInfos, indexers);

    torrents = torrents.filter(filterSearch).sort(sortBy('seeders', true));

    if(type == 'series'){
      // Releases without season information (anime parts ...) are kept in addition to the verified ones
      const known = priotizeItems(torrents.filter(t => !t.unverified), filterLanguage, Math.max(1, Math.round(maxTorrents * 0.33)));
      const unverified = priotizeItems(torrents.filter(t => t.unverified), filterLanguage).slice(0, Math.max(2, Math.round(maxTorrents / 2)));
      const selected = known.slice(0, maxTorrents + 2);
      const packs = known.filter(t => t.match == 'pack');
      if(priotizePackTorrents > 0 && packs.length && !selected.find(t => t.match == 'pack')){
        const bestPacks = packs.slice(0, priotizePackTorrents);
        selected.splice(Math.max(0, selected.length - bestPacks.length), bestPacks.length, ...bestPacks);
      }
      torrents = selected.concat(unverified);
    }else{
      torrents = priotizeItems(torrents, filterLanguage, Math.max(1, Math.round(maxTorrents * 0.33)))
        .slice(0, maxTorrents + 2);
    }

    const limit = pLimit(5);
    torrents = await Promise.all(torrents.map(torrent => limit(async () => {
      try {
        torrent.infos = await promiseTimeout(torrentInfos.get(torrent), Math.min(30, userConfig.indexerTimeoutSec)*1000);
        return torrent;
      }catch(err){
        console.log(`${stremioId} Failed getting torrent infos for ${torrent.id} from indexer ${torrent.indexerId}: ${err.message || err}`);
        return false;
      }
    })));

    torrents = torrents.filter(torrent => torrent && torrent.infos && torrent.infos.infoHash)
      .filter((torrent, index, items) => items.findIndex(t => t.infos.infoHash == torrent.infos.infoHash) === index);

    if(type == 'series'){
      // When the torrent file lists its files, the episode file must be inside
      torrents = torrents.filter(torrent => !torrent.infos.files?.length || checkEpisodeFiles(torrent, torrent.infos.files, target));
    }

    if(debridInstance && torrents.length){

      try {

        debridInstance.setStremioId?.(stremioId);
        const cachedTorrents = await debridInstance.getTorrentsCached(torrents);

        cachedTorrents.forEach(torrent => {
          torrent.isCached = true;
          if(type == 'series' && !torrent.file && torrent.cachedFiles?.length){
            // The cached torrent does not contain the episode
            if(!checkEpisodeFiles(torrent, torrent.cachedFiles, target))torrent.invalid = true;
          }
        });

      }catch(err){

        console.log(`${stremioId} : ${debridInstance.shortName} : ${err.message || err}`);

        if(err.message == debrid.ERROR.EXPIRED_API_KEY){
          torrents.forEach(torrent => {
            torrent.disabled = true;
            torrent.infoText = 'Unable to verify cache: Expired Debrid API Key.';
          });
        }

      }

    }

    torrents = torrents.filter(torrent => !torrent.invalid);

    if(debridInstance){

      if(config.replacePasskey && !(userConfig.passkey && userConfig.passkey.match(new RegExp(config.replacePasskeyPattern)))){
        torrents.forEach(torrent => {
          if(!torrent.isCached && torrent.infos.private){
            torrent.disabled = true;
            torrent.infoText = 'Uncached torrent requires a passkey configuration';
          }
        });
      }

      const cached = torrents.filter(torrent => torrent.isCached);
      let uncached = torrents.filter(torrent => !torrent.isCached);
      if(userConfig.hideUncached && debridInstance.cacheCheckAvailable){
        uncached = [];
      }

      torrents = [].concat(
        verifiedFirst(priotizeItems(cached.sort(sortBy(...sortCached)), filterLanguage)),
        verifiedFirst(priotizeItems(uncached.sort(sortBy(...sortUncached)), filterLanguage))
      );

      try {
        const progress = await debridInstance.getProgressTorrents(torrents);
        torrents.forEach(torrent => torrent.progress = progress[torrent.infos.infoHash] || null);
      }catch(err){
        console.log(`${stremioId} : ${debridInstance.shortName} : progress : ${err.message || err}`);
      }

    }

    if(!debridInstance)torrents = verifiedFirst(torrents);

    return torrents.slice(0, maxTorrents);

  }finally{

    delete actionInProgress.getTorrents[metaInfos.stremioId];

  }

}

function getFile(files, type, target, torrentParsed){
  if(type == 'movie'){
    const videos = files.filter(file => isVideoFile(file.name));
    return (videos.length ? videos : files).sort(sortBy('size', true))[0] || false;
  }
  return locateEpisodeFile(files, target, torrentParsed)?.file || false;
}

async function prepareNextEpisode(userConfig, metaInfos, debridInstance){

  try {

    const {stremioId} = metaInfos;
    const nextEpisodeIndex = metaInfos.episodes.findIndex(e => e.episode == metaInfos.episode && e.season == metaInfos.season) + 1;
    const nextEpisode = nextEpisodeIndex > 0 ? metaInfos.episodes[nextEpisodeIndex] : null;

    if(nextEpisode){

      const nextMetaInfos = await getMetaInfos('series', `${metaInfos.id}:${nextEpisode.season}:${nextEpisode.episode}`, userConfig.metaLanguage);
      const torrents = await getTorrents(userConfig, nextMetaInfos, debridInstance);

      // Cache next episode on debrid when not cached
      if(userConfig.forceCacheNextEpisode && torrents.length && !torrents.find(torrent => torrent.isCached)){
        console.log(`${stremioId} : Force cache next episode (${nextMetaInfos.episode}) on debrid`);
        const bestTorrent = torrents.find(torrent => !torrent.disabled);
        if(bestTorrent)await getDebridFiles(userConfig, bestTorrent.infos, debridInstance);
      }

    }

  }catch(err){

    if(err.message != debrid.ERROR.NOT_READY){
      console.log('cache next episode:', err.message || err);
    }

  }

}

async function getDebridFiles(userConfig, infos, debridInstance){

  if(infos.magnetUrl){

    return debridInstance.getFilesFromMagnet(infos.magnetUrl, infos.infoHash);

  }

  let buffer = await torrentInfos.getTorrentFile(infos);

  if(config.replacePasskey){

    if(infos.private && !userConfig.passkey){
      return debridInstance.getFilesFromHash(infos.infoHash);
    }

    if(!userConfig.passkey.match(new RegExp(config.replacePasskeyPattern))){
      throw new Error(`Invalid user passkey, pattern not match: ${config.replacePasskeyPattern}`);
    }

    const from = Buffer.from(buffer).toString('binary');
    let to = from.replace(new RegExp(config.replacePasskey, 'g'), userConfig.passkey);
    const diffLength = from.length - to.length;
    const announceLength = from.match(/:announce([\d]+):/);
    if(diffLength && announceLength && announceLength[1]){
      to = to.replace(announceLength[0], `:announce${parseInt(announceLength[1]) - diffLength}:`);
    }
    buffer = Buffer.from(to, 'binary');

  }

  return debridInstance.getFilesFromBuffer(buffer, infos.infoHash);

}

function streamTitle(torrent, file, type){
  const rows = [torrent.name];

  if(type == 'series'){
    if(file?.name){
      rows.push(`📄 ${file.name}`);
    }else if(torrent.match != 'episode'){
      rows.push('📦 Pack, episode file checked when played');
    }
    if(torrent.unverified){
      rows.push('❔ Season not verified (release without season number)');
    }
  }

  if(torrent.infoText)rows.push(`ℹ️ ${torrent.infoText}`);

  rows.push([
    `💾 ${bytesToSize(file?.size || torrent.size)}`,
    `👥 ${torrent.seeders}`,
    `⚙️ ${torrent.indexerId}`,
    ...(torrent.languages || []).map(lang => lang.emoji)
  ].join(' '));

  const {codecInfo, sourceInfo, audioInfo} = extractMediaInfo(torrent.name);
  const mediaInfo = [];
  if(codecInfo)mediaInfo.push(`🎬 ${codecInfo}`);
  if(sourceInfo)mediaInfo.push(`📀 ${sourceInfo}`);
  if(audioInfo)mediaInfo.push(`🔊 ${audioInfo}`);
  if(mediaInfo.length)rows.push(mediaInfo.join(' '));

  if(torrent.progress && !torrent.isCached && (torrent.progress.percent > 0 || torrent.progress.speed > 0)){
    rows.push(`⬇️ ${torrent.progress.percent}% ${bytesToSize(torrent.progress.speed)}/s`);
  }

  return rows.join('\n');
}

export async function getStreams(userConfig, type, stremioId, publicUrl){

  userConfig = await mergeDefaultUserConfig(userConfig);
  const debridInstance = debrid.instance(userConfig);
  const metaInfos = await getMetaInfos(type, stremioId, userConfig.metaLanguage);
  const target = type == 'series' ? episodeTarget(metaInfos) : null;

  const torrents = await getTorrents(userConfig, metaInfos, debridInstance);

  if(type == 'series'){
    prepareNextEpisode({...userConfig, forceCacheNextEpisode: false}, metaInfos, debridInstance);
  }

  // The client IP is added again on each request
  const {ip, ...urlUserConfig} = userConfig;
  const encodedUserConfig = encodeUserConfig(urlUserConfig);

  return torrents.map(torrent => {
    const file = torrent.file || getFile(torrent.infos.files || [], type, target, torrent.parsed) || null;
    const qualityLabel = config.qualities.find(q => q.value == torrent.quality)?.label;
    const quality = torrent.quality > 0 && qualityLabel ? `(${qualityLabel})` : '';
    const statusIcon = torrent.isCached ? '⚡' : '⬇️';
    const fileName = file?.name || torrent.name;

    return {
      name: `[${debridInstance.shortName}${statusIcon}] ${userConfig.enableMediaFlow ? '🕵🏼‍♂️ ' : ''}${config.addonName} ${quality}`.trim(),
      title: streamTitle(torrent, file, type),
      url: torrent.disabled ? '#' : `${publicUrl}/${encodedUserConfig}/download/${type}/${stremioId}/${torrent.id}/${encodeURIComponent(fileName)}`,
      infoHash: torrent.infos.infoHash,
      behaviorHints: {
        bingeGroup: `${config.addonId}|${torrent.quality}`,
        filename: fileName,
        ...(file?.size ? {videoSize: file.size} : {})
      }
    };
  });

}

export async function getDownload(userConfig, type, stremioId, torrentId){

  userConfig = await mergeDefaultUserConfig(userConfig);
  const debridInstance = debrid.instance(userConfig);
  const infos = await torrentInfos.getById(torrentId);
  const cacheKey = `download:3:${await debridInstance.getUserHash()}${userConfig.enableMediaFlow ? ':mfp' : ''}:${stremioId}:${torrentId}`;
  let waitMs = 0;

  while(actionInProgress.getDownload[cacheKey]){
    await wait(Math.min(300, waitMs += 50));
  }
  actionInProgress.getDownload[cacheKey] = true;

  try {

    let target = null;
    if(type == 'series'){
      const {season, episode} = parseStremioId(stremioId);
      target = {season, episode, absoluteEpisode: 0, names: [], seasonNames: {}, episodeCounts: {}};
      const metaInfos = await getMetaInfos(type, stremioId, userConfig.metaLanguage).catch(err => {
        console.log(`${stremioId} : meta : ${err.message || err}`);
        return null;
      });
      if(metaInfos){
        target = episodeTarget(metaInfos);
        // Prepare next episode debrid cache
        if(userConfig.forceCacheNextEpisode){
          prepareNextEpisode(userConfig, metaInfos, debridInstance);
        }
      }
    }

    const cached = await cache.get(cacheKey);
    if(cached)return cached;

    console.log(`${stremioId} : ${debridInstance.shortName} : ${infos.infoHash} : get files ...`);
    const files = await getDebridFiles(userConfig, infos, debridInstance);
    console.log(`${stremioId} : ${debridInstance.shortName} : ${infos.infoHash} : ${files.length} files found`);

    const torrentParsed = parseRelease(infos.name);
    if(target)applySeasonInference(torrentParsed, target);
    const file = getFile(files, type, target, torrentParsed);
    if(!file){
      throw new Error(`No file matching ${stremioId} in torrent ${infos.name}`);
    }

    let download = await debridInstance.getDownload(file);
    download = applyMediaflowProxyIfNeeded(download, userConfig);
    await cache.set(cacheKey, download, {ttl: 3600});
    return download;

  }finally{

    delete actionInProgress.getDownload[cacheKey];

  }

}
