import {createHash} from 'crypto';
import {ERROR} from './const.js';

const API_URL = 'https://api.torbox.app/v1/api';
const REQUEST_TIMEOUT_MS = 30e3;
const CHECK_CACHED_CHUNK = 100;
// Errors returned in the "error" field of the TorBox API
const AUTH_ERRORS = ['NO_AUTH', 'BAD_TOKEN', 'AUTH_ERROR', 'OAUTH_VERIFICATION_ERROR'];
const PLAN_ERRORS = ['PLAN_RESTRICTED_FEATURE'];
const LIMIT_ERRORS = ['ACTIVE_LIMIT', 'MONTHLY_LIMIT', 'COOLDOWN_LIMIT', 'DOWNLOAD_TOO_LARGE', 'TOO_MUCH_DATA'];

export default class TorBox {

  static id = 'torbox';
  static name = 'TorBox';
  static shortName = 'TB';
  static cacheCheckAvailable = true;
  static configFields = [
    {
      type: 'text',
      name: 'debridApiKey',
      label: 'TorBox API Key',
      required: true,
      href: {value: 'https://torbox.app/settings', label: 'Get API Key Here'}
    }
  ];

  #apiKey;
  #ip;

  constructor(userConfig) {
    Object.assign(this, this.constructor);
    this.#apiKey = userConfig.debridApiKey;
    this.#ip = userConfig.ip || '';
  }

  // Cached torrents receive the list of their files in `cachedFiles`
  async getTorrentsCached(torrents){
    const hashes = [...new Set(torrents.map(torrent => torrent.infos.infoHash).filter(Boolean))];
    const cached = new Map();

    for(let i = 0; i < hashes.length; i += CHECK_CACHED_CHUNK){
      const res = await this.#request('POST', '/torrents/checkcached', {
        query: {format: 'list', list_files: 'true'},
        json: {hashes: hashes.slice(i, i + CHECK_CACHED_CHUNK)}
      });
      for(const item of (Array.isArray(res.data) ? res.data : Object.values(res.data || {}))){
        if(item?.hash)cached.set(item.hash.toLowerCase(), item);
      }
    }

    return torrents.filter(torrent => {
      const item = cached.get(torrent.infos.infoHash);
      if(!item)return false;
      torrent.cachedFiles = (item.files || []).map(file => ({
        name: basename(file.name),
        path: file.name,
        size: file.size
      }));
      return true;
    });
  }

  async getProgressTorrents(torrents){
    const hashes = new Set(torrents.map(torrent => torrent.infos.infoHash));
    const list = await this.#listTorrents(false);
    return list.reduce((progress, torrent) => {
      const hash = `${torrent.hash || ''}`.toLowerCase();
      if(hashes.has(hash) && !this.#isReady(torrent)){
        progress[hash] = {
          percent: Math.round((torrent.progress || 0) * (torrent.progress <= 1 ? 100 : 1)),
          speed: torrent.download_speed || 0
        };
      }
      return progress;
    }, {});
  }

  async getFilesFromHash(infoHash){
    return this.getFilesFromMagnet(`magnet:?xt=urn:btih:${infoHash}`, infoHash);
  }

  async getFilesFromMagnet(magnet, infoHash){
    const body = new FormData();
    body.append('magnet', magnet);
    return this.#addAndGetFiles(infoHash, body);
  }

  async getFilesFromBuffer(buffer, infoHash){
    const body = new FormData();
    body.append('file', new Blob([buffer]), 'file.torrent');
    return this.#addAndGetFiles(infoHash, body);
  }

  async getDownload(file){
    const [torrentId, fileId] = `${file.id}`.split(':');
    const torrent = await this.#getTorrent(torrentId);

    if(!this.#isReady(torrent)){
      throw new Error(ERROR.NOT_READY);
    }

    const query = {token: this.#apiKey, torrent_id: torrentId, file_id: fileId, zip_link: 'false'};
    if(this.#ip)query.user_ip = this.#ip;
    const res = await this.#request('GET', '/torrents/requestdl', {query});

    if(typeof res.data !== 'string' || !res.data.startsWith('http')){
      throw new Error(`TorBox: invalid download link for torrent ${torrentId} file ${fileId}`);
    }

    return res.data;
  }

  async getUserHash(){
    return createHash('md5').update(this.#apiKey).digest('hex');
  }

  async #addAndGetFiles(infoHash, body){
    let torrent = infoHash ? await this.#findTorrentByHash(infoHash) : null;

    if(!torrent){
      body.append('seed', '1');
      body.append('allow_zip', 'false');
      const res = await this.#request('POST', '/torrents/createtorrent', {body});
      const torrentId = res.data?.torrent_id;
      if(!torrentId){
        // Queued because of the active downloads limit
        throw new Error(ERROR.NOT_READY);
      }
      torrent = await this.#getTorrent(torrentId);
    }

    if(!torrent?.files?.length){
      throw new Error(ERROR.NOT_READY);
    }

    const ready = this.#isReady(torrent);
    return torrent.files.map(file => ({
      name: file.short_name || basename(file.name),
      path: file.name,
      size: file.size,
      id: `${torrent.id}:${file.id}`,
      url: '',
      ready
    }));
  }

  async #findTorrentByHash(infoHash){
    const hash = infoHash.toLowerCase();
    const torrent = (await this.#listTorrents(true)).find(t => `${t.hash || ''}`.toLowerCase() == hash);
    return torrent ? this.#getTorrent(torrent.id) : null;
  }

  async #getTorrent(id){
    const res = await this.#request('GET', '/torrents/mylist', {query: {id, bypass_cache: 'true'}});
    if(!res.data || Array.isArray(res.data)){
      throw new Error(`TorBox: torrent ${id} not found`);
    }
    return res.data;
  }

  async #listTorrents(bypassCache){
    const res = await this.#request('GET', '/torrents/mylist', {
      query: {bypass_cache: bypassCache ? 'true' : 'false'},
      allowNotFound: true
    });
    return Array.isArray(res.data) ? res.data : [];
  }

  #isReady(torrent){
    return !!(torrent.download_finished && torrent.download_present);
  }

  async #request(method, path, {query, json, body, allowNotFound} = {}){

    const headers = {
      'accept': 'application/json',
      'authorization': `Bearer ${this.#apiKey}`,
      'user-agent': 'jackettio'
    };

    if(json){
      headers['content-type'] = 'application/json';
      body = JSON.stringify(json);
    }

    const url = `${API_URL}${path}${query ? `?${new URLSearchParams(query).toString()}` : ''}`;
    const res = await fetch(url, {method, headers, body, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)});

    let data;
    try {
      data = await res.json();
    }catch(err){
      data = {success: false, error: 'UNKNOWN_ERROR', detail: `Invalid response, status ${res.status}`};
    }

    if(allowNotFound && res.status == 404){
      return {success: true, data: []};
    }

    if(!data.success || data.error){
      if(AUTH_ERRORS.includes(data.error))throw new Error(ERROR.EXPIRED_API_KEY);
      if(PLAN_ERRORS.includes(data.error))throw new Error(ERROR.NOT_PREMIUM);
      if(LIMIT_ERRORS.includes(data.error))throw new Error(ERROR.NOT_READY);
      throw new Error(`TorBox API error on ${path}: ${data.error || ''} ${data.detail || ''}`.trim());
    }

    return data;

  }

}

function basename(path){
  return `${path || ''}`.split('/').pop();
}
