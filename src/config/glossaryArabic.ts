// ═══════════════════════════════════════════════════════════════════════════════
// "Do Not Translate" words INSIDE Arabic sentences: "إلغاء الموعد" reads "Cancel الـ Appointment".
//
// Arabic attaches "the", "and", "for", "with" to the word; they stay in front of the English one: "والخدمات" reads
// "والـ Services". A word carrying "your / our" (دورك, خطتك) stays Arabic, as swapping it would lose that part.
// "اليوم" (today / the day) and "غدا" stay too. The engine and the English-side rules are in glossarySentences.ts.
// Kept identical in salon_mgm_frontend/src/utils and salon_mgm_backend/src/config.
// ═══════════════════════════════════════════════════════════════════════════════
import { applyRules, englishWord, rule, type Rule } from "./glossarySentences";

/** [word on the list, its Arabic spellings (without "the"), spellings that are plural] */
type Entry = [term: string, one: string[], many?: string[]];

// "Grand total": swapping only "الإجمالي" would read "الـ Total الكلي", so the pair stays Arabic.
const AS_WRITTEN = ["إجمالي الكلي", "مجموع الكلي"];

// Order matters: a longer phrase comes before the words inside it, and where two English words share one Arabic spelling
// (فاتورة: Invoice, Bill) the earlier one wins when a sentence has both.
const ENTRIES: Entry[] = [
  ["Cash Register", ["صندوق النقد", "صندوق النقدية"]],
  ["Low Stock", ["مخزون منخفض", "مخزون المنخفض", "انخفاض المخزون"]],
  ["Gift Card", ["بطاقة هدايا", "بطاقة الهدايا", "بطاقة هدية"], ["بطاقات الهدايا", "بطاقات هدايا"]],
  ["Time Slot", ["فترة زمنية", "فترة الزمنية"], ["فترات زمنية", "فترات الزمنية"]],
  ["Loyalty Points", ["نقاط الولاء"]],
  ["QR Code", ["رمز QR", "رمز الاستجابة السريعة"], ["رموز QR"]],
  ["Waiting List", ["قائمة الانتظار", "قائمة انتظار"]],
  ["Short Link", ["رابط قصير", "رابط مختصر", "رابط القصير", "رابط المختصر"], ["روابط قصيرة", "روابط مختصرة"]],
  ["Subtotal", ["مجموع الفرعي", "مجموع فرعي", "إجمالي الفرعي", "إجمالي فرعي"]],
  ["Walk-in", ["بدون موعد", "بدون حجز"]],
  ["No-show", ["عدم الحضور", "عدم حضور"]],
  ["Check-in", ["تسجيل الحضور", "تسجيل حضور", "تسجيل الدخول", "تسجيل دخول"]],
  ["Check-out", ["تسجيل الانصراف", "تسجيل انصراف", "تسجيل الخروج", "تسجيل خروج"]],
  ["Reschedule", ["إعادة الجدولة", "إعادة جدولة"]],
  ["Receptionist", ["موظف الاستقبال", "موظف استقبال"], ["موظفي الاستقبال", "موظفو الاستقبال"]],
  ["Quotation", ["عرض سعر", "عرض السعر", "عرض أسعار"], ["عروض الأسعار", "عروض أسعار"]],
  // Software words
  ["Dashboard", ["لوحة التحكم", "لوحة تحكم"], ["لوحات التحكم"]],
  ["Login", ["تسجيل الدخول", "تسجيل دخول"]],
  ["Logout", ["تسجيل الخروج", "تسجيل خروج"]],
  ["Password", ["كلمة المرور", "كلمة مرور"], ["كلمات المرور"]],
  ["OTP", ["رمز التحقق", "رمز تحقق"], ["رموز التحقق"]],
  ["Email", ["بريد الإلكتروني", "بريد إلكتروني", "بريد"]],
  ["SMS", ["رسالة نصية", "رسالة النصية"], ["رسائل نصية", "رسائل النصية"]],
  ["App", ["تطبيق"], ["تطبيقات"]],
  ["Link", ["رابط"], ["روابط"]],
  ["Menu", ["قائمة"], ["قوائم"]],
  ["Settings", ["إعدادات"]],
  ["Profile", ["ملف الشخصي", "ملف شخصي", "ملف التعريف"], ["ملفات الشخصية", "ملفات شخصية"]],
  ["Report", ["تقرير"], ["تقارير"]],
  ["Notification", ["إشعار"], ["إشعارات"]],
  ["Reminder", ["تذكير"], ["تذكيرات"]],
  ["Online", ["عبر الإنترنت", "عبر الانترنت"]],
  ["Offline", ["غير متصل", "دون اتصال"]],
  ["Server", ["خادم"], ["خوادم"]],
  ["Database", ["قاعدة البيانات", "قاعدة بيانات"]],
  ["Backup", ["نسخة احتياطية", "نسخ احتياطي", "نسخ الاحتياطي", "نسخة الاحتياطية"]],
  ["Sync", ["مزامنة"]],
  ["Version", ["إصدار"], ["إصدارات"]],
  ["Update", ["تحديث"], ["تحديثات"]],
  ["Admin", ["مسؤول", "مشرف"], ["مسؤولين", "مشرفين"]],
  ["User", ["مستخدم"], ["مستخدمين", "مستخدمون", "مستخدمي", "مستخدمو"]],
  ["Role", ["دور"], ["أدوار"]],
  ["Branch", ["فرع"], ["فروع"]],
  ["Franchise", ["امتياز"], ["امتيازات"]],
  ["Subscription", ["اشتراك"], ["اشتراكات"]],
  ["Plan", ["خطة"], ["خطط"]],
  ["Error", ["خطأ"], ["أخطاء"]],
  ["Warning", ["تحذير"], ["تحذيرات"]],
  ["Success", ["نجاح"]],
  ["Calendar", ["تقويم"]],
  ["Schedule", ["جدولة", "جدول"], ["جداول"]],
  // Booking and customer
  ["Appointment", ["موعد"], ["مواعيد"]],
  ["Booking", ["حجز"], ["حجوزات"]],
  ["Booked", ["محجوزة", "محجوز", "حجز"], ["محجوزين"]],
  ["Slot", ["فترة"], ["فترات"]],
  ["Token", ["رمز"], ["رموز"]],
  ["Confirmed", ["مؤكدة", "مؤكد"]],
  ["Pending", ["معلقة", "معلق"]],
  ["Completed", ["مكتملة", "مكتمل"]],
  ["Cancelled", ["ملغاة", "ملغى", "ملغي", "إلغاء"]],
  ["Customer", ["عميل", "زبون"], ["عملاء", "زبائن"]],
  ["Client", ["عميل", "زبون"], ["عملاء", "زبائن"]],
  ["Feedback", ["ملاحظات"]],
  ["Review", ["مراجعة", "راجع"], ["مراجعات"]],
  ["Rating", ["تقييم"], ["تقييمات"]],
  ["Referral", ["إحالة"], ["إحالات"]],
  // Billing
  ["Invoice", ["فاتورة"], ["فواتير"]],
  ["Bill", ["فاتورة"], ["فواتير"]],
  ["Receipt", ["إيصال"], ["إيصالات"]],
  ["Estimate", ["تقدير"], ["تقديرات"]],
  ["Unpaid", ["غير مدفوعة", "غير مدفوع"]],
  ["Paid", ["مدفوعة", "مدفوع"]],
  ["Payment", ["دفعة", "دفع"], ["مدفوعات", "دفعات"]],
  ["Due", ["مستحقة", "مستحق"], ["مستحقات"]],
  ["Advance", ["سلفة"], ["سلف"]],
  ["Balance", ["رصيد"], ["أرصدة"]],
  ["Refund", ["استرداد"], ["استردادات"]],
  ["Total", [...AS_WRITTEN, "إجمالي", "مجموع"], ["إجماليات"]],
  ["Tax", ["ضريبة"], ["ضرائب"]],
  ["Discount", ["خصم"], ["خصومات"]],
  ["Coupon", ["قسيمة", "كوبون"], ["قسائم", "كوبونات"]],
  ["Voucher", ["قسيمة"], ["قسائم"]],
  ["Offer", ["عرض"], ["عروض"]],
  ["Package", ["باقة"], ["باقات"]],
  ["Membership", ["عضوية"], ["عضويات"]],
  ["Wallet", ["محفظة"], ["محافظ"]],
  ["Cash", ["نقدية", "نقدي", "نقد"]],
  ["Card", ["بطاقة"], ["بطاقات"]],
  ["Credit", ["ائتمان", "رصيد"]],
  ["Debit", ["خصم"]],
  ["Tip", ["بقشيش", "إكرامية"], ["إكراميات"]],
  // Staff
  ["Staff", ["موظف", "طاقم"], ["موظفين", "موظفون", "موظفي", "موظفو"]],
  ["Stylist", ["مصفف"], ["مصففين", "مصففون", "مصففي"]],
  ["Therapist", ["معالج"], ["معالجين"]],
  ["Trainer", ["مدرب"], ["مدربين"]],
  ["Manager", ["مدير"], ["مديرين", "مدراء"]],
  ["Owner", ["مالك"], ["ملاك", "مالكين"]],
  ["Commission", ["عمولة"], ["عمولات"]],
  ["Incentive", ["حافز"], ["حوافز"]],
  ["Target", ["هدف"], ["أهداف"]],
  ["Attendance", ["حضور"]],
  ["Shift", ["وردية", "مناوبة"], ["ورديات", "مناوبات"]],
  ["Leave", ["إجازة"], ["إجازات"]],
  ["Overtime", ["عمل إضافي", "عمل الإضافي"], ["ساعات إضافية"]],
  ["Payroll", ["كشف الرواتب", "مسير الرواتب", "رواتب"]],
  ["Salary", ["راتب"], ["رواتب"]],
  // Stock
  ["Stock", ["مخزون"]],
  ["Inventory", ["مخزون"]],
  ["Product", ["منتج"], ["منتجات"]],
  ["Service", ["خدمة"], ["خدمات"]],
  ["Brand", ["علامة تجارية", "علامة التجارية"], ["علامات تجارية", "علامات التجارية"]],
  ["Batch", ["دفعة"], ["دفعات"]],
  ["Expiry", ["انتهاء الصلاحية", "انتهاء"]],
  ["Vendor", ["بائع"], ["بائعين"]],
  ["Supplier", ["مورد"], ["موردين", "موردون", "موردي", "موردو"]],
  ["Purchase", ["شراء"], ["مشتريات"]],
  // Marketing
  ["Campaign", ["حملة"], ["حملات"]],
  ["Promotion", ["ترويج"], ["ترويجات"]],
  ["Combo", ["كومبو"]],
  ["Free", ["مجانية", "مجاني"]],
  ["Website", ["موقع الإلكتروني", "موقع إلكتروني", "موقع الويب"], ["مواقع الإلكترونية", "مواقع إلكترونية"]],
];

