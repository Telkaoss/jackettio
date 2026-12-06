import {createHash} from 'crypto';
import parseTorrent, {toMagnetURI} from 'parse-torrent';
import {ERROR} from './const.js';

const REQUEST_TIMEOUT_MS = 30e3;
const CHECK_CHUNK = 50;
const READY_STATUSES = ['cached', 'downloaded'];

export const STORE_SHORT_NAMES = {
  realdebrid: 'RD',
  alldebrid: 'AD',
  debridlink: 'DL',
  premiumize: 'PM',
  pikpak: 'PP',
  easydebrid: 'ED',
  offcloud: 'OC',
  torbox: 'TB'
};

/**
 * StremThru (https://github.com/MunifTanjim/stremthru) exposes one API for many debrid services ("stores").
 * Use your own instance: your debrid API key is sent to it.
 */
export default class StremThru {

  static id = 'stremthru';
  static name = 'StremThru';
  static shortName = 'ST';
  static cacheCheckAvailable = true;
  static configFields = [
    {
      type: 'text',
      name: 'stremthruUrl',
      label: 'StremThru URL',
      required: true,
      value: ''
    },
    {
      type: 'text',
      name: 'stremthruStore',
      label: 'StremThru Store (realdebrid, torbox, alldebrid, ...)',
      required: true,
      value: 'realdebrid'
    },
    {
      type: 'text',
      name: 'debridApiKey',
      label: 'Store API Key',
      required: true
    }
  ];

  #apiKey;
  #store;
  #baseUrl;
  #ip;
  #sid;

  constructor(userConfig) {
    Object.assign(this, this.constructor);
    if(!userConfig.stremthruUrl){
      throw new Error('StremThru URL is not configured');
    }
    this.#apiKey = userConfig.debridApiKey;
    this.#store = userConfig.stremthruStore || 'realdebrid';
    this.#baseUrl = userConfig.stremthruUrl.replace(/\/+$/, '');
    this.#ip = userConfig.ip || '';
    this.#sid = '';
    this.shortName = STORE_SHORT_NAMES[this.#store] || 'ST';
  }

  // Stremio id of the current request, StremThru uses it to improve its cache database
  setStremioId(stremioId){
    this.#sid = stremioId || '';
  }

  // Cached torrents receive the list of their files in `cachedFiles`
  async getTorrentsCached(torrents){
    const hashes = [...new Set(torrents.map(torrent => torrent.infos.infoHash).filter(Boolean))];
    const cached = new Map();

    for(let i = 0; i < hashes.length; i += CHECK_CHUNK){
      const query = {
        magnet: hashes.slice(i, i + CHECK_CHUNK).join(','),
        client_ip: this.#ip,
        sid: this.#sid
      };
      const res = await this.#request('GET', '/magnets/check', {query});
      for(const item of res.data?.items || []){
        if(READY_STATUSES.includes(item.status))cached.set(`${item.hash}`.toLowerCase(), item);
      }
    }

    return torrents.filter(torrent => {
      const item = cached.get(torrent.infos.infoHash);
      if(!item)return false;
      torrent.cachedFiles = (item.files || []).map(file => ({
        name: file.name,
        path: file.path || file.name,
        size: file.size
      }));
      return true;
    });
  }

  // StremThru does not expose the download progress
  async getProgressTorrents(torrents){
    return {};
  }

  async getFilesFromHash(infoHash){
    return this.getFilesFromMagnet(`magnet:?xt=urn:btih:${infoHash}`, infoHash);
  }

  async getFilesFromMagnet(magnet, infoHash){
    const res = await this.#request('POST', '/magnets', {json: {magnet}, query: {client_ip: this.#ip}});
    return this.#mapFiles(res.data);
  }

  async getFilesFromBuffer(buffer, infoHash){
    let magnet;
    try {
      magnet = toMagnetURI(await parseTorrent(new Uint8Array(buffer)));
    }catch(err){
      if(!infoHash)throw err;
      magnet = `magnet:?xt=urn:btih:${infoHash}`;
    }
    return this.getFilesFromMagnet(magnet, infoHash);
  }

  async getDownload(file){
    if(!file.ready){
      throw new Error(ERROR.NOT_READY);
    }

    let link = file.url;
    if(!link){
      // Refresh the magnet, the link may not have been available when the files were listed
      const [magnetId, index] = `${file.id}`.split(':');
      const res = await this.#request('GET', `/magnets/${encodeURIComponent(magnetId)}`, {query: {client_ip: this.#ip}});
      link = (res.data?.files || []).find(f => `${f.index}` == index)?.link;
    }

    if(!link){
      throw new Error(ERROR.NOT_READY);
    }

    const res = await this.#request('POST', '/link/generate', {json: {link}, query: {client_ip: this.#ip}});
    if(!res.data?.link){
      throw new Error('StremThru: no link generated');
    }
    return res.data.link;
  }

  async getUserHash(){
    return createHash('md5').update(`${this.#store}:${this.#apiKey}`).digest('hex');
  }

  #mapFiles(magnet){
    if(!magnet?.files?.length){
      throw new Error(ERROR.NOT_READY);
    }
    const ready = READY_STATUSES.includes(magnet.status);
    return magnet.files.map(file => ({
      name: file.name,
      path: file.path || file.name,
      size: file.size,
      id: `${magnet.id}:${file.index}`,
      url: file.link || '',
      ready
    }));
  }

  async #request(method, path, {query, json} = {}){

    const headers = {
      'accept': 'application/json',
      'X-StremThru-Store-Name': this.#store,
      'X-StremThru-Store-Authorization': `Bearer ${this.#apiKey}`
    };

    let body;
    if(json){
      headers['content-type'] = 'application/json';
      body = JSON.stringify(json);
    }

    const search = query ? new URLSearchParams(Object.entries(query).filter(([, value]) => value)).toString() : '';
    const url = `${this.#baseUrl}/v0/store${path}${search ? `?${search}` : ''}`;
    const res = await fetch(url, {method, headers, body, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)});

    let data;
    try {
      data = await res.json();
    }catch(err){
      throw new Error(`StremThru: invalid response from ${path}, status ${res.status}`);
    }

    if(data.error){
      throw new Error(errorMessage(data.error));
    }

    return data;

  }

}

function errorMessage(error){
  const code = `${error.code || ''}`.toUpperCase();
  const message = `${error.message || ''}`;
  switch(code){
    case 'UNAUTHORIZED':
      return ERROR.EXPIRED_API_KEY;
    case 'FORBIDDEN':
      return /new (location|device)|email has been sent/i.test(message) ? ERROR.TWO_FACTOR_AUTH : ERROR.ACCESS_DENIED;
    case 'PAYMENT_REQUIRED':
      return ERROR.NOT_PREMIUM;
    case 'STORE_LIMIT_EXCEEDED':
    case 'TOO_MANY_REQUESTS':
      return ERROR.NOT_READY;
    default:
      return `StremThru error ${code}: ${message}`.trim();
  }
}
