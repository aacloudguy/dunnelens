'use strict';
/**
 * A certificate of one's own, as DunneTurnstile makes for itself, for stand-ins that serve HTTPS in
 * tests. It is made in memory for every run, so no key is ever in the repository.
 */
const crypto = require('node:crypto');

function der(tag, ...parts) {
  const body = Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p) : p)));
  const n = body.length;
  const length = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
}

/** @returns {{ key: string, cert: string, fingerprint: Buffer }} PEM key and certificate; SHA-256 of the certificate's DER */
function selfSignedCert(name = 'stand-in') {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const ecdsaSha256 = der(0x30, der(0x06, Buffer.from('2a8648ce3d040302', 'hex')));
  const who = der(0x30, der(0x31, der(0x30, der(0x06, Buffer.from('550403', 'hex')), der(0x0c, name))));
  const serial = crypto.randomBytes(8);
  serial[0] = (serial[0] & 0x7f) | 0x40;
  const body = der(
    0x30,
    der(0xa0, der(0x02, Buffer.from([2]))), // version 3
    der(0x02, serial),
    ecdsaSha256,
    who,
    der(0x30, der(0x17, '250101000000Z'), der(0x17, '450101000000Z')),
    who,
    publicKey.export({ type: 'spki', format: 'der' }),
  );
  const raw = der(0x30, body, ecdsaSha256, der(0x03, Buffer.from([0]), crypto.sign('sha256', body, privateKey)));
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: new crypto.X509Certificate(raw).toString(),
    fingerprint: crypto.createHash('sha256').update(raw).digest(),
  };
}

module.exports = { selfSignedCert };
