// ═══════════════════════════════════════════════════════════════════════════════
// "Do Not Translate" words INSIDE Hindi sentences: "अपॉइंटमेंट रद्द करें" reads "Appointment Cancel करें".
//
// A Hindi spelling is replaced only when the English wording of that same text contains the word, so a Hindi word that
// merely looks alike ("छूट गया") is left alone. The change is made to the dictionary text, before names, numbers and dates
// are filled in, so those are never touched. A word removed from the list in Super Admin is no longer replaced.
//
// An action word written as a Hindi command becomes "word करें": "ड्राफ्ट सहेजें" reads "ड्राफ्ट Save करें". Left in Hindi on
// purpose: other forms of those verbs ("सहेजा नहीं जा सका"), which have no clean swap, "आज" / "कल", and "कर" (also "do").
// The screens do the same (salon_mgm_frontend/src/utils/glossaryHindi.ts): keep the two in step.
// ═══════════════════════════════════════════════════════════════════════════════
import { applyRules, englishWord, rule, type Rule } from "./glossarySentences";

/** [word on the list, its Hindi spellings, spellings that are plainly plural] */
type Entry = [term: string, one: string[], many?: string[]];

// "Grand total": swapping only "कुल" would read "Total योग", so the pair stays Hindi.
const AS_WRITTEN = "कुल योग";

