/**
 * Scrub credentials from text before it is shown or logged.
 * Ported from walidboulanouar/freefall src/freefall/redact.py (MIT).
 *
 * Gateways sometimes echo a request back in an error: the key in a `?key=`
 * query, an `Authorization: Bearer ...` header, or the raw key in a message.
 * `redact` replaces every configured secret value (env vars named *_KEY,
 * *_TOKEN, *_SECRET, *_API_KEY plus any registered with rememberEnv) and
 * common token shapes with `[redacted]` and keeps the rest.
 */

export const MARK = '[redacted]';
const SECRET_SUFFIXES = ['_API_KEY', '_KEY', '_TOKEN', '_SECRET'];
const MIN_SECRET_LEN = 8;
export const MAX_SCAN = 64 * 1024;
const AUTH_SCHEMES =
  '(?:Token|ApiKey|API-Key|OAuth|Digest|Negotiate|Hawk|Mutual|HOBA|MAC|HMAC|AWS4-HMAC-SHA256|SCRAM-SHA-[0-9]+)';

const extraEnvs = new Set<string>();

/** Treat env var `name` as holding a secret from now on. */
export function rememberEnv(name: string): void {
  if (name) extraEnvs.add(name);
}

function secretEnvNames(env: NodeJS.ProcessEnv): Set<string> {
  const names = new Set<string>(extraEnvs);
  for (const k of Object.keys(env)) {
    const up = k.toUpperCase();
    if (SECRET_SUFFIXES.some((s) => up.endsWith(s))) names.add(k);
  }
  return names;
}

/** Values of every secret env var that is set, longest first. */
export function configuredSecrets(env: NodeJS.ProcessEnv = process.env): string[] {
  const values = new Set<string>();
  for (const n of secretEnvNames(env)) {
    const v = env[n] ?? '';
    if (v.length >= MIN_SECRET_LEN) values.add(v);
  }
  return [...values].sort((a, b) => b.length - a.length);
}

/** user:password@ in a URL: scrub from the first :// to the last "@" of the token. */
function scrubUrlCredentials(token: string): string {
  const start = token.indexOf('://');
  if (start < 0) return token;
  const at = token.lastIndexOf('@');
  if (at < start + 3) return token;
  return token.slice(0, start) + '://' + MARK + token.slice(at);
}

