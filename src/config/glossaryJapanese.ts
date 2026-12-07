// ═══════════════════════════════════════════════════════════════════════════════
// "Do Not Translate" words INSIDE Japanese sentences: "予約をキャンセル" reads "AppointmentをCancel".
//
// Japanese endings do not change with the word before them, so the word is simply swapped; a space is added only between
// two English words that meet. "今日" / "本日" / "明日" stay, and so does the total in a text that says "Grand Total". The
// engine and the English-side rules are in glossarySentences.ts.
// Kept identical in salon_mgm_frontend/src/utils and salon_mgm_backend/src/config.
// ═══════════════════════════════════════════════════════════════════════════════
import { applyRules, englishWord, rule, type Rule } from "./glossarySentences";

/** [word on the list, its Japanese spellings; "a(?!b)" means a, unless b follows] */
type Entry = [term: string, forms: string[]];

// Order matters: a longer word comes before the words inside it, and where two English words share one Japanese spelling
// (予約: Appointment, Booking) the earlier one wins when a sentence has both.
const ENTRIES: Entry[] = [
  ["Cash Register", ["レジカウンター", "キャッシュレジスター"]],
  ["Low Stock", ["在庫僅少", "在庫不足"]],
  ["Gift Card", ["ギフトカード"]],
  ["Time Slot", ["時間枠"]],
  ["Loyalty Points", ["ロイヤルティポイント"]],
  ["QR Code", ["QRコード", "二次元コード"]],
  ["Waiting List", ["キャンセル待ちリスト", "順番待ちリスト"]],
  ["Short Link", ["短縮リンク"]],
  ["Walk-in", ["ウォークイン", "飛び込み"]],
  ["No-show", ["無断キャンセル"]],
  ["Reschedule", ["日程変更", "日時変更"]],
  ["Check-in", ["チェックイン", "出勤"]],
  ["Check-out", ["チェックアウト", "退勤"]],
  ["Receptionist", ["受付担当", "受付係"]],
  // Software words
  ["Dashboard", ["ダッシュボード"]],
  ["Logout", ["ログアウト"]],
  ["Login", ["ログイン"]],
  ["Password", ["パスワード"]],
  ["OTP", ["ワンタイムパスワード", "認証コード"]],
  ["Email", ["Eメール", "メール"]],
  ["App", ["アプリケーション", "アプリ"]],
  ["Link", ["リンク"]],
  ["Menu", ["メニュー"]],
  ["Settings", ["設定"]],
  ["Profile", ["プロフィール"]],
  ["Report", ["レポート", "報告書"]],
  ["Notification", ["通知"]],
  ["Reminder", ["リマインダー"]],
  ["Online", ["オンライン"]],
  ["Offline", ["オフライン"]],
  ["Server", ["サーバー"]],
  ["Database", ["データベース"]],
  ["Backup", ["バックアップ"]],
  ["Sync", ["同期"]],
  ["Version", ["バージョン"]],
  ["Update", ["更新", "アップデート"]],
  ["Admin", ["管理者"]],
  ["User", ["ユーザー"]],
  ["Role", ["(?<![\\u30a1-\\u30fa\\u30fc])ロール"]],
  ["Branch", ["支店", "ブランチ"]],
  ["Franchise", ["フランチャイズ"]],
  ["Subscription", ["サブスクリプション"]],
  ["Plan", ["プラン"]],
  ["Error", ["エラー"]],
  ["Warning", ["警告"]],
  ["Success", ["成功"]],
  ["Calendar", ["カレンダー"]],
  ["Schedule", ["スケジュール"]],
  // Booking and customer
  ["Appointment", ["ご予約", "予約"]],
  ["Booking", ["ご予約", "予約"]],
  ["Booked", ["予約"]],
  ["Slot", ["スロット", "時間枠"]],
  ["Token", ["トークン"]],
  ["Confirmed", ["確定"]],
  ["Pending", ["保留中", "保留"]],
  ["Completed", ["完了"]],
  ["Cancelled", ["キャンセル"]],
  ["Customer", ["お客様", "お客さま", "顧客"]],
  ["Client", ["お客様", "お客さま", "顧客", "クライアント"]],
  ["Feedback", ["フィードバック"]],
  ["Review", ["レビュー", "審査"]],
  ["Rating", ["評価"]],
  ["Referral", ["紹介"]],
  // Billing
  ["Invoice", ["インボイス", "請求書"]],
  ["Bill", ["請求書", "会計", "請求"]],
  ["Receipt", ["レシート", "領収書"]],
  ["Estimate", ["見積もり", "見積"]],
  ["Quotation", ["見積書", "見積もり", "見積"]],
  ["Unpaid", ["未払い", "未払"]],
  ["Paid", ["支払い済み", "支払済み", "支払済"]],
  ["Payment", ["お支払い", "支払い", "支払", "決済"]],
  ["Due", ["未収金", "未収", "未払い"]],
  ["Advance", ["前借り", "前借", "前払い"]],
  ["Balance", ["残高"]],
  ["Refund", ["返金"]],
  ["Subtotal", ["小計"]],
  ["Total", ["合計", "総額", "総(?=数|売上|収益)"]],
  ["Tax", ["税金", "税(?!理)"]],
  ["Discount", ["割引"]],
  ["Coupon", ["クーポン"]],
  ["Voucher", ["バウチャー", "クーポン"]],
  ["Offer", ["オファー"]],
  ["Package", ["パッケージ"]],
  ["Membership", ["メンバーシップ", "会員権", "会員"]],
  ["Wallet", ["ウォレット"]],
  ["Cash", ["現金"]],
  ["Card", ["カード"]],
  ["Credit", ["クレジット", "与信"]],
  ["Debit", ["引き落とし"]],
  ["Tip", ["チップ"]],
  // Staff
  ["Staff", ["スタッフ", "従業員"]],
  ["Stylist", ["スタイリスト"]],
  ["Therapist", ["セラピスト"]],
  ["Trainer", ["トレーナー"]],
  ["Manager", ["マネージャー"]],
  ["Owner", ["オーナー"]],
  ["Commission", ["コミッション", "歩合"]],
  ["Incentive", ["インセンティブ", "報奨金"]],
  ["Target", ["目標"]],
  ["Attendance", ["勤怠", "出勤"]],
  ["Shift", ["シフト"]],
  ["Leave", ["休暇"]],
  ["Overtime", ["時間外労働", "残業"]],
  ["Payroll", ["給与"]],
  ["Salary", ["給与", "給料"]],
  // Stock
  ["Stock", ["在庫"]],
  ["Inventory", ["在庫", "棚卸し"]],
  ["Product", ["商品", "製品"]],
  ["Service", ["サービス"]],
  ["Brand", ["ブランド"]],
  ["Batch", ["バッチ"]],
  ["Expiry", ["有効期限", "期限切れ"]],
  ["Vendor", ["ベンダー", "業者"]],
  ["Supplier", ["仕入先", "仕入れ先", "サプライヤー"]],
  ["Purchase", ["購入", "仕入れ", "仕入(?!先)"]],
  // Marketing
  ["Campaign", ["キャンペーン"]],
  ["Promotion", ["プロモーション"]],
  ["Combo", ["コンボ"]],
  ["Free", ["無料"]],
  ["Website", ["ウェブサイト", "Webサイト"]],
];

