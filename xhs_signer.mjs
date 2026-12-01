import { JSDOM, VirtualConsole } from 'jsdom';
import fs from 'node:fs';
import crypto from 'node:crypto';

const CUSTOM_B64 = 'ZmserbBoHQtNP+wOcza/LpngG8yJq42KWYj0DSfdikx3VT16IlUAFM97hECvuRX5';
const STD_B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function customBase64(buf) {
  const s = Buffer.from(buf).toString('base64').replace(/=+$/, '');
  return [...s].map(c => CUSTOM_B64[STD_B64.indexOf(c)]).join('');
}

const md5 = b => crypto.createHash('md5').update(b).digest();
const sha1 = b => crypto.createHash('sha1').update(b).digest();

function makeNonce() {
  const b = crypto.randomBytes(4);
  const n = ((Date.now() >>> 0) + b.readUInt32LE(0)) >>> 0;
  b.writeUInt32LE(n, 0);
  return b;
}

export async function createSigner({ dsPath, userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36' } = {}) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://www.xiaohongshu.com/explore',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
    beforeParse(window) {
      const def = (obj, key, value) => {
        try { Object.defineProperty(obj, key, { value, configurable: true, writable: true }); } catch {}
      };
      def(window.navigator, 'userAgent', userAgent);
      def(window.navigator, 'platform', 'Win32');
      def(window.navigator, 'vendor', 'Google Inc.');
      def(window.navigator, 'language', 'zh-CN');
      def(window.navigator, 'languages', ['zh-CN', 'zh', 'en']);
      def(window.navigator, 'hardwareConcurrency', 8);
      def(window.navigator, 'deviceMemory', 8);
      def(window.navigator, 'webdriver', false);
      def(window, 'chrome', { runtime: {} });
      def(window, 'innerWidth', 1440);
      def(window, 'innerHeight', 900);
      def(window, 'outerWidth', 1440);
      def(window, 'outerHeight', 900);
      def(window, 'devicePixelRatio', 2);
      try {
        def(window.screen, 'width', 1920);
        def(window.screen, 'height', 1080);
        def(window.screen, 'availWidth', 1920);
        def(window.screen, 'availHeight', 1040);
      } catch {}
      window.matchMedia = window.matchMedia || (q => ({
        matches: false, media: q,
        addListener() {}, removeListener() {},
        addEventListener() {}, removeEventListener() {},
        dispatchEvent() { return false; },
      }));
      try { window.HTMLCanvasElement.prototype.getContext = () => null; } catch {}
      try { window.performance.getEntriesByName = () => []; } catch {}
      try { window.performance.getEntriesByType = () => []; } catch {}
      try { window.performance.mark = () => {}; } catch {}
      try { def(window, 'crypto', crypto.webcrypto); } catch {}
      try {
        const orig = window.Node.prototype.removeChild;
        window.Node.prototype.removeChild = function (child) {
          try { return orig.call(this, child); } catch { return child; }
        };
      } catch {}
    },
  });

  const window = dom.window;
  window.eval(fs.readFileSync(dsPath, 'utf8'));
  await new Promise(r => setTimeout(r, 100));

  if (typeof window.mnsv2 !== 'function') {
    dom.window.close();
    throw new Error('window.mnsv2 failed to initialize');
  }

  return {
    sign({ path, body = '', sskBase64 }) {
      const bodyString = typeof body === 'string' ? body : JSON.stringify(body);
      const input = path + bodyString;
      const x5 = md5(input).toString('hex');
      const urlHash = md5(path).toString('hex');
      const x3 = String(window.mnsv2(input, x5, urlHash));

      const ssk = Buffer.from(sskBase64, 'base64');
      if (ssk.length < 32) throw new Error('SSK must be at least 32 bytes');

      const nonce = makeNonce();
      const S = Buffer.concat([nonce, sha1(Buffer.concat([ssk, nonce])), ssk.subarray(32)]);
      const x7 = customBase64(S);
      const x6 = customBase64(sha1(Buffer.concat([md5(Buffer.from(x5, 'hex')), S])));

      const envelope = {
        x0: '4.4.3',
        x1: 'xhs-pc-web',
        x2: 'Windows',
        x3,
        x4: body ? (typeof body === 'string' ? 'string' : 'object') : '',
        x5,
        x6: { 'xhs-pc-web': x6 },
        x7: { 'xhs-pc-web': x7 },
      };

      return {
        'X-s': 'XYS_' + customBase64(Buffer.from(JSON.stringify(envelope))),
        'X-t': String(Date.now()),
      };
    },
    close() { dom.window.close(); },
  };
}