const PATTERNS: Array<[RegExp, string]> = [
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=%-]{6,}/gi, '$1 ' + MARK],
  [new RegExp('(authorization"?\\s*[:=]\\s*"?' + AUTH_SCHEMES + '\\s+)[^\\s"\',;&}]{6,}', 'gi'), '$1' + MARK],
  [
    new RegExp(
      '(authorization"?\\s*[:=]\\s*"?)(?!\\s*(?:(?:Bearer|Basic)|' + AUTH_SCHEMES + ')\\b)[^\\r\\n"\']+',
      'gi',
    ),
    '$1' + MARK,
  ],
  [
    /([?&;](?:key|api[_-]?key|apikey|access[_-]?token|token|secret|sig|signature|x-amz-signature|x-amz-security-token|x-amz-credential|x-goog-signature|x-goog-credential)=)[^&\s"'<>]+/gi,
    '$1' + MARK,
  ],
  [
    new RegExp(
      '((?:x-goog-api-key|x-api-key|api[_-]?key|access[_-]?token|authorization)"?\\s*[:=]\\s*"?)(?!Bearer\\b|Basic\\b|' +
        AUTH_SCHEMES +
        '\\b)[^\\s"\',;&}]{6,}',
      'gi',
    ),
    '$1' + MARK,
  ],
  [
    /(\b(?:signature|accountkey|sharedaccesskey|sharedaccesssignature)"?\s*=\s*"?)[^\s"',;&}]{6,}/gi,
    '$1' + MARK,
  ],
  [
    /(\b(?:refresh|id|session|auth|csrf|xsrf|bearer|oauth)[_-]?token"?\s*[:=]\s*"?|\b(?:client|app|consumer|private)[_-]?(?:secret|key)"?\s*[:=]\s*"?)[^\s"',;&}]{6,}/gi,
    '$1' + MARK,
  ],
  [
    /((?<![A-Za-z0-9])(?:secret|session|access)[_-]?(?:access[_-]?)?key["']?\s*[:=]\s*(["']?))[^\s"',;&}]{6,}/gi,
    '$1' + MARK,
  ],
  [/(\b(?:set-)?cookie"?\s*:\s*"?)[^\r\n"']+/gi, '$1' + MARK],
  [
    /(\b(?:(?:refresh|id|session|auth|access|csrf|xsrf|bearer|oauth)[_-]?token|(?:client|app|consumer|private|api)[_-]?(?:secret|key)|(?:secret|session|access)[_-]?(?:access[_-]?)?key|secret|token)["']?\s*[:=]\s*(["']))(?:\\.|(?!\2)[^\\\r\n]){4,}(?=\2)/gi,
    '$1' + MARK,
  ],
  [/((?:password|passwd|pwd|passphrase|(?<=[_-])pass|(?<![\w-])pass(?==))["']?\s*[:=]\s*(["']))(?:\\.|(?!\2)[^\\\r\n]){4,}(?=\2)/gi, '$1' + MARK],
  [/((?:password|passwd|pwd|passphrase|(?<=[_-])pass|(?<![\w-])pass(?==))"?\s*[:=]\s*"?)[^\s"',;&}]{4,}/gi, '$1' + MARK],
  [/((?<![A-Za-z0-9])(?:secret|token)\s*[:=]\s*)[^\s"',;&}]{8,}/gi, '$1' + MARK],
  [
    /(--(?:[a-z0-9]+-)*(?:password|passwd|passphrase|pass|token|secret|api-?key|access-?key|secret-?key)[ \t]+)(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/gi,
    '$1' + MARK,
  ],
  [/(\s(?:-u|-U|--user|--proxy-user)[ \t]+|\s--(?:proxy-)?user=)(?:"[^"\r\n:]+:[^"\r\n]+"|'[^'\r\n:]+:[^'\r\n]+'|[^\s"':]+:[^\s"']+)/g, '$1' + MARK],
  [/(\bcurl\b[^\r\n|;&]*?\s-u)(?:"[^"\r\n:]*:[^"\r\n]+"|'[^'\r\n:]*:[^'\r\n]+'|[^\s"':]*:[^\s"']+)/g, '$1' + MARK],
  [/(\b(?:mysql|mysqldump|mysqladmin|mysqlsh|mysqlpump|mysqlcheck|mysqlimport|mariadb)\b[^\r\n|;&]*?\s-p)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/gi, '$1' + MARK],
  [/(\b(?:sshpass|mongo|mongosh|mongodump|mongorestore|(?:docker|podman)\s+login)\b[^\r\n|;&]*?\s-p[ \t]+)(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/gi, '$1' + MARK],
  [/(\bopenssl\b[^\r\n|;&]*?\s-(?:pass|passin|passout|password)[ \t]+["']?pass:)[^\s"']+/gi, '$1' + MARK],
  [/(\b(?:zip|unzip|zipcloak|ssh-keygen)\b[^\r\n|;&]*?\s-[PN][ \t]+)(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/g, '$1' + MARK],
  [/(\b(?:7(?:z|za|zr|zz)|rar|unrar)\b[^\r\n|;&]*?\s-p)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/g, '$1' + MARK],
  [/(\bopenssl\b[^\r\n|;&]*?\s-k[ \t]+)(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/g, '$1' + MARK],
  [/(\bhtpasswd\b[^\r\n|;&]*?\s-[a-zA-Z]*b[a-zA-Z]*[ \t]+(?:\S+[ \t]+){2})(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/g, '$1' + MARK],
  [/(\bldap(?:search|modify|add|delete|passwd|compare|modrdn)\b[^\r\n|;&]*?\s-w[ \t]+)(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/g, '$1' + MARK],
  [/(\b(?:smbclient|rpcclient|smbmap|smbget|mount\.cifs)\b[^\r\n|;&]*?\s(?:-U|--user(?:name)?=?)[ \t]*["']?[^\s"'%]+%)(?:[^\s"']{4,})/g, '$1' + MARK],
  [/(\blftp\b[^\r\n|;&]*?\s-u[ \t]+["']?[^\s"',]+,)(?:[^\s"']{4,})/g, '$1' + MARK],
  [/(\b(?:mosquitto_(?:pub|sub|rr)|evil-winrm)\b[^\r\n|;&]*?\s-[Pp][ \t]+)(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/g, '$1' + MARK],
  [/(\b(?:xfreerdp3?|wlfreerdp)\b[^\r\n|;&]*?\s\/p:)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/g, '$1' + MARK],
  [/(\bcmdkey\b[^\r\n|;&]*?\s\/pass:)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/gi, '$1' + MARK],
  [/(\b(?:psexec6?4?(?:\.exe)?|crackmapexec|netexec|nxc|hydra|medusa)\b[^\r\n|;&]*?\s-p[ \t]+)(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/g, '$1' + MARK],
  [/(\bnmcli\b[^\r\n|;&]*?\spassword[ \t]+)(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/g, '$1' + MARK],
  [/(\bschtasks\b[^\r\n|;&]*?\s\/rp[ \t]+)(?!\/)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/gi, '$1' + MARK],
  [/(\b(?:plink|pscp|psftp|putty|winscp)(?:\.exe)?\b[^\r\n|;&]*?\s-pw[ \t]+)(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/gi, '$1' + MARK],
  [/(\bnet1?\s+use\b[^\r\n|;&]*?\s\\\\\S+[ \t]+)(?![\/*-])(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/gi, '$1' + MARK],
  [/(\bnet1?\s+use\b[^\r\n|;&]*?\s\/user:\S+[ \t]+)(?![\/*-])(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/gi, '$1' + MARK],
  [/(\bnet1?\s+user\s+(?![\/*-])[^\s"'\/]+[ \t]+)(?![\/*-])(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/gi, '$1' + MARK],
  [/(\bwinrs\b[^\r\n|;&]*?\s(?:-p|\/p|-password|\/password):)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/gi, '$1' + MARK],
  [/(\b(?:snmp(?:get|getnext|walk|bulkwalk|set|table|status|trap|usm)|snmpbulkget)\b[^\r\n|;&]*?\s-A[ \t]+)(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/g, '$1' + MARK],
  [/(\b(?:snmp(?:get|getnext|walk|bulkwalk|set|table|status|trap|usm)|snmpbulkget)\b[^\r\n|;&]*?\s-X[ \t]+)(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/g, '$1' + MARK],
  [/(\baz\s+login\b[^\r\n|;&]*?\s-p[ \t]+)(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/g, '$1' + MARK],
  [/(\b(?:useradd|usermod)\b[^\r\n|;&]*?\s-p[ \t]+)(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/g, '$1' + MARK],
  [/(\bipmitool\b[^\r\n|;&]*?\s-P[ \t]+)(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/g, '$1' + MARK],
  [/(\bConvertTo-SecureString\b[^\r\n|;&]*?\s(?:-String[ \t]+|-s[ \t]+)?)(?![-$])(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})(?=[^\r\n|;&]*\s-AsPlainText\b)/gi, '$1' + MARK],
  [/(\brdesktop\b[^\r\n|;&]*?\s-p[ \t]+)(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/g, '$1' + MARK],
  [/(\bimapsync\b[^\r\n|;&]*?\s--password[12][ \t]+)(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/g, '$1' + MARK],
  [/(\bcurl\b[^\r\n|;&]*?\s(?:-E|--cert)[ \t]+["']?[^\s"':]+:)(?:[^\s"']{4,})/g, '$1' + MARK],
  [/(\bkeytool\b[^\r\n|;&]*?\s-(?:src|dest)?(?:store|key)pass[ \t]+)(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/g, '$1' + MARK],
  [/(\bsshpass\b[^\r\n|;&]*?\s-p)(?![ \t-])(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/g, '$1' + MARK],
  [/(\b(?:sqlplus|sqlldr|rman|expdp|impdp)\b[^\r\n|;&]*?\s[^\s"'\/@-][^\s"'\/@]*\/)[^\s"'@]{4,}(?=@|\s|$)/gi, '$1' + MARK],
  [/(\bsqlcmd\b[^\r\n|;&]*?\s-P[ \t]+)(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/g, '$1' + MARK],
  [/(\bredis-cli\b[^\r\n|;&]*?\s-a[ \t]+)(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/gi, '$1' + MARK],
  [/(\baws\s+configure\s+set\s+(?:[\w.-]+\.)?aws_(?:secret_access_key|session_token)[ \t]+)(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/gi, '$1' + MARK],
  [/(\bcurl\b[^\r\n|;&]*?\s(?:-b|--cookie)[ \t]+)(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/gi, '$1' + MARK],
  [/(\b[A-Za-z][\w]*(?:-[A-Za-z0-9]+)*-(?:key|token|secret)"?\s*:\s*"?)[^\s"',;&}]{6,}/gi, '$1' + MARK],
  [/(--oauth2-bearer=)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/gi, '$1' + MARK],
  [/((?<![A-Za-z0-9])_(?:authToken|auth|password)\s*=\s*["']?)[^\s"',;&}]{4,}/gi, '$1' + MARK],
  [/(\bnpm\s+config\s+set\s+(?:\S+:)?_(?:authToken|auth|password)[ \t]+)(?!-)(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"']{4,})/gi, '$1' + MARK],
  [/\bsk-[A-Za-z0-9_-]{8,}/g, MARK],
  [/\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/g, MARK],
  [/\bxox[abcdposre]-[A-Za-z0-9-]{8,}/g, MARK],
  [/\bvc[kpiar]_[A-Za-z0-9_-]{16,}/g, MARK],
  [/\bvercel_blob_rw_[A-Za-z0-9]{8,}_[A-Za-z0-9]{30,}/g, MARK],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, MARK],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, MARK],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, MARK],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, MARK],
  [/\bnpm_[A-Za-z0-9]{36}\b/g, MARK],
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, MARK],
  [/\bgl(?:rt|ptt|dt|cbt|oas|ft|imt|agent|soat)-[A-Za-z0-9_-]{20,}/g, MARK],
  [/\bxapp-\d-[A-Za-z0-9]+-\d+-[A-Za-z0-9]{20,}/g, MARK],
  [/\brubygems_[a-f0-9]{48}\b/g, MARK],
  [/\bsgp_(?:[a-f0-9]{16}_)?[a-f0-9]{40}\b/g, MARK],
  [/\bpat[A-Za-z0-9]{14}\.[a-f0-9]{64}\b/g, MARK],
  [/\bhf_[A-Za-z0-9]{30,}/g, MARK],
  [/\bwhsec_[A-Za-z0-9]{16,}/g, MARK],
  [/\bdop_v1_[a-f0-9]{64}\b/g, MARK],
  [/\bdo[or]_v1_[a-f0-9]{64}\b/g, MARK],
  [/\bsbp_[a-f0-9]{40}\b/g, MARK],
  [/\bpul-[a-f0-9]{40}\b/g, MARK],
  [/\bpscale_(?:tkn|pw|oauth)_[A-Za-z0-9_.-]{30,}/g, MARK],
  [/\btskey-[a-z]+-[A-Za-z0-9]{8,}(?:-[A-Za-z0-9]{16,})?/g, MARK],
  [/\bAGE-SECRET-KEY-1[A-Z0-9]{50,}/g, MARK],
  [/\btvly-[A-Za-z0-9_-]{24,}/g, MARK],
  [/\bHRKU-[A-Za-z0-9_-]{30,}/g, MARK],
  [/\bnfp_[A-Za-z0-9]{30,}/g, MARK],
  [/\bxkeysib-[a-f0-9]{64}-[A-Za-z0-9]{12,}/g, MARK],
  [/\bsq0(?:atp|csp)-[A-Za-z0-9_-]{22,}/g, MARK],
  [/\bshp(?:at|ca|pa|ss)_[a-f0-9]{32}\b/g, MARK],
  [/\bpypi-[A-Za-z0-9_-]{50,}/g, MARK],
  [/\bhooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9/_-]{8,}/g, MARK],
  [/\bdiscord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[A-Za-z0-9_-]{20,}/g, MARK],
  [/\bgsk_[A-Za-z0-9]{20,}/g, MARK],
  [/\bnvapi-[A-Za-z0-9_-]{32,}/g, MARK],
  [/\bcsk-[A-Za-z0-9]{32,}/g, MARK],
  [/\bjina_[A-Za-z0-9]{32,}/g, MARK],
  [/\blsv2_(?:pt|sk)_[a-f0-9]{32}(?:_[a-f0-9]{10})?\b/g, MARK],
  [/\bgl(?:c|sa)_eyJ[A-Za-z0-9+/=_-]{20,}/g, MARK],
  [/\bops_eyJ[A-Za-z0-9+/=_-]{40,}/g, MARK],
  [/\bxai-[A-Za-z0-9]{40,}/g, MARK],
  [/\bpplx-[A-Za-z0-9]{32,}/g, MARK],
  [/\bdckr_(?:pat|oat)_[A-Za-z0-9_-]{20,}/g, MARK],
  [/\bglsa_[A-Za-z0-9]{32}_[a-f0-9]{8}\b/g, MARK],
  [/\bntn_[A-Za-z0-9]{30,}/g, MARK],
  [/\bsecret_[A-Za-z0-9]{43}\b/g, MARK],
  [/\bapify_api_[A-Za-z0-9]{30,}/g, MARK],
  [/\bduffel_(?:live|test)_[A-Za-z0-9_-]{30,}/g, MARK],
  [/\bsntrys_[A-Za-z0-9+/=_-]{40,}/g, MARK],
  [/\bdapi[a-f0-9]{32}\b/g, MARK],
  [/\bfw_[A-Za-z0-9]{24,}/g, MARK],
  [/\bfigd_[A-Za-z0-9_-]{30,}/g, MARK],
  [/\br8_[A-Za-z0-9]{30,}/g, MARK],
  [/\bapi_org_[A-Za-z0-9]{30,}/g, MARK],
  [/\bPMAK-[A-Fa-f0-9]{24}-[A-Fa-f0-9]{34}\b/g, MARK],
  [/\bdp\.(?:pt|st|sa|ct|scim|audit)\.[A-Za-z0-9]{40,}/g, MARK],
  [/\bATATT3[A-Za-z0-9_=-]{30,}/g, MARK],
  [/\bATCTT3[A-Za-z0-9_=-]{30,}/g, MARK],
  [/\bATBB[A-Za-z0-9_=.-]{32,}/g, MARK],
  [/\bCFPAT-[A-Za-z0-9_-]{40,}/g, MARK],
  [/\bsl\.[A-Za-z0-9_-]{130,}/g, MARK],
  [/\btfp_[A-Za-z0-9]{30,}/g, MARK],
  [/\blin_(?:api|oauth)_[A-Za-z0-9]{30,}/g, MARK],
  [/(?<!\d)\d{8,10}:AA[A-Za-z0-9_-]{33}\b/g, MARK],
  [/\bSK[a-f0-9]{32}\b/g, MARK],
  [/\bkey-[a-f0-9]{32}\b/g, MARK],
  [/\bya29\.[A-Za-z0-9_-]{20,}/g, MARK],
  [/\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g, MARK],
  [/\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{20,}/g, MARK],
  [/\bsntryu_[a-f0-9]{64}\b/g, MARK],
  [/\bsk\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/g, MARK],
  [/\bcf(?:ut|k)_[A-Za-z0-9]{36,}/g, MARK],
  [/\bpcsk_[A-Za-z0-9]{6}_[A-Za-z0-9]{40,}/g, MARK],
  [/\bbkua_[a-f0-9]{40}\b/g, MARK],
  [/\b[a-f0-9]{32}-us\d{1,2}\b/g, MARK],
  [/\bglc_[A-Za-z0-9+/=_-]{32,}/g, MARK],
  [/\bNRAK-[A-Z0-9]{27}\b/g, MARK],
  [/\bphx_[A-Za-z0-9]{40,}/g, MARK],
  [/\bnapi_[a-z0-9]{40,}/g, MARK],
  [/\brnd_[A-Za-z0-9]{32}\b/g, MARK],
  [/\bsb_secret_[A-Za-z0-9_-]{20,}/g, MARK],
  [/\bfc-[a-f0-9]{32}\b/g, MARK],
  [/\bpa-[A-Za-z0-9_-]{40,}/g, MARK],
  [/\b[A-Za-z0-9]{14}\.atlasv1\.[A-Za-z0-9_=-]{60,}/g, MARK],
  [/\bFlyV1 [A-Za-z0-9+/=_,. -]{30,}/g, MARK],
  [/\bf[om][12]_[A-Za-z0-9+/=_-]{40,}/g, MARK],
  [/\bdt0c01\.[A-Z0-9]{24}\.[A-Z0-9]{64}\b/g, MARK],
  [/\besecret_[A-Za-z0-9]{20,}/g, MARK],
  [/\ba[ks]-[A-Za-z0-9]{20,}/g, MARK],
  [/\bpdl_(?:live|sdbx)_apikey_[A-Za-z0-9_]{30,}/g, MARK],
  [/\bpolar_(?:oat|pat)_[A-Za-z0-9]{30,}/g, MARK],
  [/\bGOCSPX-[A-Za-z0-9_-]{28}/g, MARK],
  [/\b(?:api|sdk|mob)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, MARK],
  [/\bLTAI[A-Za-z0-9]{12,20}\b/g, MARK],
  [/\brdme_[a-f0-9]{60,}/g, MARK],
  [/\boy2[a-z2-7]{43}\b/g, MARK],
  [/\b1\/\/0[A-Za-z0-9_-]{40,}/g, MARK],
  [/\bsk_[a-f0-9]{40,}/g, MARK],
  [/\bEAAA[A-Za-z0-9_-]{50,}/g, MARK],
  [/\bEAA[A-Za-z0-9]{90,}/g, MARK],
  [/\bpat-(?:na|eu)\d{1,2}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, MARK],
  [/\bhv[sbr]\.[A-Za-z0-9_-]{24,}/g, MARK],
  [/\bAKID[A-Za-z0-9]{32}\b/g, MARK],
  [/\bBSA[A-Za-z0-9_-]{25,}/g, MARK],
  [/\bctx7sk-[A-Za-z0-9_-]{20,}/g, MARK],
  [/\bxnd_(?:development|production)_[A-Za-z0-9]{40,}/g, MARK],
  [/\brzp_(?:live|test)_[A-Za-z0-9]{14,}/g, MARK],
  [/\baccess-(?:production|sandbox|development)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, MARK],
  [/\bAAAA[A-Za-z0-9_-]{7}:APA91b[A-Za-z0-9_-]{100,}/g, MARK],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, MARK],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g, MARK],
];

/** `text` with configured secrets, `extra` values, URL credentials and token shapes scrubbed. */
export function redact(textIn: string, extra: readonly string[] = [], env: NodeJS.ProcessEnv = process.env): string {
  if (!textIn) return textIn;
  let text = textIn.slice(0, MAX_SCAN);
  const values = new Set<string>(configuredSecrets(env));
  for (const v of extra) if (v && v.length >= MIN_SECRET_LEN) values.add(v);
  for (const value of [...values].sort((a, b) => b.length - a.length)) {
    if (text.includes(value)) text = text.split(value).join(MARK);
  }
  if (text.includes('://')) text = text.replace(/\S+/g, scrubUrlCredentials);
  for (const [re, repl] of PATTERNS) text = text.replace(re, repl);
  return text;
}

const KEYISH_RUN = /(?<![A-Za-z0-9_\-*+/=])[A-Za-z0-9_\-*+/=]{12,}(?![A-Za-z0-9_\-*+/=])/g;
const LONG_PIECE = 16;
const BASE64_MIN = 20;
const SUPPORT_ID = /^(?:req_|gen-)[A-Za-z0-9]/i;
const ID_LABEL =
  /\b(?:request[\s_-]?id|cf[\s_-]?ray|trace[\s_-]?id|trace|correlation[\s_-]?id)["']?\s*(?:[:=]|is)?\s*["'`(]?\s*$/i;

const isDigit = (c: string) => c >= '0' && c <= '9';
const isAlpha = (c: string) => /\p{L}/u.test(c);

function looksRandom(piece: string): boolean {
  if (piece.length < LONG_PIECE) return false;
  let digits = 0;
  let letters = 0;
  for (const c of piece) {
    if (isDigit(c)) digits++;
    if (isAlpha(c)) letters++;
  }
  return digits >= 2 && letters >= 2 && new Set(piece).size >= 10;
}

function looksBase64(run: string): boolean {
  const compact = [...run].filter((c) => /[\p{L}\p{N}]/u.test(c)).join('');
  if (compact.length < BASE64_MIN || !looksRandom(compact)) return false;
  const kinds = [...compact].map((c) => (isDigit(c) ? 'd' : c !== c.toLowerCase() ? 'u' : 'l'));
  let switches = 0;
  for (let i = 1; i < kinds.length; i++) if (kinds[i] !== kinds[i - 1]) switches++;
  return switches >= 0.3 * compact.length;
}

/** Scrub key-like tokens of no known shape; request/trace ids are kept. */
export function scrubLongTokens(text: string): string {
  if (!text) return text;
  return text.slice(0, MAX_SCAN).replace(KEYISH_RUN, (run, offset: number, whole: string) => {
    if (SUPPORT_ID.test(run)) return run;
    if (ID_LABEL.test(whole.slice(Math.max(0, offset - 40), offset))) return run;
    if (run.includes('****') && /[A-Za-z0-9]/.test(run)) return MARK;
    if (run.split(/[-_*+/=]/).some(looksRandom)) return MARK;
    if (/[+/=]/.test(run) && looksBase64(run)) return MARK;
    return run;
  });
}

/** `redact`, then `scrubLongTokens`: for a provider's error message. */
export function redactProviderText(text: string, extra: readonly string[] = []): string {
  return scrubLongTokens(redact(text, extra));
}

const URL_RE = /\b[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s'"<>]+/g;

function urlEnd(url: string): number {
  let end = url.length;
  const hostStart = url.indexOf('://') + 3;
  let hostEnd = end;
  for (const c of '/?#') {
    const j = url.indexOf(c, hostStart);
    if (j >= 0 && j < hostEnd) hostEnd = j;
  }
  for (let i = hostStart; i < hostEnd; i++) {
    if (url[i] === '(' || url[i] === ')') {
      end = i;
      break;
    }
  }
  const openAt: number[] = [];
  for (let i = 0; i < end; i++) {
    const ch = url[i];
    if (ch === '(') openAt.push(i);
    else if (ch === ')') {
      if (openAt.length) openAt.pop();
      else {
        end = i;
        break;
      }
    }
  }
  if (openAt.length && openAt[0] < end) end = openAt[0];
  while (end && '.,;:!?'.includes(url[end - 1])) end--;
  return end;
}

function urlOrigin(whole: string): string {
  const end = urlEnd(whole);
  const url0 = whole.slice(0, end);
  let tail = whole.slice(end);
  if (tail.includes('://')) tail = tail.replace(URL_RE, urlOrigin);
  let url = url0;
  const schemeEnd = url.indexOf('://');
  const at = url.lastIndexOf('@');
  if (at > schemeEnd) url = url.slice(0, schemeEnd + 3) + url.slice(at + 1);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return '[url]' + tail;
  }
  if (!parsed.hostname) return '[url]' + tail;
  const hasMore = parsed.pathname.replace(/^\/+|\/+$/g, '') !== '' || parsed.search !== '' || parsed.hash !== '';
  const scheme = parsed.protocol.replace(/:$/, '');
  return `${scheme}://${parsed.host}${hasMore ? '/…' : ''}${tail}`;
}

/** One line naming what went wrong in `err`, safe to show and log. */
export function errorText(err: unknown, limit = 300): string {
  const e = err as { name?: string; message?: string } | null;
  const name = e?.name ?? (typeof err === 'object' && err ? err.constructor.name : 'Error');
  let detail = String(e?.message ?? (typeof err === 'string' ? err : '')).trim();
  if (name === 'SyntaxError' && /JSON/.test(detail)) detail = `the reply was not valid JSON (${detail})`;
  const text = name === 'ProviderError' && detail ? detail : detail ? `${name}: ${detail}` : name;
  const out = redact(text).replace(URL_RE, urlOrigin);
  return out.split(/\s+/).filter(Boolean).join(' ').slice(0, limit);
}
