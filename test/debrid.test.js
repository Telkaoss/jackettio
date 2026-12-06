import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

process.env.DATA_FOLDER = mkdtempSync(path.join(tmpdir(), 'jackettio-test-'));

const debrid = await import('../src/lib/debrid.js');
const {encodeUserConfig, decodeUserConfig} = await import('../src/lib/util.js');

test('native modules are used without StremThru', () => {
  assert.equal(debrid.instance({debridId: 'torbox', debridApiKey: 'k'}).constructor.id, 'torbox');
  assert.equal(debrid.instance({debridId: 'realdebrid', debridApiKey: 'k'}).constructor.id, 'realdebrid');
  // StremThru enabled without URL: ignored
  assert.equal(debrid.instance({debridId: 'realdebrid', debridApiKey: 'k', useStremThru: true, stremthruUrl: ''}).constructor.id, 'realdebrid');
});

test('StremThru is used as a proxy only when configured', () => {
  const instance = debrid.instance({debridId: 'realdebrid', debridApiKey: 'k', useStremThru: true, stremthruUrl: 'http://stremthru:8080/'});
  assert.equal(instance.constructor.id, 'stremthru');
  assert.equal(instance.shortName, 'RD');
});

test('StremThru-only services explain what is missing', () => {
  assert.throws(() => debrid.instance({debridId: 'offcloud', debridApiKey: 'k'}), /requires a StremThru instance/);
  assert.equal(debrid.instance({debridId: 'offcloud', debridApiKey: 'k', useStremThru: true, stremthruUrl: 'http://st'}).shortName, 'OC');
  assert.throws(() => debrid.instance({debridId: 'nope'}), /does not exist/);
});

test('list contains every service once', async () => {
  const ids = (await debrid.list()).map(d => d.id);
  assert.deepEqual([...new Set(ids)].length, ids.length);
  for(const id of ['realdebrid', 'alldebrid', 'debridlink', 'premiumize', 'torbox', 'easydebrid', 'offcloud', 'pikpak', 'stremthru']){
    assert.ok(ids.includes(id), id);
  }
});

test('user config encoding is URL safe and reads old configs', () => {
  const config = {debridId: 'torbox', excludeKeywords: ['légendé', '???>>>']};
  const encoded = encodeUserConfig(config);
  assert.doesNotMatch(encoded, /[+/=]/);
  assert.deepEqual(decodeUserConfig(encoded), config);
  // Config created by the old configure page with btoa()
  assert.deepEqual(decodeUserConfig(btoa(JSON.stringify({debridId: 'realdebrid', excludeKeywords: ['é']}))), {debridId: 'realdebrid', excludeKeywords: ['é']});
  assert.throws(() => decodeUserConfig('not json'));
});
