import crypto from 'crypto';
import {Parser} from 'xml2js';
import config from './config.js';
import cache from './cache.js';
import {numberPad, parseWords} from './util.js';

export const CATEGORY = {
  MOVIE: 2000,
  SERIES: 5000
};

const INDEXERS_CACHE_MS = 5 * 60e3;
const REQUEST_TIMEOUT_MS = 120e3;
const CACHE_TTL_FOUND = 3600 * 36;
const CACHE_TTL_EMPTY = 60;

let indexersCache = {date: 0, value: null};

export async function searchMovieTorrents({indexer, name}){
  // The year parameter is buggy with some indexers, results are filtered by year afterwards
  return search(indexer, `movie:${name}`, {t: 'search', cat: CATEGORY.MOVIE, q: name});
}

/**
 * Searches a single episode. Uses the structured tv search (season, ep and imdbid parameters)
 * when the indexer supports it, otherwise a text search "Name S01E05".
 */
export async function searchEpisodeTorrents({indexer, name, imdbId, season, episode}){
  const params = tvSearchParams(indexer, name, imdbId, {season, ep: episode})
    || {t: 'search', cat: CATEGORY.SERIES, q: `${name} S${numberPad(season)}E${numberPad(episode)}`};
  return search(indexer, `episode:${JSON.stringify(params)}`, params);
}

/**
 * Searches a whole season, to find season packs.
 */
export async function searchSeasonTorrents({indexer, name, imdbId, season}){
  const params = tvSearchParams(indexer, name, imdbId, {season})
    || {t: 'search', cat: CATEGORY.SERIES, q: `${name} S${numberPad(season)}`};
  return search(indexer, `season:${JSON.stringify(params)}`, params);
}

/**
 * Searches the series name only, to find complete series packs (S01-S05, Complete ...).
 */
export async function searchSerieTorrents({indexer, name}){
  return search(indexer, `serie:${name}`, {t: 'search', cat: CATEGORY.SERIES, q: name});
}

export async function getIndexers(){

  if(indexersCache.value && Date.now() - indexersCache.date < INDEXERS_CACHE_MS){
    return indexersCache.value;
  }

  const res = await jackettApi(
    '/api/v2.0/indexers/all/results/torznab/api',
    {t: 'indexers', configured: 'true'}
  );

  const indexers = normalizeIndexers(res?.indexers?.indexer || []);
  indexersCache = {date: Date.now(), value: indexers};
  return indexers;

}

function tvSearchParams(indexer, name, imdbId, extra){
  const supported = indexer?.searching?.series?.available ? indexer.searching.series.supportedParams : [];
  if(!Object.keys(extra).every(key => supported.includes(key)))return null;
  const params = {t: 'tvsearch', cat: CATEGORY.SERIES, ...extra};
  if(imdbId && supported.includes('imdbid')){
    params.imdbid = imdbId;
  }else if(supported.includes('q')){
    params.q = name;
  }else{
    return null;
  }
  return params;
}

async function search(indexer, key, params){

  const indexerId = indexer?.id || indexer || 'all';
  const cacheKey = `jackettItems:3:${indexerId}:${key}`;
  let items = await cache.get(cacheKey);

  if(!items){
    const res = await jackettApi(`/api/v2.0/indexers/${indexerId}/results/torznab/api`, params);
    items = forceArray(res?.rss?.channel?.item || []);
    await cache.set(cacheKey, items, {ttl: items.length > 0 ? CACHE_TTL_FOUND : CACHE_TTL_EMPTY});
  }

  return normalizeItems(items, indexerId);

}

async function jackettApi(path, query){

  const params = new URLSearchParams(query || {});
  params.set('apikey', config.jackettApiKey);

  const url = `${config.jackettUrl}${path}?${params.toString()}`;
  const safeUrl = url.replace(/apikey=[a-z0-9\-]+/i, 'apikey=****');

  const res = await fetch(url, {signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)});
  const text = await res.text();

  let data;
  if((res.headers.get('content-type') || '').includes('application/json')){
    data = JSON.parse(text);
  }else{
    const parser = new Parser({explicitArray: false, ignoreAttrs: false});
    data = await parser.parseStringPromise(text).catch(() => null);
  }

  if(!data){
    throw new Error(`jackettApi: ${safeUrl} : invalid response (status ${res.status})`);
  }

  if(data.error){
    throw new Error(`jackettApi: ${safeUrl} : ${data.error?.$?.description || data.error}`);
  }

  return data;

}

function normalizeItems(items, indexerId){
  return forceArray(items).filter(item => item && item.title).map(item => {
    item = mergeDollarKeys(item);
    const attr = forceArray(item['torznab:attr'] || []).reduce((obj, item) => {
      obj[item.name] = item.value;
      return obj;
    }, {});
    const quality = item.title.match(/(2160|1080|720|480|360)p/);
    const titleWords = ` ${parseWords(item.title).join(' ')} `;
    const year = item.title.replace(quality ? quality[1] : '', '').match(/\b(19\d{2}|20\d{2})\b/);
    const guid = item.guid || item.link || item.title;
    return {
      name: item.title,
      guid,
      indexerId: item.jackettindexer?.id || indexerId,
      id: crypto.createHash('sha1').update(guid).digest('hex'),
      size: parseInt(item.size) || 0,
      link: item.link || attr.magneturl || '',
      seeders: parseInt(attr.seeders || 0),
      peers: parseInt(attr.peers || 0),
      infoHash: (attr.infohash || '').toLowerCase(),
      magnetUrl: attr.magneturl || '',
      type: item.type,
      quality: quality ? parseInt(quality[1]) : 0,
      year: year ? parseInt(year[0]) : 0,
      languages: config.languages.filter(lang => titleWords.match(lang.pattern))
    };
  });
}

function normalizeIndexers(items){
  return forceArray(items).map(item => {
    item = mergeDollarKeys(item);
    const searching = item.caps?.searching || {};
    const searchType = (key) => ({
      available: searching[key]?.available == 'yes',
      supportedParams: `${searching[key]?.supportedParams || ''}`.split(',').map(p => p.trim()).filter(Boolean)
    });
    return {
      id: item.id,
      configured: item.configured == 'true',
      title: item.title,
      language: item.language,
      type: item.type,
      categories: forceArray(item.caps?.categories?.category || []).map(category => parseInt(category.id)),
      searching: {
        movie: searchType('movie-search'),
        series: searchType('tv-search')
      }
    };
  });
}

function mergeDollarKeys(item){
  if(item.$){
    item = {...item.$, ...item};
    delete item.$;
  }
  for(let key in item){
    if(item[key] && typeof(item[key]) === 'object'){
      item[key] = mergeDollarKeys(item[key]);
    }
  }
  return item;
}

function forceArray(value){
  return Array.isArray(value) ? value : [value];
}