/** Action words: the name of the action ("الحفظ") and the command ("احفظ") both read as the English word. */
const ACTIONS: Array<[term: string, forms: string[]]> = [
  ["Save", ["حفظ", "احفظ"]],
  ["Submit", ["إرسال", "أرسل"]],
  ["Cancel", ["إلغاء", "ألغ"]],
  ["Delete", ["حذف", "احذف"]],
  ["Remove", ["إزالة", "أزل", "حذف", "احذف"]],
  ["Edit", ["تعديل", "عدل"]],
  ["Search", ["بحث", "ابحث"]],
  ["Print", ["طباعة", "اطبع"]],
  ["Back", ["عودة"]],
  ["Close", ["إغلاق", "أغلق"]],
  ["Download", ["تنزيل", "نزل"]],
  ["Upload", ["رفع", "ارفع"]],
  ["Add", ["إضافة", "أضف"]],
  ["View", ["عرض", "اعرض"]],
  ["Filter", ["عوامل التصفية", "تصفية", "مرشحات", "مرشح"]],
  ["Sort", ["ترتيب", "فرز"]],
  ["Export", ["تصدير", "صدر"]],
  ["Import", ["استيراد", "استورد"]],
];

// Arabic letters and vowel marks; the Arabic comma and question mark are outside, so they end a word.
const ARABIC = "\\u0621-\\u065F\\u0670-\\u06D3";
const MARKS = "[\\u064B-\\u0652\\u0670]*";
const HAS_ARABIC = new RegExp(`[${ARABIC}]`);

