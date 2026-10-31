import { isIP } from "node:net";

type ParsedIp = { family: 4 | 6; value: bigint; bits: 32 | 128 };

function parseAddress(raw: string): ParsedIp | undefined {
  const family = isIP(raw);
  if (family === 4) {
    const octets = raw.split(".").map(Number);
    const value = octets.reduce((acc, part) => (acc << 8n) | BigInt(part), 0n);
    return { family: 4, value, bits: 32 };
  }
  if (family !== 6 || raw.includes("%")) return undefined;
  let value = raw.toLowerCase();
  if (value.includes(".")) {
    const splitAt = value.lastIndexOf(":");
    const ipv4 = parseAddress(value.slice(splitAt + 1));
    if (!ipv4 || ipv4.family !== 4) return undefined;
    const upper = Number((ipv4.value >> 16n) & 0xffffn).toString(16);
    const lower = Number(ipv4.value & 0xffffn).toString(16);
    value = `${value.slice(0, splitAt)}:${upper}:${lower}`;
  }
  const halves = value.split("::");
  if (halves.length > 2) return undefined;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const parts = [...left, ...right];
  if (parts.some((part) => !/^[0-9a-f]{1,4}$/.test(part))) return undefined;
  if (halves.length === 1 && parts.length !== 8) return undefined;
  const zeros = 8 - parts.length;
  if (halves.length === 2 && zeros < 1) return undefined;
  const groups = [
    ...left,
    ...Array(halves.length === 2 ? zeros : 0).fill("0"),
    ...right,
  ];
  let result = 0n;
  for (const group of groups)
    result = (result << 16n) | BigInt(`0x${group || "0"}`);
  const mappedPrefix = BigInt("0xffff") << 32n;
  if (result >> 32n === mappedPrefix) {
    return { family: 4, value: result & 0xffffffffn, bits: 32 };
  }
  return { family: 6, value: result, bits: 128 };
}

function formatAddress(value: bigint, family: 4 | 6): string {
  if (family === 4)
    return [24n, 16n, 8n, 0n]
      .map((shift) => Number((value >> shift) & 255n))
      .join(".");
  const groups = Array.from({ length: 8 }, (_, index) =>
    Number((value >> BigInt((7 - index) * 16)) & 0xffffn).toString(16),
  );
  return groups.join(":");
}

export function normalizeCidr(raw: string): string {
  const pieces = raw.trim().split("/");
  if (pieces.length > 2) throw new TypeError("CIDR is invalid");
  const parsed = parseAddress(pieces[0]);
  if (!parsed) throw new TypeError("CIDR must contain an IPv4 or IPv6 address");
  const prefix = pieces[1] === undefined ? parsed.bits : Number(pieces[1]);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > parsed.bits)
    throw new TypeError("CIDR prefix is out of range");
  const mask =
    prefix === 0
      ? 0n
      : ((1n << BigInt(prefix)) - 1n) << BigInt(parsed.bits - prefix);
  return `${formatAddress(parsed.value & mask, parsed.family)}/${prefix}`;
}

export function ipMatchesCidr(ip: string, cidr: string): boolean {
  const parsedIp = parseAddress(
    ip.startsWith("::ffff:") && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip,
  );
  if (!parsedIp) return false;
  try {
    const normalized = normalizeCidr(cidr).split("/");
    const network = parseAddress(normalized[0]);
    const prefix = Number(normalized[1]);
    if (!network || network.family !== parsedIp.family) return false;
    const mask =
      prefix === 0
        ? 0n
        : ((1n << BigInt(prefix)) - 1n) << BigInt(parsedIp.bits - prefix);
    return (parsedIp.value & mask) === network.value;
  } catch {
    return false;
  }
}
