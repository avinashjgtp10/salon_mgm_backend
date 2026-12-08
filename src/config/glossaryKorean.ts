// ═══════════════════════════════════════════════════════════════════════════════
// "Do Not Translate" words INSIDE Korean sentences: "예약을 취소" reads "Appointment를 Cancel".
//
// Korean attaches its endings to the word, and some of them (을/를, 은/는, 이/가, 과/와, 으로/로) depend on how the word
// before them sounds, so they are changed to suit the English word as Korean reads it. The plural "들" is dropped when
// the English word is written in the plural. A spelling is only replaced at the start of a word (미결제 is not 결제).
// "오늘" / "내일" stay, and so does the total in a text that says "Grand Total". The engine and the English-side rules are
// in glossarySentences.ts.
// Kept identical in salon_mgm_frontend/src/utils and salon_mgm_backend/src/config.
// ═══════════════════════════════════════════════════════════════════════════════
import { applyRules, englishWord, rule, type Rule } from "./glossarySentences";

/** [word on the list, its Korean spellings; "a(?!b)" means a, unless b follows] */
type Entry = [term: string, forms: string[]];

// Order matters: a longer phrase comes before the words inside it (재고 부족 before 재고), and where two English words share
// one Korean spelling (예약: Appointment, Booking) the earlier one wins when a sentence has both.
const ENTRIES: Entry[] = [
  ["Cash Register", ["금고"]],
  ["Low Stock", ["재고 부족", "부족 재고"]],
  ["Gift Card", ["기프트 카드", "상품권"]],
  ["Time Slot", ["시간대"]],
  ["Loyalty Points", ["로열티 포인트", "적립 포인트"]],
  ["QR Code", ["QR 코드"]],
  ["Waiting List", ["대기 명단", "대기자 명단"]],
  ["Short Link", ["단축 링크", "짧은 링크"]],
  ["Walk-in", ["워크인"]],
  ["No-show", ["노쇼"]],
  ["Reschedule", ["일정 변경"]],
  ["Check-in", ["체크인", "출근"]],
  ["Check-out", ["체크아웃", "퇴근"]],
  ["Receptionist", ["리셉셔니스트", "접수원"]],
  // Software words
  ["Dashboard", ["대시보드"]],
  ["Logout", ["로그아웃"]],
  ["Login", ["로그인"]],
  ["Password", ["비밀번호"]],
  ["OTP", ["일회용 인증번호", "인증번호"]],
  ["Email", ["이메일"]],
  ["SMS", ["문자 메시지", "문자"]],
  ["App", ["애플리케이션", "앱"]],
  ["Link", ["링크"]],
  ["Menu", ["메뉴"]],
  ["Settings", ["설정"]],
  ["Profile", ["프로필"]],
  ["Report", ["리포트", "보고서"]],
  ["Notification", ["알림"]],
  ["Reminder", ["리마인더", "알림"]],
  ["Online", ["온라인"]],
  ["Offline", ["오프라인"]],
  ["Server", ["서버"]],
  ["Database", ["데이터베이스"]],
  ["Backup", ["백업"]],
  ["Sync", ["동기화"]],
  ["Version", ["버전"]],
  ["Update", ["업데이트"]],
  ["Admin", ["관리자"]],
  ["User", ["사용자"]],
  ["Role", ["역할"]],
  ["Branch", ["지점"]],
  ["Franchise", ["프랜차이즈"]],
  ["Subscription", ["구독"]],
  ["Plan", ["요금제", "플랜"]],
  ["Error", ["오류", "에러"]],
  ["Warning", ["경고"]],
  ["Success", ["성공"]],
  ["Calendar", ["캘린더", "달력"]],
  ["Schedule", ["스케줄", "일정"]],
  // Booking and customer
  ["Appointment", ["예약(?!금)"]],
  ["Booking", ["예약(?!금)"]],
  ["Booked", ["예약(?!금)"]],
  ["Slot", ["슬롯", "시간대"]],
  ["Token", ["토큰"]],
  ["Confirmed", ["확정"]],
  ["Pending", ["보류", "대기"]],
  ["Completed", ["완료"]],
  ["Cancelled", ["취소"]],
  ["Customer", ["고객(?!센터|지원)", "손님"]],
  ["Client", ["고객(?!센터|지원)", "클라이언트", "손님"]],
  ["Feedback", ["피드백"]],
  ["Review", ["리뷰", "검토"]],
  ["Rating", ["평점", "평가"]],
  ["Referral", ["추천"]],
  // Billing
  ["Invoice", ["인보이스", "청구서"]],
  ["Bill", ["청구서"]],
  ["Receipt", ["영수증"]],
  ["Estimate", ["추정치"]],
  ["Quotation", ["견적서", "견적"]],
  ["Unpaid", ["미결제", "미납", "미지급"]],
  ["Payment", ["결제"]],
  ["Paid", ["결제 완료", "지급 완료", "지급"]],
  ["Due", ["미수금", "미납"]],
  ["Advance", ["가불", "선불"]],
  ["Balance", ["잔액"]],
  ["Refund", ["환불"]],
  ["Subtotal", ["소계"]],
  ["Total", ["합계", "총계", "총액", "총(?= )"]],
  ["Tax", ["세금"]],
  ["Discount", ["할인"]],
  ["Coupon", ["쿠폰"]],
  ["Voucher", ["바우처", "쿠폰"]],
  ["Offer", ["오퍼", "특가"]],
  ["Package", ["패키지"]],
  ["Membership", ["멤버십", "회원권"]],
  ["Wallet", ["월렛", "지갑"]],
  ["Cash", ["현금"]],
  ["Card", ["카드"]],
  ["Credit", ["크레딧", "신용"]],
  ["Debit", ["차감"]],
  ["Tip", ["팁"]],
  // Staff
  ["Staff", ["직원", "스태프"]],
  ["Stylist", ["스타일리스트"]],
  ["Therapist", ["테라피스트", "치료사"]],
  ["Trainer", ["트레이너"]],
  ["Manager", ["매니저"]],
  ["Owner", ["소유자", "오너", "점주"]],
  ["Commission", ["커미션", "수수료"]],
  ["Incentive", ["인센티브"]],
  ["Target", ["목표"]],
  ["Attendance", ["출퇴근", "출결", "근태"]],
  ["Shift", ["근무조", "시프트", "교대"]],
  ["Leave", ["휴가"]],
  ["Overtime", ["초과 근무", "연장 근무"]],
  ["Payroll", ["급여"]],
  ["Salary", ["급여", "월급", "임금"]],
  // Stock
  ["Stock", ["재고"]],
  ["Inventory", ["재고"]],
  ["Product", ["제품", "상품(?!권)"]],
  ["Service", ["서비스"]],
  ["Brand", ["브랜드"]],
  ["Batch", ["배치", "묶음"]],
  ["Expiry", ["유통기한", "만료"]],
  ["Vendor", ["판매업체"]],
  ["Supplier", ["공급업체"]],
  ["Purchase", ["구매"]],
  // Marketing
  ["Campaign", ["캠페인"]],
  ["Promotion", ["프로모션"]],
  ["Combo", ["콤보"]],
  ["Free", ["무료"]],
  ["Website", ["웹사이트", "홈페이지"]],
];

