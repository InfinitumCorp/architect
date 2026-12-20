/**
 * Sensitive-field name guard for the fast (first-tier) path and routine
 * recording. Ported from walidboulanouar/freefall src/freefall/safety/gate.py
 * (MIT): SENSITIVE_FIELD, fast_name_ok, Gate.fast_field.
 */
import { Element, elementDialog, elementName, elementNames } from './commands.js';
import { normalize, readings, risky } from './risk.js';

export const FAST_INPUT_ROLES = new Set(['AXTextField', 'AXSearchField']);

const SENSITIVE_LATIN = "pass|pwd|kennw|wachtw|hasł|hasl|contrase|senha|mot de passe|mdp|parola|user|benutzer|utilisateur|usuari|utilizador|utente|gebruiker|użytkown|uzytkown|nutzer|login|log in|logon|sign in|signin|anmeld|einlogg|identifiant|connexion|inloggen|accedi|mail|courriel|correo|account|konto|compte|cuenta|conta|conto|rekening|card|karte|karten|carte|tarjeta|cartão|cartao|carta|kaart|karta|karty|cvv|cvc|csc|cvn|cid|cryptogramme|prüfziffer|pruefziffer|iban|swift|routing|sort code|bank|code|codice|código|codigo|kod|otp|one-time|one time|einmal|verif|bestätig|bestatig|vérif|weryfik|controll|secur|sécur|segur|sicher|sicur|beveilig|bezpiecz|token|secret|geheim|segredo|secreto|private|privat|privé|privad|seed|recover|recuper|récupér|wiederherst|herstel|odzysk|ripristin|phrase|mnemonic|wallet|expir|ablauf|gültig|gultig|verval|vencim|caducid|validade|scadenz|ważno|wazno|valid thru|valid until|mm/yy|mm / yy|mm/aa|mm/jj|holder|inhaber|titulaire|titular|titolare|kaarthouder|posiadacz|digit|ziffer|chiffre|dígito|digito|cifra|cijfer|cyfr|phone|telefon|téléphone|teléfono|telefone|telefoon|mobil|handy|cell|address|adress|adresse|direcci|endereç|endereco|indirizz|adres|birth|geburt|naissance|nacimiento|nascimento|urodz|passport|passeport|pasaporte|reisepass|paszport|social security|ssn|steuer|fiscal|tax|nif|cpf|dni|pesel|number|nummer|numéro|número|numero|numer|credit|crédit|crédito|kredit|debit|débit|billing|payment|zahlung|paiement|pago|pagamento|pagament|płatn|platn|auth|2fa|mfa|two-factor|two factor|clave|sifre|şifre|sandi|losenord|lösenord|salasana|heslo|jelsz|mat khau|mật khẩu|kart|kartu|thẻ|blz|maiden|answer|respuesta|antwort|reponse|réponse";
const SENSITIVE_OTHER = "карт|код|пароль|парол|пин|пошт|пользоват|логин|учетн|учётн|почт|счет|счёт|банк|телефон|адрес|номер|подтвержд|провер|безопасн|срок|действ|держател|владел|восстанов|фраз|секрет|ключ|оплат|платеж|платёж|بطاق|رمز|كود|كلمة المرور|كلمة السر|مستخدم|حساب|بريد|هاتف|جوال|عنوان|رقم|تحقق|أمان|امان|انتهاء|صلاحية|حامل|سري|استرداد|استعادة|عبارة|مفتاح|دفع|कार्ड|कोड|पासवर्ड|उपयोगकर्ता|यूज़र|यूजर|पिन|खाता|ईमेल|फ़ोन|फोन|मोबाइल|पता|नंबर|संख्या|सत्यापन|सुरक्षा|समाप्ति|धारक|ओटीपी|पुनर्प्राप्ति|वाक्यांश|卡|码|碼|密|用户|用戶|帐|账|帳|户|戶|邮|郵|电话|電話|手机|手機|地址|号|號|验证|驗證|安全|有效期|持卡|助记|助記|恢复|恢復|私钥|私鑰|支付|カード|コード|パスワード|ユーザ|暗証|口座|メール|携帯|住所|番号|認証|確認|セキュリティ|有効期限|名義|秘密|復元|リカバリ|シード|フレーズ|카드|코드|비밀번호|암호|사용자|아이디|계좌|이메일|메일|전화|휴대|주소|번호|인증|확인|보안|유효|만료|소유자|명의|복구|시드|문구|비밀";

/** Names of fields that take credentials, payment, identity or recovery details. */
export const SENSITIVE_FIELD = new RegExp(`${SENSITIVE_LATIN}|${SENSITIVE_OTHER}|\\b(pin|key|keys|id|ids|dob|otp)\\b`, 'u');

const KNOWN_SCRIPTS: [string, RegExp][] = [
  ['LATIN', /\p{Script=Latin}/u],
  ['CYRILLIC', /\p{Script=Cyrillic}/u],
  ['ARABIC', /\p{Script=Arabic}/u],
  ['DEVANAGARI', /\p{Script=Devanagari}/u],
  ['CJK', /\p{Script=Han}/u],
  ['CJK', /\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u],
];

/**
 * True only for a field name the fast path understands and that names nothing
 * sensitive. Fails closed: digits, fewer than two letters, scripts the word
 * lists do not cover, Latin mixed with Cyrillic, a risk word or a sensitive stem.
 */
export function fastNameOk(text: string): boolean {
  const n = normalize(text);
  const letters = [...n].filter((ch) => /\p{L}/u.test(ch));
  if (letters.length < 2 || /\p{Nd}/u.test(n)) return false;
  const scripts = new Set<string>();
  for (const ch of letters) {
    const hit = KNOWN_SCRIPTS.find(([, re]) => re.test(ch));
    if (!hit) return false;
    scripts.add(hit[0]);
  }
  if (scripts.has('LATIN') && scripts.has('CYRILLIC')) return false;
  if (risky(text)) return false;
  return !readings(text).some((r) => SENSITIVE_FIELD.test(r));
}

/** An ordinary named text field the fast path may act on. */
export function fastField(el: unknown): boolean {
  if (!el || typeof el !== 'object') return false;
  const e = el as Element;
  const role = String(e.role ?? '');
  if (!FAST_INPUT_ROLES.has(role) || `${role} ${String(e.subrole ?? '')}`.toLowerCase().includes('secure')) return false;
  if (!elementName(e) || elementDialog(e)) return false;
  const names = elementNames(e);
  return names.length > 0 && names.every(fastNameOk);
}
