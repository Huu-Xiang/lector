export function decodeXml(bytes: Buffer): string {
  let encoding = 'utf-8';
  if (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) encoding = 'utf-8';
  else if ((bytes[0] === 255 && bytes[1] === 254) || (bytes[0] === 60 && bytes[1] === 0))
    encoding = 'utf-16le';
  else if ((bytes[0] === 254 && bytes[1] === 255) || (bytes[0] === 0 && bytes[1] === 60))
    encoding = 'utf-16be';
  else
    encoding =
      bytes
        .subarray(0, 256)
        .toString('ascii')
        .match(/<\?xml[^>]*encoding\s*=\s*['"]([^'"]+)['"]/i)?.[1] ?? encoding;
  return new TextDecoder(encoding, { fatal: true }).decode(bytes);
}
