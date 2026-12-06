// Parses release (torrent or file) names to find the series title, seasons and episodes,
// and decides whether a release contains a requested episode.

const MAX_RANGE = 2000;

const SEASON_WORDS = 'seasons?|saisons?|temporadas?|stagion[ei]|staffel|sezon';
// "E" alone must be glued to the number ("E05"), the words can be followed by a space ("Episode 5")
const EPISODE_PREFIX = '(?:(?:episodes?|[eé]pisodes?|episodios?|folge|ep)\\s?|e)';
const STOP_WORDS = new Set(['the', 'a', 'an', 'and', 'of', 'de', 'la', 'le', 'les', 'el', 'der', 'die', 'das']);

// Tokens that contain numbers but are never episode numbers.
const NOISE_PATTERNS = [
  /\b\d{3,4}\s?[pi]\b/gi,                          // 1080p, 720p, 1080i
  /\b\d{3,4}\s?x\s?\d{3,4}\b/gi,                     // 1920x1080
  /\b[xh]\s?26[45]\b/gi,                            // x264, h265, H 264
  /\b(?:hevc|avc|av1|vp9)\b/gi,
  /\b(?:10|12|8)\s?bits?\b/gi,
  /\b(?:dd|ddp|dd\+|aac|ac3|eac3|e ac3|dts|truehd|opus|flac|mp3|atmos)\s?\d(?:\s\d)?\b/gi,  // DDP5 1, AAC2 0
  /\b\d\s\d\s?ch\b/gi,                              // 5 1ch
  /\b\d{1,2}\s?ch\b/gi,                             // 6ch
  /\b(?:19|20)\d{2}\b/g,                            // years
  /\b[a-f0-9]{8}\b/gi,                              // CRC32 in anime releases
  /(?<=\d)v\d\b/gi                                  // 01v2 (revision)
];

const VIDEO_EXTENSIONS = new Set(['3g2', '3gp', 'avi', 'flv', 'mkv', 'mk3d', 'mov', 'mp2', 'mp4', 'm4v', 'mpe', 'mpeg', 'mpg', 'mpv', 'webm', 'wmv', 'ogm', 'ts', 'm2ts']);

