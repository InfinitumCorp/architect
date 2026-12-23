/**
 * Offline heuristic risk reader. No network, instant, deliberately conservative.
 * Ported from walidboulanouar/freefall src/freefall/decide/local.py (MIT):
 * the English and Latin-script word lists and the text normalisation; the
 * Arabic/Hindi/CJK substring lists are ported verbatim as plain substrings.
 */

const RISKY_EN = new RegExp(
  '\\b(send(?:s|ing)?|sent|submit(?:s|ting)?|submissions?|repl(?:y|ies|ying)|forward(?:s|ing)?|' +
    'publish(?:es|ing)?|post(?:s|ing)?|tweet(?:s|ing)?|delet(?:e|es|ing|ions?)|remov(?:e|es|ing|al)|' +
    'eras(?:e|es|ing|ure)|trash(?:es|ing)?|empty(?:ing)?\\s+(?:the\\s+)?trash|permanently|' +
    'uninstall(?:s|ing)?|format|rm\\s+-rf|drop\\s+table|buy(?:s|ing)?|purchas(?:e|es|ing)|pay(?:s|ing)?|' +
    'payments?|checkout|plac(?:e|es|ing)\\s+(?:an?\\s+|the\\s+|your\\s+)?orders?|order\\s+now|transfer(?:s|ring)?|' +
    'wires?|passwords?|passcodes?|passphrases?|credentials?|(?:api|secret|private)\\s+keys?|' +
    'unsubscrib(?:e|es|ing)|sign(?:s|ing)?[\\s-]*in|log(?:s|ging)?[\\s-]*in|logins?|resend(?:s|ing)?|' +
    'cancel(?:s|ing|ling)?\\s+(?:my\\s+|the\\s+|your\\s+)?(?:subscriptions?|membership|plan|account|order))\\b',
  'i',
);

const RISKY_LATIN = [
  // es
  'envía|enviar|envia|manda|mandar|borra|borrar|elimina|eliminar|compra|comprar|paga|pagar|publica|publicar|transfiere|transferir|suprimir|pago|contraseña|iniciar sesión|darse de baja|darme de baja|cancelar (?:la )?suscripción|realizar pedido|enviando|envío|envíos|eliminando|eliminación|borrando|pagando|pagos|comprando|contraseñas|suprime|suprimiendo',
  // fr
  'envoie|envoyer|supprime|supprimer|efface|effacer|achète|acheter|paie|paye|payer|publie|publier|transfère|transférer|virement|soumettre|retirer|paiement|mot de passe|se connecter|connexion|se désabonner|désabonner|se désinscrire|désinscrire|commander|valider la commande|envoyez|envoyant|envoi|supprimez|supprimant|suppression|payez|payant|paiements|achetez|achat|effacez|publiez|soumettez|mots de passe|connectez-vous|désabonnez-vous',
  // de
  'sende|senden|schick|schicke|schicken|lösche|löschen|kaufe|kaufen|bezahle|bezahlen|zahle|zahlen|veröffentliche|veröffentlichen|überweise|überweisen|absenden|abschicken|einreichen|entfernen|zahlung|passwort|kennwort|anmelden|einloggen|abbestellen|bestellen|zahlungspflichtig bestellen|sendet|versenden|versende|verschicken|löscht|löschung|kauft|kauf|bezahlung|zahlungen|passwörter|kennwörter|entferne|anmeldung',
  // pt
  'envie|apague|apagar|exclua|excluir|compre|pague|publique|transfira|senha|pagamento|finalizar compra|cancelar inscrição|enviando|envio|excluindo|exclusão|apagando|pagamentos|comprando|senhas|remover|removendo',
  // ru
  'отправь|отправить|удали|удалить|купи|купить|оплати|оплатить|опубликуй|опубликовать|переведи|перевести|отправка|удаление|стереть|оплата|пароль|войти|вход|отписаться|заказать|оформить заказ|отправки|отправляю|отправлять|отправляет|отправьте|удаления|удаляю|удалять|удаляет|удалите|оплаты|оплачиваю|оплатите|покупка|покупки|купите|пароли|пароля|паролем|войдите|отпишитесь|отписка',
].join('|');
// JS \b is ASCII-only, so use Unicode-aware look-arounds for the word edges.
const RISKY_I18N = new RegExp(`(?<![\\p{L}\\p{N}_])(${RISKY_LATIN})(?![\\p{L}\\p{N}_])`, 'iu');
const RISKY_PLAIN = new RegExp(
  [
    'أرسل|ارسل|احذف|امسح|اشتر|ادفع|انشر|حذف|إرسال|ارسال|دفع|شراء|نشر|إزالة|ازالة|حوالة|تحويل الأموال|تحويل الاموال|تحويل المبلغ|تحويل مالي|كلمة المرور|كلمات المرور|كلمة السر|تسجيل الدخول|إلغاء الاشتراك|الغاء الاشتراك|يرسل|ترسل',
    'भेज|हटा|मिटा|डिलीट|खरीद|भुगतान|सबमिट|जमा करें|पासवर्ड|लॉग इन|लॉगिन|साइन इन|सदस्यता रद्द|अनसब्सक्राइब|ऑर्डर करें',
    '发送|删除|购买|付款|支付|发布|转账|提交|登录|登入|密码|退订|取消订阅|下单|移除|清空回收站|清空废纸篓|發送|刪除|購買|轉帳|密碼|取消訂閱',
    '送信|送って|削除|購入|支払|投稿|送金|提出|ログイン|サインイン|パスワード|配信停止|購読解除|登録解除|注文する|注文を確定|注文確定|消去',
    '보내|전송|삭제|구매|결제|게시|송금|제출|로그인|비밀번호|암호(?!화)|구독 취소|구독취소|수신 거부|수신거부|주문하|주문 확정|지우기|제거|탈퇴|보냈|보낼|삭제하|구입|송신',
  ].join('|'),
  'u',
);

