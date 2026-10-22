import { randomBytes } from "node:crypto";
import {
  checkCrl,
  checkOcspResponse,
  ocspRequest,
  PortError,
  readCertificate,
  readTimestampResponse,
  type TimestampPort,
  timestampRequest,
  type ValidationData,
  vendorClient,
} from "@ofrecord/ports";

/**
 * Trusted timestamps from an RFC 3161 authority over HTTP (docs/deployment-profiles.md, Timestamp
 * authority): one TimeStampReq posted as `application/timestamp-query`, with a fresh nonce and the
 * authority's certificate asked for, and its answer verified before it is used: for the digest and
 * the nonce, signed by a certificate issued for timestamps, chaining to the authority certificate
 * the profile pins (`verifyTimestampToken`). That verification, not the transport, is what makes
 * plain HTTP, as most authorities serve, safe: a token from anyone on the path but the pinned
 * authority is refused. The profile lists the one address the adapter may call.
 *
 * For long-term validation (PAdES B-LT) it also fetches, for each certificate in a chain below its
 * anchor, the OCSP response its issuer's responder gives (RFC 6960, posted as
 * `application/ocsp-request`), or the CRL where the certificate names no responder, from the
 * address the certificate names, only at a host the profile lists, and checks it before answering.
 */
export interface Rfc3161Options {
  /** The authority's address, as the profile lists it. */
  url: string;
  /** The authority certificates the profile pins, DER: its root, or a CA or signer under it. */
  anchors: readonly Uint8Array[];
  /** The hosts a certificate's OCSP or CRL address may name, as the profile lists them. */
  revocationHosts?: readonly string[];
  /** Default 10 seconds: a package waits on two timestamps. */
  timeoutMs?: number;
  /** Tests answer here without a network. */
  fetch?: typeof fetch;
  /** The time a revocation answer must be current at; tests move it. */
  now?: () => Date;
}

/** The most a timestamp may hold: a token with its certificate chain is a few kilobytes. */
const MAX_ANSWER_BYTES = 256 * 1024;
/** The most a CRL may hold: an agency CA's runs to a few megabytes. */
const MAX_CRL_BYTES = 16 * 1024 * 1024;

export function rfc3161Timestamps(options: Rfc3161Options): TimestampPort {
  const url = new URL(options.url);
  const timeoutMs = options.timeoutMs ?? 10_000;
  const send = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const hosts = new Set((options.revocationHosts ?? []).map((h) => h.toLowerCase()));

  /** A client per service the adapter calls; every refusal of the port's is `provider_error`. */
  const clientOf = (who: string, maxBytes: number) =>
    vendorClient({ who, timeoutMs, maxBytes, fetch: send, refusal: () => "provider_error" });
  const authority = clientOf("timestamp authority", MAX_ANSWER_BYTES);
  const responder = clientOf("OCSP responder", MAX_ANSWER_BYTES);
  const crls = clientOf("CRL server", MAX_CRL_BYTES);

  /** The first address at a host the profile lists; a refusal naming the certificate otherwise. */
  const listed = (addresses: string[], subject: string): URL | null => {
    // An address the certificate holds that is no URL is none to ask.
    const usable = addresses.flatMap((address) => URL.parse(address) ?? []);
    const target = usable.find((u) => hosts.has(u.hostname.toLowerCase()));
    if (target) return target;
    if (!usable[0]) return null;
    throw new PortError(
      "provider_error",
      `The revocation address of ${subject} is at a host the profile does not list: ${usable[0].hostname}.`,
    );
  };

  /** One certificate's revocation answer from its issuer: OCSP when it names a responder, else its CRL. */
  const revocationOf = async (
    certificate: Uint8Array,
    issuer: Uint8Array,
  ): Promise<Partial<ValidationData>> => {
    const info = readCertificate(certificate);
    const subject = info.x509.subject.replaceAll("\n", ", ");
    const ocsp = listed(info.ocsp, subject);
    if (ocsp) {
      const answer = (
        await responder.ok(ocsp, {
          method: "POST",
          headers: {
            "content-type": "application/ocsp-request",
            accept: "application/ocsp-response",
          },
          body: Buffer.from(ocspRequest(certificate, issuer)),
        })
      ).bytes;
      checkOcspResponse(answer, certificate, issuer, now());
      return { ocsps: [answer] };
    }
    const crl = listed(info.crl, subject);
    if (!crl)
      throw new PortError(
        "provider_error",
        `The certificate of ${subject} names no OCSP responder or CRL, so it cannot be checked for revocation.`,
      );
    const list = (await crls.ok(crl, { method: "GET" })).bytes;
    checkCrl(list, certificate, issuer, now());
    return { crls: [list] };
  };

  return {
    authority: url.host,
    async timestamp(digest) {
      if (digest.byteLength !== 32)
        throw new PortError(
          "invalid_input",
          "The timestamp authority is asked only for a SHA-256 digest.",
        );
      const nonce = new Uint8Array(randomBytes(8));
      const answer = (
        await authority.ok(url, {
          method: "POST",
          headers: {
            "content-type": "application/timestamp-query",
            accept: "application/timestamp-reply",
          },
          body: Buffer.from(timestampRequest(digest, nonce)),
        })
      ).bytes;
      return readTimestampResponse(answer, { digest, nonce, anchors: options.anchors });
    },
    async validationData(chain) {
      const data: ValidationData = { certificates: [...chain], ocsps: [], crls: [] };
      // Each certificate but the last, checked with the one above it; the anchor needs none.
      for (let i = 0; i + 1 < chain.length; i++) {
        const found = await revocationOf(chain[i] as Uint8Array, chain[i + 1] as Uint8Array);
        data.ocsps.push(...(found.ocsps ?? []));
        data.crls.push(...(found.crls ?? []));
      }
      return data;
    },
  };
}
