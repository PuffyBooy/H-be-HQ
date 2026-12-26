// Einmalcodes aus einer Authenticator-App (TOTP nach RFC 6238).
import crypto from 'node:crypto';

const ZEICHEN = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function neuesGeheimnis() {
  return [...crypto.randomBytes(32)].map((b) => ZEICHEN[b & 31]).join('');
}

export function codeFuer(geheimnis, schritt) {
  let bits = '';
  for (const z of geheimnis) bits += ZEICHEN.indexOf(z).toString(2).padStart(5, '0');
  const schluessel = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const zaehler = Buffer.alloc(8);
  zaehler.writeBigUInt64BE(BigInt(schritt));
  const h = crypto.createHmac('sha1', schluessel).update(zaehler).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}

export const jetzigerSchritt = () => Math.floor(Date.now() / 30000);

// Liefert den Zeitschritt des Codes oder null. Eine Uhr darf 30 Sekunden falsch gehen,
// und jeder Code gilt nur einmal: "zuletzt" ist der Schritt des letzten benutzten Codes.
export function pruefeCode(geheimnis, eingabe, zuletzt = 0) {
  const code = String(eingabe ?? '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(code)) return null;
  const jetzt = jetzigerSchritt();
  for (const s of [jetzt, jetzt - 1, jetzt + 1]) {
    if (s > zuletzt && crypto.timingSafeEqual(Buffer.from(codeFuer(geheimnis, s)), Buffer.from(code))) return s;
  }
  return null;
}