// Order matters: a longer phrase comes before the words inside it ("कैश रजिस्टर" before "कैश").
const ENTRIES: Entry[] = [
  ["Cash Register", ["कैश रजिस्टर"]],
  ["Low Stock", ["कम स्टॉक", "लो स्टॉक"]],
  ["Gift Card", ["गिफ़्ट कार्ड", "उपहार कार्ड"], ["गिफ़्ट कार्ड्स"]],
  ["Time Slot", ["समय स्लॉट", "टाइम स्लॉट"]],
  ["Loyalty Points", ["लॉयल्टी पॉइंट"], ["लॉयल्टी पॉइंट्स"]],
  ["QR Code", ["QR कोड", "क्यूआर कोड"]],
  ["Subtotal", ["उप-योग", "उप-कुल", "सबटोटल"]],
  ["Walk-in", ["वॉक-इन"]],
  ["No-show", ["नो-शो"]],
  ["Check-in", ["चेक-इन"]],
  ["Check-out", ["चेक-आउट"]],
  ["Reschedule", ["पुनः शेड्यूल", "री-शेड्यूल"]],
  // Software words
  ["Dashboard", ["डैशबोर्ड"]],
  ["Login", ["लॉग-इन"]],
  ["Logout", ["लॉग-आउट"]],
  ["Password", ["पासवर्ड"]],
  ["Email", ["ई-मेल"]],
  ["App", ["ऐप"], ["ऐप्स"]],
  ["Link", ["लिंक"]],
  ["Home", ["होम"]],
  ["Menu", ["मेन्यू"]],
  ["Settings", ["सेटिंग", "सेटिंग्स"]],
  ["Profile", ["प्रोफ़ाइल"]],
  ["Report", ["रिपोर्ट"], ["रिपोर्ट्स", "रिपोर्टें", "रिपोर्टों"]],
  ["Notification", ["सूचना", "नोटिफ़िकेशन"], ["सूचनाएँ", "सूचनाओं"]],
  ["Reminder", ["रिमाइंडर"], ["रिमाइंडर्स"]],
  ["Online", ["ऑनलाइन"]],
  ["Offline", ["ऑफ़लाइन"]],
  ["Server", ["सर्वर"]],
  ["Database", ["डेटाबेस"]],
  ["Backup", ["बैकअप"]],
  ["Sync", ["सिंक"]],
  ["Version", ["संस्करण", "वर्शन"]],
  ["Update", ["अपडेट"], ["अपडेट्स"]],
  ["Admin", ["एडमिन"]],
  ["User", ["उपयोगकर्ता", "यूज़र"], ["उपयोगकर्ताओं", "यूज़र्स"]],
  ["Role", ["भूमिका", "रोल"], ["भूमिकाएँ", "भूमिकाओं"]],
  ["Branch", ["ब्रांच", "शाखा"], ["ब्रांचेज़", "शाखाएँ", "शाखाओं"]],
  ["Franchise", ["फ़्रेंचाइज़ी"]],
  ["Subscription", ["सब्सक्रिप्शन"]],
  ["Plan", ["प्लान", "योजना"], ["योजनाएँ", "योजनाओं"]],
  ["Error", ["त्रुटि"], ["त्रुटियाँ", "त्रुटियों"]],
  ["Warning", ["चेतावनी"], ["चेतावनियाँ"]],
  ["Success", ["सफलता"]],
  ["Calendar", ["कैलेंडर"]],
  ["Schedule", ["शेड्यूल"]],
  // Action words that Hindi writes as a name + करना, or borrows from English
  ["Save", ["सेव"]],
  ["Submit", ["जमा"]],
  ["Cancel", ["रद्द", "कैंसल"]],
  ["Cancelled", ["रद्द", "कैंसल"]],
  ["Delete", ["डिलीट"]],
  ["Edit", ["संपादित", "एडिट"]],
  ["Search", ["खोज", "सर्च"]],
  ["Print", ["प्रिंट"]],
  ["Back", ["बैक"]],
  ["Download", ["डाउनलोड"]],
  ["Upload", ["अपलोड"]],
  ["View", ["व्यू"]],
  ["Filter", ["फ़िल्टर"], ["फ़िल्टर्स"]],
  ["Sort", ["क्रमबद्ध"]],
  ["Export", ["एक्सपोर्ट", "निर्यात"]],
  ["Import", ["इम्पोर्ट", "आयात"]],
  // Booking and customer
  ["Appointment", ["अपॉइंटमेंट", "नियुक्ति"], ["अपॉइंटमेंट्स", "अपॉइंटमेंटों", "नियुक्तियाँ", "नियुक्तियों"]],
  ["Booking", ["बुकिंग"], ["बुकिंग्स", "बुकिंगों"]],
  ["Booked", ["बुक"]],
  ["Slot", ["स्लॉट"], ["स्लॉट्स"]],
  ["Token", ["टोकन"]],
  ["Confirmed", ["कन्फ़र्म"]],
  ["Pending", ["लंबित", "पेंडिंग"]],
  ["Customer", ["ग्राहक", "कस्टमर"], ["ग्राहकों", "कस्टमर्स"]],
  ["Client", ["ग्राहक", "क्लाइंट"], ["ग्राहकों", "क्लाइंट्स"]],
  ["Feedback", ["फ़ीडबैक"]],
  ["Review", ["समीक्षा", "रिव्यू"], ["समीक्षाएँ", "समीक्षाओं", "रिव्यूज़"]],
  ["Rating", ["रेटिंग"], ["रेटिंग्स"]],
  ["Referral", ["रेफ़रल"], ["रेफ़रल्स"]],
  ["Voucher", ["वाउचर"], ["वाउचर्स"]],
  // Billing
  ["Invoice", ["इनवॉइस", "इन्वॉइस", "चालान"], ["इनवॉइसेज़"]],
  ["Bill", ["बिल"], ["बिलों", "बिल्स"]],
  ["Receipt", ["रसीद"], ["रसीदें", "रसीदों"]],
  ["Estimate", ["एस्टिमेट", "अनुमान"]],
  ["Quotation", ["कोटेशन"]],
  ["Payment", ["भुगतान", "पेमेंट"], ["भुगतानों", "पेमेंट्स"]],
  ["Unpaid", ["बकाया", "अवैतनिक"]],
  ["Due", ["बकाया", "देय"]],
  ["Advance", ["अग्रिम", "एडवांस"]],
  ["Balance", ["बैलेंस"]],
  ["Refund", ["रिफ़ंड", "धनवापसी"], ["रिफ़ंड्स"]],
  ["Total", [AS_WRITTEN, "कुल", "टोटल"]],
  ["Tax", ["टैक्स"], ["टैक्सेज़"]],
  ["Discount", ["छूट", "डिस्काउंट"]],
  ["Coupon", ["कूपन"], ["कूपन्स"]],
  ["Offer", ["ऑफ़र"], ["ऑफ़र्स"]],
  ["Package", ["पैकेज"], ["पैकेजों"]],
  ["Membership", ["सदस्यता", "मेंबरशिप"], ["सदस्यताएँ", "सदस्यताओं"]],
  ["Wallet", ["वॉलेट"]],
  ["Cash", ["कैश", "नकद", "नक़द", "नकदी"]],
  ["Card", ["कार्ड"], ["कार्ड्स", "कार्डों"]],
  ["Credit", ["क्रेडिट"]],
  ["Debit", ["डेबिट"]],
  ["Tip", ["टिप"], ["टिप्स"]],
  // Staff
  ["Staff", ["स्टाफ़", "कर्मचारी"], ["कर्मचारियों"]],
  ["Stylist", ["स्टाइलिस्ट"]],
  ["Therapist", ["थेरेपिस्ट"]],
  ["Trainer", ["ट्रेनर"]],
  ["Receptionist", ["रिसेप्शनिस्ट"]],
  ["Manager", ["मैनेजर", "प्रबंधक"]],
  ["Owner", ["मालिक", "ओनर"], ["मालिकों"]],
  ["Commission", ["कमीशन"]],
  ["Incentive", ["प्रोत्साहन", "इंसेंटिव"]],
  ["Target", ["लक्ष्य", "टारगेट"]],
  ["Attendance", ["उपस्थिति", "अटेंडेंस"]],
  ["Shift", ["शिफ़्ट"], ["शिफ़्टें", "शिफ़्टों", "शिफ़्ट्स"]],
  ["Leave", ["छुट्टी", "अवकाश"], ["छुट्टियाँ", "छुट्टियों"]],
  ["Overtime", ["ओवरटाइम"]],
  ["Salary", ["वेतन", "सैलरी"]],
  ["Payroll", ["पेरोल"]],
  // Stock
  ["Stock", ["स्टॉक"]],
  ["Inventory", ["इन्वेंटरी", "इन्वेंट्री"]],
  ["Product", ["प्रोडक्ट", "उत्पाद"], ["प्रोडक्ट्स", "उत्पादों"]],
  ["Service", ["सेवा", "सर्विस"], ["सेवाएँ", "सेवाओं", "सर्विसेज़"]],
  ["Brand", ["ब्रांड"], ["ब्रांड्स"]],
  ["Batch", ["बैच"]],
  ["Expiry", ["समाप्ति", "एक्सपायरी"]],
  ["Vendor", ["विक्रेता", "वेंडर"]],
  ["Supplier", ["सप्लायर", "आपूर्तिकर्ता"], ["सप्लायर्स", "आपूर्तिकर्ताओं"]],
  ["Purchase", ["खरीद", "ख़रीद", "परचेज़"]],
  // Marketing
  ["Campaign", ["कैंपेन", "अभियान"], ["कैंपेन्स", "अभियानों"]],
  ["Promotion", ["प्रमोशन"], ["प्रमोशन्स"]],
  ["Combo", ["कॉम्बो"]],
  ["Free", ["मुफ़्त", "फ़्री"]],
  ["Website", ["वेबसाइट"]],
];