export function normalizeTitle(str){
  return `${str || ''}`
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/['’`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function titleTokens(str){
  return normalizeTitle(str).split(' ').filter(word => word && !STOP_WORDS.has(word));
}

function range(from, to){
  from = parseInt(from);
  to = parseInt(to);
  if(!(to > from) || to - from > MAX_RANGE)return [from];
  return Array.from({length: to - from + 1}, (_, i) => from + i);
}

function uniqueSorted(values){
  return [...new Set(values.filter(Number.isFinite))].sort((a, b) => a - b);
}

/**
 * @param {string} name Release name (torrent name or file name, without folder)
 * @returns {{title: string, seasons: number[], episodes: number[], complete: boolean, year: number}}
 */
export function parseRelease(name){

  const raw = ` ${`${name || ''}`.replace(/\.[a-z0-9]{2,4}$/i, (ext) => VIDEO_EXTENSIONS.has(ext.slice(1).toLowerCase()) ? '' : ext)} `;
  // Spaced version: dots and underscores are separators in release names
  const spaced = raw.replace(/[._]/g, ' ').replace(/\s+/g, ' ');

  let seasons = [];
  let episodes = [];
  let titleEnd = spaced.length;
  const seasonSpans = [];
  const markEnd = (index) => { if(index >= 0 && index < titleEnd)titleEnd = index; };
  const markSeason = (match) => {
    markEnd(match.index);
    seasonSpans.push([match.index, match.index + match[0].length]);
  };

  // S01E05, S01E05E06, S01E05-E07, S01E05-07, S01 E05
  const seRe = /\bs(\d{1,2})\s?e(\d{1,4})((?:\s?(?:-|e|-e)\s?\d{1,4}(?!\d))*)(?![a-z0-9])/gi;
  for(const match of spaced.matchAll(seRe)){
    markEnd(match.index);
    seasons.push(parseInt(match[1]));
    const first = parseInt(match[2]);
    const rest = [...match[3].matchAll(/(-)?\s?e?\s?(\d{1,4})/gi)];
    if(rest.length && rest[0][1] && rest.length == 1){
      episodes.push(...range(first, rest[0][2]));
    }else{
      episodes.push(first, ...rest.map(r => parseInt(r[2])));
    }
  }

  // 1x05, 1x05-07, 1x05-1x07
  if(!episodes.length){
    const xRe = /(?<![a-z0-9])(\d{1,2})x(\d{1,3})(?:\s?-\s?(?:\d{1,2}x)?(\d{1,3}))?(?![a-z0-9])/gi;
    for(const match of spaced.matchAll(xRe)){
      markEnd(match.index);
      seasons.push(parseInt(match[1]));
      episodes.push(...(match[3] ? range(match[2], match[3]) : [parseInt(match[2])]));
    }
  }

  if(!seasons.length){
    // S01-S03, S01-03, S01 to S03
    for(const match of spaced.matchAll(/\bs(\d{1,2})\s?(?:-|~|to|a)\s?s?(\d{1,2})\b/gi)){
      markSeason(match);
      seasons.push(...range(match[1], match[2]));
    }
    // Season 1, Season 1-3, Seasons 1 to 3, Saison 2, Temporada 1 e 2
    const seasonWordRe = new RegExp(`\\b(?:${SEASON_WORDS})\\s?(\\d{1,2})(?:\\s?(?:-|~|to|a|à|&|and|e|y)\\s?(\\d{1,2}))?\\b`, 'gi');
    for(const match of spaced.matchAll(seasonWordRe)){
      markSeason(match);
      seasons.push(...(match[2] ? range(match[1], match[2]) : [parseInt(match[1])]));
    }
    // 2nd Season
    for(const match of spaced.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)\s(?:season|saison)\b/gi)){
      markSeason(match);
      seasons.push(parseInt(match[1]));
    }
    // S01, S02 S03 (standalone)
    for(const match of spaced.matchAll(/\bs(\d{1,2})\b/gi)){
      markSeason(match);
      seasons.push(parseInt(match[1]));
    }
  }

  // Episodes without season (mostly anime): E05, EP05, Episode 5, - 05, [05], 001-190
  if(!episodes.length){
    let cleaned = spaced;
    for(const [start, end] of seasonSpans){
      cleaned = cleaned.slice(0, start) + ' '.repeat(end - start) + cleaned.slice(end);
    }
    for(const pattern of NOISE_PATTERNS)cleaned = cleaned.replace(pattern, m => ' '.repeat(m.length));

    const bareRange = /(?<![a-z0-9])(\d{2,4})\s?(?:-|~)\s?(\d{2,4})(?![a-z0-9])/gi;   // "001-190"
    const patterns = [
      new RegExp(`(?<![a-z0-9])${EPISODE_PREFIX}(\\d{1,4})(?:\\s?(?:-|~|to|a)\\s?${EPISODE_PREFIX}?(\\d{1,4}))?(?![a-z0-9])`, 'gi'),
      /\s-\s(\d{1,4})(?:\s?(?:-|~)\s?(\d{1,4}))?(?=\s|$|\[|\()/g,    // " - 05", " - 01-12"
      /\[(\d{1,4})(?:\s?(?:-|~)\s?(\d{1,4}))?\]/g,                    // "[05]", "[01-12]"
      /\((\d{1,4})\s?(?:-|~)\s?(\d{1,4})\)/g,                         // "(01-26)"
      bareRange,
      /^\s*(\d{1,4})()\s*$/g                                          // file named "05.mkv"
    ];
    for(const pattern of patterns){
      for(const match of cleaned.matchAll(pattern)){
        // Bare ranges must have the same number of digits on both sides ("001-190")
        if(pattern === bareRange && match[1].length != match[2].length)continue;
        markEnd(match.index);
        episodes.push(...(match[2] ? range(match[1], match[2]) : [parseInt(match[1])]));
      }
      if(episodes.length)break;
    }
  }

  const completeMatch = spaced.match(/\b(complete|integrale|batch|all seasons|full series)\b/i);
  if(completeMatch)markEnd(completeMatch.index);

  // A year at the very start is the title itself ("1923", "2012")
  const yearMatch = [...spaced.matchAll(/(?<![a-z0-9])(19\d{2}|20\d{2})(?![a-z0-9])/gi)]
    .filter(match => /[a-z]/i.test(spaced.slice(0, match.index)))
    .pop();
  if(yearMatch)markEnd(yearMatch.index);

  const qualityMatch = spaced.match(/\b(\d{3,4}p|2160|4k|uhd|web ?dl|webrip|bluray|bdrip|hdtv|remux)\b/i);
  if(qualityMatch)markEnd(qualityMatch.index);

  // Remove leading release group tags such as "[Reaktor]"
  const title = normalizeTitle(spaced.slice(0, titleEnd).replace(/^\s*(\[[^\]]*\]\s*)+/, ''));

  return {
    title,
    seasons: uniqueSorted(seasons),
    episodes: uniqueSorted(episodes),
    complete: !!completeMatch,
    year: yearMatch ? parseInt(yearMatch[1]) : 0
  };

}