/** Action words. Japanese turns the same word into a verb by adding to it ("保存する"), so each swaps directly. */
const ACTIONS: Entry[] = [
  ["Save", ["保存"]],
  ["Submit", ["提出", "送信"]],
  ["Cancel", ["キャンセル"]],
  ["Delete", ["削除"]],
  ["Remove", ["削除"]],
  ["Edit", ["編集"]],
  ["Search", ["検索"]],
  ["Print", ["印刷"]],
  ["Back", ["戻る"]],
  ["Close", ["閉じる"]],
  ["Download", ["ダウンロード"]],
  ["Upload", ["アップロード"]],
  ["Add", ["追加"]],
  ["View", ["表示"]],
  ["Filter", ["フィルター", "絞り込み"]],
  ["Sort", ["並べ替え", "並び替え"]],
  ["Export", ["エクスポート"]],
  ["Import", ["インポート"]],
];

const HAS_JAPANESE = /[぀-ヿ㐀-鿿]/;

const OPEN = "\u0001", CLOSE = "\u0002";
const mark = (word: string): string => OPEN + word + CLOSE;

const spaced = (text: string): string => text
  .replace(/(?<=[A-Za-z0-9}\u0002])\u0001/g, " \u0001")
  .replace(/\u0002(?=[A-Za-z0-9{])/g, "\u0002 ")
  .replace(/[\u0001\u0002]/g, "");

// Longest spelling first, not counting what may or may not come around it.
const size = (form: string): number => form.replace(/\(\?.*?\)/g, "").length;
const inText = (forms: string[]): RegExp => new RegExp([...forms].sort((a, b) => size(b) - size(a)).join("|"), "g");

const RULES: Rule[] = [
  ...ENTRIES.map(([term, forms]) => rule(term, inText(forms), (_matched, found) => mark(englishWord(term, found, false)))),
  ...ACTIONS.map(([term, forms]) => rule(term, inText(forms), () => mark(term))),
];

/** The Japanese text with the listed words of its English wording written in English. */
export function keepWordsInJapanese(english: string, japanese: string): string {
  if (!HAS_JAPANESE.test(japanese)) return japanese;
  // "Setting up" is not the Settings screen; "Grand Total" keeps its Japanese, which is the same word as "total".
  const source = english.replace(/setting(?!s)/gi, " ").replace(/grand total/gi, " ");
  const out = applyRules(RULES, source, japanese);
  return out === japanese ? japanese : spaced(out);
}
