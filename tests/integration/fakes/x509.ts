import { generateKeyPairSync, randomBytes, sign } from "node:crypto";

/**
 * A self-signed RSA certificate made at test time (no network, no openssl): enough DER to give a
 * test identity provider a signing key and the certificate an admin pastes into MeetPad.
 */

const length = (n: number): Buffer => (n < 0x80 ? Buffer.from([n]) : n < 0x100 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 0xff]));
const tlv = (tag: number, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
};
const seq = (...parts: Buffer[]) => tlv(0x30, ...parts);
const integer = (bytes: Buffer) => tlv(0x02, bytes[0] & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes);
const nullValue = Buffer.from([0x05, 0x00]);

function oid(dotted: string): Buffer {
  const [a, b, ...rest] = dotted.split(".").map(Number);
  const bytes = [40 * a + b];
  for (const n of rest) {
    const chunk = [n & 0x7f];
    for (let v = n >> 7; v > 0; v >>= 7) chunk.unshift((v & 0x7f) | 0x80);
    bytes.push(...chunk);
  }
  return tlv(0x06, Buffer.from(bytes));
}

const utcTime = (d: Date) => tlv(0x17, Buffer.from(`${d.toISOString().slice(2, 19).replace(/[-T:]/g, "")}Z`));
const name = (cn: string) => seq(tlv(0x31, seq(oid("2.5.4.3"), tlv(0x0c, Buffer.from(cn)))));
const sha256WithRsa = seq(oid("1.2.840.113549.1.1.11"), nullValue);

const pem = (label: string, der: Buffer) => `-----BEGIN ${label}-----\n${der.toString("base64").match(/.{1,64}/g)?.join("\n")}\n-----END ${label}-----\n`;

export type TestKeyPair = { privateKey: string; certificate: string };

export function selfSignedCertificate(commonName = "Test IdP", validDays = 365, now = Date.now()): TestKeyPair {
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  // A positive serial whose first byte is never zero: DER allows no leading zero byte, and OpenSSL
  // refuses such a certificate (it did about once in 500 runs).
  const serial = randomBytes(8);
  serial[0] = (serial[0] % 0x7f) + 1;
  const tbs = seq(
    tlv(0xa0, integer(Buffer.from([2]))),
    integer(serial),
    sha256WithRsa,
    name(commonName),
    seq(utcTime(new Date(now - 60_000)), utcTime(new Date(now + validDays * 86_400_000))),
    name(commonName),
    keys.publicKey.export({ type: "spki", format: "der" }),
  );
  const signature = sign("sha256", tbs, keys.privateKey);
  const certificate = seq(tbs, sha256WithRsa, tlv(0x03, Buffer.concat([Buffer.from([0]), signature])));
  return { privateKey: keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString(), certificate: pem("CERTIFICATE", certificate) };
}