/** Action words and their Hindi command form, which reads "word करें". "Delete" comes before "Remove": both are हटाएँ. */
const COMMANDS: Array<[term: string, command: string]> = [
  ["Save", "सहेजें"],
  ["Delete", "हटाएँ"],
  ["Remove", "हटाएँ"],
  ["Search", "खोजें"],
  ["Add", "जोड़ें"],
  ["View", "देखें"],
  ["Close", "बंद करें"],
];

// Hindi letters and vowel signs, but not the full stop "।": a spelling must not be part of a longer word.
const HINDI = "\\u0900-\\u0963\\u0971-\\u097F\\u200C\\u200D";
const HAS_HINDI = new RegExp(`[${HINDI}]`);

/** Matches a spelling with or without its dot (फ़/फ), with either nasal mark (ँ/ं) and with a hyphen, space or neither. */
const spelling = (form: string): string =>
  form.normalize("NFC").replace(/[- ]/g, "[- ]?").replace(/़/g, "़?").replace(/[ँं]/g, "[ँं]");

const inText = (forms: string[]): RegExp =>
  new RegExp(`(?<![${HINDI}])(?:${[...forms].sort((a, b) => b.length - a.length).map(spelling).join("|")})(?![${HINDI}])`, "g");

function nameRule([term, one, many = []]: Entry): Rule {
  const isMany = many.length ? new RegExp(`^(?:${many.map(spelling).join("|")})$`) : null;
  return rule(term, inText([...one, ...many]), (matched, found) =>
    matched === AS_WRITTEN ? matched : englishWord(term, found, !!isMany?.test(matched)));
}

const RULES: Rule[] = [...ENTRIES.map(nameRule), ...COMMANDS.map(([term, command]) => rule(term, inText([command]), () => `${term} करें`))];

/** The Hindi text with the listed words of its English wording written in English. */
export function keepWordsInHindi(english: string, hindi: string): string {
  return HAS_HINDI.test(hindi) ? applyRules(RULES, english, hindi) : hindi;
}
