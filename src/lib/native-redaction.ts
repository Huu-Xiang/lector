// Mirrored in api/src/lib/native-redaction.ts for the separate API image.
const secretText =
  /(?:rfna_|rfnr_)[a-f0-9]{64}|([?&](?:ticket|code|state|challenge|token)=)[^&\s"']*/g;
const secretKey =
  /^(?:authorization|cookie|set-cookie|refreshToken|accessToken|x-readfox-auth-(?:code|verifier|challenge))$/i;
export function redactNativeSecrets<T>(value: T): T {
  const clean = (input: unknown, depth: number): unknown => {
    if (depth > 20) return '[redacted]';
    if (typeof input === 'string')
      return input.replace(
        secretText,
        (_match, prefix: string | undefined) => (prefix ?? '') + '[redacted]',
      );
    if (Array.isArray(input)) return input.map((v) => clean(v, depth + 1));
    if (input && typeof input === 'object')
      return Object.fromEntries(
        Object.entries(input).map(([k, v]) => [
          k,
          secretKey.test(k) ? '[redacted]' : clean(v, depth + 1),
        ]),
      );
    return input;
  };
  return clean(value, 0) as T;
}