/**
 * Checks that a release title is about the requested series.
 * The words of one of the names must be in the release title (one word may be missing
 * for names of 3 words or more, e.g. "Marvel's"), and the release title can't have many more
 * words than the name (sub-titles such as an anime part name are allowed).
 */
export function titleMatches(releaseTitle, names){
  const releaseWords = titleTokens(releaseTitle);
  if(!releaseWords.length)return false;
  return names.filter(Boolean).some(name => {
    const nameWords = [...new Set(titleTokens(name))];
    if(!nameWords.length)return true;
    const found = nameWords.filter(word => releaseWords.includes(word)).length;
    const missing = nameWords.length - found;
    const extra = releaseWords.length - found;
    return missing <= (nameWords.length >= 3 ? 1 : 0) && found > 0 && extra <= Math.max(4, nameWords.length);
  });
}

/**
 * Absolute episode number (anime numbering) from the episodes list of the series, specials excluded.
 */
export function absoluteEpisodeNumber(episodes, season, episode){
  const list = (episodes || [])
    .filter(e => e.season > 0)
    .sort((a, b) => a.season - b.season || a.episode - b.episode);
  const index = list.findIndex(e => e.season == season && e.episode == episode);
  return index >= 0 ? index + 1 : 0;
}

/**
 * Season named by a release that has no season tag, from the words that follow the series name
 * ("JoJo's Bizarre Adventure Diamond is Unbreakable" -> the season named "Diamond is Unbreakable").
 * Needs season names (TMDB metadata). Returns 0 when unknown.
 */
export function inferSeason(releaseTitle, target){
  const seasonNames = Object.entries(target.seasonNames || {});
  if(!seasonNames.length)return 0;
  const seriesWords = new Set((target.names || []).flatMap(titleTokens));
  const extraWords = titleTokens(releaseTitle).filter(word => !seriesWords.has(word));
  if(!extraWords.length)return 0;
  const seasons = seasonNames.filter(([, name]) => {
    const words = titleTokens(name).filter(word => !seriesWords.has(word));
    return words.length && words.every(word => extraWords.includes(word));
  }).map(([season]) => parseInt(season));
  return seasons.length == 1 ? seasons[0] : 0;
}

// Adds the inferred season to a parsed release without season tag
export function applySeasonInference(parsed, target){
  if(!parsed.seasons.length){
    const season = inferSeason(parsed.title, target);
    if(season){
      parsed.seasons = [season];
      parsed.seasonInferred = true;
    }
  }
  return parsed;
}

/**
 * Decides if a parsed release contains the requested episode.
 * @param {object} parsed parseRelease() result
 * @param {{season: number, episode: number, absoluteEpisode?: number}} target
 * @returns {'episode'|'pack'|'relative'|'unknown'|false}
 *  - episode: the release is this single episode
 *  - pack: the release contains several episodes including this one (season or series pack)
 *  - relative: no season, but the episode number is the requested one (anime numbered per part):
 *    probably right, the season can't be verified
 *  - unknown: no season or episode information, the files must be checked
 *  - false: the release does not contain this episode
 */