/** Action words. Korean turns the same word into a verb by adding to it ("저장하기"), so each swaps directly. */
const ACTIONS: Entry[] = [
  ["Save", ["저장"]],
  ["Submit", ["제출"]],
  ["Cancel", ["취소"]],
  ["Delete", ["삭제"]],
  ["Remove", ["제거", "삭제"]],
  ["Edit", ["편집", "수정"]],
  ["Search", ["검색"]],
  ["Print", ["인쇄"]],
  ["Back", ["뒤로"]],
  ["Close", ["닫기", "마감"]],
  ["Download", ["다운로드"]],
  ["Upload", ["업로드"]],
  ["Add", ["추가"]],
  ["View", ["보기"]],
  ["Filter", ["필터"]],
  ["Sort", ["정렬"]],
  ["Export", ["내보내기"]],
  ["Import", ["가져오기"]],
];

// The sound each word ends in when read in Korean: a vowel unless listed here. "ㄹ" endings take "로", not "으로".
const ENDS_IN_L = new Set(["Bill", "Total", "Subtotal", "Email", "Profile", "Cancel", "Role", "Schedule", "Reschedule", "Referral", "Payroll"]);
const ENDS_IN_CONSONANT = new Set([
  "Booking", "Membership", "Login", "Logout", "Plan", "Stock", "Low Stock", "Coupon", "Wallet", "Check-in", "Check-out", "Walk-in",
  "Token", "Slot", "Time Slot", "Tip", "Credit", "Debit", "Notification", "Online", "Offline", "Backup", "Version", "Admin",
  "Subscription", "Warning", "Pending", "Feedback", "Rating", "Quotation", "Commission", "Target", "Overtime", "Campaign",
  "Promotion", "App", "Submit", "Edit", "Back",
]);