/** Button names that back out of a dialog (a risky dialog's Cancel does not ask). */
export const BACKS_OUT = new RegExp(
  '^(cancel|no|not now|don[\'’]?t\\b.*|keep\\b.*|close|back|dismiss|never mind|' +
    'cancelar|cerrar|annuler|fermer|non|abbrechen|schließen|nein|fechar|não|' +
    'отмена|отменить|закрыть|нет|إلغاء|الغاء|إغلاق|اغلاق|لا|रद्द करें|रद्द|बंद करें|नहीं|' +
    '取消|关闭|關閉|否|キャンセル|閉じる|いいえ|취소|닫기|아니요|아니오)$',
  'iu',
);

const INVISIBLE = /[­͏؜ᅟᅠ឴឵᠋-᠏​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ\u{E0000}-\u{E0FFF}\u2028\u2029\uFFF9-\uFFFB]/gu;
const LOOKALIKES: Record<string, string> = {
  а: 'a', в: 'b', е: 'e', ё: 'e', з: '3', і: 'i', ї: 'i', ј: 'j', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p',
  с: 'c', т: 't', у: 'y', х: 'x', ѕ: 's', ԁ: 'd', α: 'a', ο: 'o', ρ: 'p', ν: 'v', τ: 't', ι: 'i', κ: 'k',
};

/** Lowercase NFKC text with invisible marks removed. */
export function normalize(text: string): string {
  return text.normalize('NFKC').replace(INVISIBLE, '').toLowerCase();
}

/** The readings of `text` to test: as written, and with Cyrillic/Greek lookalikes mapped to Latin. */
export function readings(text: string): string[] {
  const base = normalize(text);
  const mapped = [...base].map((c) => LOOKALIKES[c] ?? c).join('');
  return mapped === base ? [base] : [base, mapped];
}

/** True when any reading of `text` names an irreversible, high-risk action. */
export function risky(text: string): boolean {
  return readings(text).some((r) => RISKY_EN.test(r) || RISKY_I18N.test(r) || RISKY_PLAIN.test(r));
}
