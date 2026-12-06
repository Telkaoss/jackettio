import debridlink from './debrid/debridlink.js';
import alldebrid from './debrid/alldebrid.js';
import realdebrid from './debrid/realdebrid.js';
import premiumize from './debrid/premiumize.js';
import torbox from './debrid/torbox.js';
import stremthru, {STORE_SHORT_NAMES} from './debrid/stremthru.js';
export {ERROR} from './debrid/const.js';

/*
 * Every debrid module implements:
 *  static id, name, shortName, configFields
 *  static cacheCheckAvailable: true when getTorrentsCached can find cached torrents
 *  getTorrentsCached(torrents): torrents available instantly. When the service lists the files,
 *    they are set on `torrent.cachedFiles` ([{name, path, size}]) so the episode file can be checked.
 *  getProgressTorrents(torrents): {[infoHash]: {percent, speed}}
 *  getFilesFromHash(infoHash), getFilesFromMagnet(magnet, infoHash), getFilesFromBuffer(buffer, infoHash):
 *    [{name, path, size, id, url, ready}]
 *  getDownload(file): direct link, or throws ERROR.*
 *  getUserHash(): hash of the credentials, used in cache keys
 */
const native = {realdebrid, alldebrid, debridlink, premiumize, torbox};

// Services without a module in Jackettio, available only through a StremThru instance
const stremthruOnly = {
  easydebrid: {name: 'EasyDebrid', href: 'https://easydebrid.com'},
  offcloud: {name: 'Offcloud', label: 'Offcloud Email:Password', href: 'https://offcloud.com'},
  pikpak: {name: 'PikPak', label: 'PikPak Email:Password', href: 'https://mypikpak.com'}
};

export function instance(userConfig) {
  const {debridId} = userConfig;

  if(debridId == 'stremthru'){
    return new stremthru(userConfig);
  }

  if(!native[debridId] && !stremthruOnly[debridId]){
    throw new Error(`Debrid service "${debridId}" does not exist`);
  }

  // Optional: use StremThru as a proxy for the selected service
  if(userConfig.useStremThru && userConfig.stremthruUrl){
    return new stremthru({...userConfig, debridId: 'stremthru', stremthruStore: debridId});
  }

  if(stremthruOnly[debridId]){
    throw new Error(`${stremthruOnly[debridId].name} requires a StremThru instance, enable StremThru in the addon configuration`);
  }

  return new native[debridId](userConfig);
}

export async function list() {
  const values = Object.values(native).map(debrid => ({
    id: debrid.id,
    name: debrid.name,
    shortName: debrid.shortName,
    configFields: debrid.configFields,
    requiresStremThru: false
  }));

  for(const [id, {name, label, href}] of Object.entries(stremthruOnly)){
    values.push({
      id,
      name: `${name} (via StremThru)`,
      shortName: STORE_SHORT_NAMES[id] || 'ST',
      configFields: [{
        type: 'text',
        name: 'debridApiKey',
        label: label || `${name} API Key`,
        required: true,
        href: {value: href, label: `Open ${name}`}
      }],
      requiresStremThru: true
    });
  }

  values.push({
    id: stremthru.id,
    name: 'StremThru (custom store)',
    shortName: stremthru.shortName,
    configFields: stremthru.configFields,
    requiresStremThru: false
  });

  return values;
}