/** A spelling with or without vowel marks. */
const spelling = (form: string): string =>
  form.split(" ").map((word) => [...word].map((letter) => letter + MARKS).join("")).join("\\s+");

// "and / so" and then "the / with the / like the / for the / with / for / like", or "and / so" alone.
const PREFIX = "[وف]?(?:بال|كال|لل|ال|[بلك])|[وف]";

/** Groups: the attached prefix, the word. The ending "ا" of "موعدًا" is taken with the word. */
const inText = (forms: string[]): RegExp => {
  const words = [...forms].sort((a, b) => b.length - a.length).map(spelling).join("|");
  return new RegExp(`(?<![${ARABIC}])(${PREFIX})?(${words})(?:(?<![ةىا])ا${MARKS})?(?![${ARABIC}])`, "g");
};

const inFront = (prefix: string | undefined): string => (!prefix ? "" : prefix === "و" ? "و " : `${prefix}ـ `);

const exactly = (forms: string[]): RegExp | null => (forms.length ? new RegExp(`^(?:${forms.map(spelling).join("|")})$`) : null);

function nameRule([term, one, many = []]: Entry): Rule {
  const isMany = exactly(many), asWritten = term === "Total" ? exactly(AS_WRITTEN) : null;
  return rule(term, inText([...one, ...many]), (matched, found, [prefix, word]) =>
    asWritten?.test(word) ? matched : inFront(prefix) + englishWord(term, found, !!isMany?.test(word)));
}

const RULES: Rule[] = [
  ...ENTRIES.map(nameRule),
  ...ACTIONS.map(([term, forms]) => rule(term, inText(forms), (_matched, _found, [prefix]) => inFront(prefix) + term)),
];

/** The Arabic text with the listed words of its English wording written in English. */
export function keepWordsInArabic(english: string, arabic: string): string {
  return HAS_ARABIC.test(arabic) ? applyRules(RULES, english, arabic) : arabic;
}