const HANGUL = "\\uac00-\\ud7a3";
const HAS_HANGUL = new RegExp(`[${HANGUL}]`);

// [after a consonant, after a vowel]
const PAIRS: Array<[string, string]> = [["으로", "로"], ["이었", "였"], ["이나", "나"], ["이랑", "랑"], ["을", "를"], ["은", "는"], ["이", "가"], ["과", "와"]];

// An ending counts only where the word stops after it, except "(으)로" and "(이)었", which carry on.
const ENDING = `(?:으로|로)(?=부터|서|써|의|는|도|만|(?![${HANGUL}]))|이었|였|(?:이나|이랑|나|랑|을|를|은|는|이|가|과|와)(?![${HANGUL}])`;

function endingFor(term: string, word: string, ending: string): string {
  const pair = PAIRS.find((p) => p.includes(ending));
  if (!pair) return ending;
  const plural = word !== term; // "Clients" ends in a vowel sound
  if (!plural && ENDS_IN_L.has(term)) return pair[0] === "으로" ? "로" : pair[0];
  return !plural && ENDS_IN_CONSONANT.has(term) ? pair[0] : pair[1];
}

/** Groups: the word, the plural "들", the ending. */
const inText = (forms: string[]): RegExp => {
  const size = (form: string): number => form.replace(/\(\?.*\)/, "").length;
  const words = [...forms].sort((a, b) => size(b) - size(a)).map((f) => f.replace(/ (?!\))/g, " ?")).join("|");
  return new RegExp(`(?<![${HANGUL}])(${words})(들)?(${ENDING})?`, "g");
};

function koreanRule(term: string, forms: string[], plural: boolean): Rule {
  return rule(term, inText(forms), (_matched, found, [, many, ending]) => {
    const word = plural ? englishWord(term, found, !!many) : term;
    // A "들" that stays is what the ending follows, so both are left as written.
    if (many && word === term) return word + many + (ending ?? "");
    return word + (ending ? endingFor(term, word, ending) : "");
  });
}

const RULES: Rule[] = [
  ...ENTRIES.map(([term, forms]) => koreanRule(term, forms, true)),
  ...ACTIONS.map(([term, forms]) => koreanRule(term, forms, false)),
];

/** The Korean text with the listed words of its English wording written in English. */
export function keepWordsInKorean(english: string, korean: string): string {
  if (!HAS_HANGUL.test(korean)) return korean;
  // "Setting up" is not the Settings screen; "Grand Total" keeps its Korean, which is the same word as "total".
  return applyRules(RULES, english.replace(/setting(?!s)/gi, " ").replace(/grand total/gi, " "), korean);
}