export function matchEpisode(parsed, target){
  const {season, episode, absoluteEpisode} = target;
  const kind = (episodes) => episodes.length == 1 ? 'episode' : 'pack';

  if(parsed.seasons.length){
    if(!parsed.seasons.includes(season))return false;
    if(!parsed.episodes.length)return 'pack';
    if(parsed.seasons.length == 1 && parsed.episodes.includes(episode))return kind(parsed.episodes);
    // Some anime releases keep the absolute number with a season tag (S03E92)
    if(absoluteEpisode && parsed.seasons.length == 1 && parsed.episodes.includes(absoluteEpisode))return kind(parsed.episodes);
    return false;
  }

  if(parsed.episodes.length){
    if(absoluteEpisode && parsed.episodes.includes(absoluteEpisode))return kind(parsed.episodes);
    if(season == 1 && parsed.episodes.includes(episode))return kind(parsed.episodes);
    if(parsed.episodes.includes(episode))return 'relative';
    return false;
  }

  if(parsed.complete)return 'pack';

  return 'unknown';
}

export function isVideoFile(name){
  const extension = `${name || ''}`.split('.').pop().toLowerCase();
  return VIDEO_EXTENSIONS.has(extension);
}

function isSample(name){
  return /(^|[^a-z])(sample|trailer|ncop|nced|preview)([^a-z]|$)/i.test(name);
}

/**
 * Finds the file of the requested episode inside a torrent.
 * @param {Array<{name: string, path?: string, size: number}>} files
 * @param {object} target {season, episode, absoluteEpisode, names, seasonNames, episodeCounts}
 * @param {object} [torrentParsed] parseRelease() result of the torrent name, used when files have no season
 * @returns {{file: object, verified: boolean}|null}
 *  verified is false when the files have no season and the season could not be confirmed
 *  (pack named after an anime part, files numbered "- 18").
 */
export function locateEpisodeFile(files, target, torrentParsed){
  const videos = (files || []).filter(file => isVideoFile(file.name) && !isSample(file.path || file.name));
  if(!videos.length)return null;

  const largest = (items) => items.sort((a, b) => b.size - a.size)[0];
  const torrentSeasons = torrentParsed?.seasons || [];

  const parsedFiles = videos.map(file => {
    const parts = `${file.path || file.name}`.replace(/\\/g, '/').split('/').filter(Boolean);
    const parsed = parseRelease(parts.pop());
    if(!parsed.seasons.length){
      // Season from the folders ("Season 2/Episode 04.mkv", "Diamond is Unbreakable/18.mkv"), then from the torrent name
      const folderSeason = parts.reverse()
        .map(part => applySeasonInference(parseRelease(part), target).seasons)
        .find(seasons => seasons.length == 1);
      if(folderSeason)parsed.seasons = folderSeason;
      else if(torrentSeasons.length == 1 && parsed.episodes.length)parsed.seasons = torrentSeasons;
    }
    return {file, parsed};
  }).filter(({parsed}) => parsed.episodes.length);

  const verified = parsedFiles.filter(({parsed}) => ['episode', 'pack'].includes(matchEpisode(parsed, target)));
  if(verified.length){
    return {file: largest(verified.map(({file}) => file)), verified: true};
  }

  // Files numbered without season: the number is the episode of a part (season) of the series
  const unseasoned = parsedFiles.filter(({parsed}) => !parsed.seasons.length);
  if(unseasoned.length){
    const numbers = new Set(unseasoned.flatMap(({parsed}) => parsed.episodes));
    const maxNumber = Math.max(...numbers);
    const counts = target.episodeCounts || {};
    const count = counts[target.season] || 0;
    // More episodes than the requested season has: another part, or an absolute numbering without this episode
    if(!(count && maxNumber > count)){
      const candidates = unseasoned.filter(({parsed}) => parsed.episodes.includes(target.episode)).map(({file}) => file);
      if(candidates.length){
        // The pack has exactly the episodes of the requested season, and no other season has this count
        const sameCount = Object.values(counts).filter(c => c == count).length;
        return {file: largest(candidates), verified: !!count && numbers.size == count && sameCount == 1};
      }
    }
  }

  // Single-episode torrent whose file name has no episode information
  if(torrentParsed && videos.length == 1){
    const match = matchEpisode(torrentParsed, target);
    if(match == 'episode')return {file: videos[0], verified: true};
    if(match == 'relative')return {file: videos[0], verified: false};
  }

  return null;
}

/**
 * Strict version of locateEpisodeFile: only returns a file whose season and episode are verified.
 * @returns {object|false}
 */
export function findEpisodeFile(files, target, torrentParsed){
  const result = locateEpisodeFile(files, target, torrentParsed);
  return result?.verified ? result.file : false;
}
