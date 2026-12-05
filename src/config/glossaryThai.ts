// ═══════════════════════════════════════════════════════════════════════════════
// "Do Not Translate" words INSIDE Thai sentences: "ยกเลิกการนัดหมาย" reads "Cancel Appointment".
//
// Thai has no spaces between words, so a space is put between an inserted English word and the Thai next to it. "วันนี้" /
// "พรุ่งนี้" stay, and so does the total in a text that says "Grand Total". The engine and the English-side rules are in
// glossarySentences.ts.
// Kept identical in salon_mgm_frontend/src/utils and salon_mgm_backend/src/config.
// ═══════════════════════════════════════════════════════════════════════════════
import { applyRules, englishWord, rule, type Rule } from "./glossarySentences";

/** [word on the list, its Thai spellings; "(?<!a)b" means b, unless a comes before] */
type Entry = [term: string, forms: string[]];

// Order matters: a longer word comes before the words inside it (สินค้าคงคลัง before สินค้า), and where two English words
// share one Thai spelling (เงินเดือน: Payroll, Salary) the earlier one wins when a sentence has both.
const ENTRIES: Entry[] = [
  ["Cash Register", ["ลิ้นชักเงินสด"]],
  ["Low Stock", ["สต็อกต่ำ", "สต็อกเหลือน้อย"]],
  ["Gift Card", ["บัตรของขวัญ"]],
  ["Time Slot", ["ช่วงเวลา"]],
  ["Loyalty Points", ["คะแนนสะสม", "แต้มสะสม"]],
  ["QR Code", ["คิวอาร์โค้ด"]],
  ["Waiting List", ["รายชื่อรอคิว", "รายการรอ"]],
  ["Short Link", ["ลิงก์สั้น"]],
  ["Walk-in", ["ลูกค้าวอล์กอิน", "ลูกค้าทั่วไป", "วอล์กอิน"]],
  ["No-show", ["การไม่มาตามนัด", "ไม่มาตามนัด"]],
  ["Reschedule", ["เลื่อนนัดหมาย", "เลื่อนนัด", "เลื่อนเวลา"]],
  ["Check-in", ["การลงเวลาเข้างาน", "ลงเวลาเข้างาน", "เวลาเข้างาน", "ลงเวลาเข้า", "เช็คอิน"]],
  ["Check-out", ["การลงเวลาออกงาน", "ลงเวลาออกงาน", "เวลาออกงาน", "ลงเวลาออก", "เช็คเอาท์"]],
  ["Receptionist", ["พนักงานต้อนรับ"]],
  ["Quotation", ["ใบเสนอราคา"]],
  // Software words
  ["Dashboard", ["แดชบอร์ด"]],
  ["Logout", ["การออกจากระบบ", "ออกจากระบบ"]],
  ["Login", ["การเข้าสู่ระบบ", "เข้าสู่ระบบ"]],
  ["Password", ["รหัสผ่าน"]],
  ["Email", ["อีเมล"]],
  ["App", ["แอปพลิเคชัน", "แอป"]],
  ["Link", ["ลิงก์"]],
  ["Menu", ["เมนู"]],
  ["Settings", ["การตั้งค่า"]],
  ["Profile", ["โปรไฟล์"]],
  ["Report", ["รายงาน"]],
  ["Notification", ["การแจ้งเตือน"]],
  ["Reminder", ["การเตือน", "เตือนความจำ"]],
  ["Online", ["ออนไลน์"]],
  ["Offline", ["ออฟไลน์"]],
  ["Server", ["เซิร์ฟเวอร์"]],
  ["Database", ["ฐานข้อมูล"]],
  ["Backup", ["การสำรองข้อมูล", "ข้อมูลสำรอง"]],
  ["Sync", ["การซิงค์", "ซิงค์"]],
  ["Version", ["เวอร์ชัน"]],
  ["Update", ["การอัปเดต", "อัปเดต"]],
  ["Admin", ["ผู้ดูแลระบบ", "แอดมิน"]],
  ["User", ["ผู้ใช้งาน", "ผู้ใช้(?!จ่าย)"]],
  ["Role", ["บทบาท"]],
  ["Branch", ["สาขา"]],
  ["Franchise", ["แฟรนไชส์"]],
  ["Subscription", ["การสมัครสมาชิก", "การสมัครใช้งาน", "การสมัคร"]],
  ["Plan", ["แผน(?!ก)"]],
  ["Error", ["ข้อผิดพลาด"]],
  ["Warning", ["คำเตือน"]],
  ["Success", ["ความสำเร็จ"]],
  ["Calendar", ["ปฏิทิน"]],
  ["Schedule", ["ตารางเวลา", "ตารางงาน"]],
  // Booking and customer
  ["Appointment", ["การนัดหมาย", "นัดหมาย"]],
  ["Booking", ["การจอง", "จอง"]],
  ["Booked", ["ถูกจอง", "จอง"]],
  ["Slot", ["สล็อต", "ช่วงเวลา"]],
  ["Token", ["โทเค็น"]],
  ["Confirmed", ["ยืนยันแล้ว"]],
  ["Pending", ["รอดำเนินการ"]],
  ["Completed", ["เสร็จสิ้น"]],
  ["Cancelled", ["ถูกยกเลิก", "ยกเลิก"]],
  ["Customer", ["ลูกค้า"]],
  ["Client", ["ลูกค้า"]],
  ["Feedback", ["ความคิดเห็น"]],
  ["Review", ["รีวิว", "ตรวจสอบ"]],
  ["Rating", ["การให้คะแนน", "คะแนน"]],
  ["Referral", ["การแนะนำเพื่อน", "แนะนำเพื่อน", "การแนะนำ"]],
  // Billing
  ["Invoice", ["ใบแจ้งหนี้", "ใบกำกับภาษี", "ใบกำกับ"]],
  ["Receipt", ["ใบเสร็จรับเงิน", "ใบเสร็จ"]],
  ["Bill", ["บิล"]],
  ["Estimate", ["การประมาณการ", "ประมาณการ"]],
  ["Unpaid", ["ยังไม่ได้ชำระ", "ค้างชำระ"]],
  ["Paid", ["ชำระแล้ว", "จ่ายแล้ว"]],
  ["Due", ["ยอดค้างชำระ", "ยอดค้าง", "ค้างชำระ"]],
  ["Advance", ["เงินเบิกล่วงหน้า"]],
  ["Refund", ["การคืนเงิน", "คืนเงิน"]],
  ["Payment", ["การชำระเงิน", "ชำระเงิน"]],
  ["Balance", ["ยอดคงเหลือ"]],
  ["Subtotal", ["ยอดรวมย่อย", "รวมย่อย"]],
  ["Total", ["ยอดรวม", "รวมทั้งหมด"]],
  ["Tax", ["ภาษี"]],
  ["Discount", ["ส่วนลด"]],
  ["Coupon", ["คูปอง"]],
  ["Voucher", ["บัตรกำนัล"]],
  ["Offer", ["ข้อเสนอ"]],
  ["Package", ["แพ็กเกจ", "แพ็คเกจ", "แพ็กเก็จ"]],
  ["Membership", ["การเป็นสมาชิก", "สมาชิกภาพ", "สมาชิก"]],
  ["Wallet", ["กระเป๋าเงิน", "กระเป๋า"]],
  ["Cash", ["เงินสด"]],
  ["Card", ["การ์ด", "บัตร"]],
  ["Credit", ["เครดิต"]],
  ["Tip", ["เงินทิป", "ทิป"]],
  // Staff
  ["Staff", ["พนักงาน"]],
  ["Stylist", ["ช่างทำผม", "สไตลิสต์", "ช่าง"]],
  ["Therapist", ["นักบำบัด"]],
  ["Trainer", ["เทรนเนอร์"]],
  ["Manager", ["ผู้จัดการ"]],
  ["Owner", ["เจ้าของ"]],
  ["Commission", ["ค่าคอมมิชชัน", "คอมมิชชัน"]],
  ["Incentive", ["เงินจูงใจ"]],
  ["Target", ["เป้าหมาย"]],
  ["Attendance", ["การเข้างาน"]],
  ["Shift", ["กะ(?!ทันหัน)"]],
  ["Leave", ["การลา", "วันลา"]],
  ["Overtime", ["การทำงานล่วงเวลา", "ล่วงเวลา"]],
  ["Payroll", ["เงินเดือน"]],
  ["Salary", ["เงินเดือน"]],
  // Stock
  ["Inventory", ["สินค้าคงคลัง"]],
  ["Stock", ["สต็อก"]],
  ["Product", ["ผลิตภัณฑ์", "สินค้า"]],
  ["Service", ["บริการ"]],
  ["Brand", ["แบรนด์"]],
  ["Batch", ["แบตช์"]],
  ["Expiry", ["วันหมดอายุ", "การหมดอายุ", "หมดอายุ"]],
  ["Vendor", ["ผู้ขาย"]],
  ["Supplier", ["ซัพพลายเออร์", "ผู้จัดจำหน่าย"]],
  ["Purchase", ["การซื้อ", "ซื้อ"]],
  // Marketing
  ["Campaign", ["แคมเปญ"]],
  ["Promotion", ["โปรโมชั่น", "โปรโมชัน"]],
  ["Combo", ["คอมโบ"]],
  ["Free", ["ฟรี"]],
  ["Website", ["เว็บไซต์"]],
];

/** Action words. Thai writes the action and the command the same way, so each swaps directly. */
const ACTIONS: Entry[] = [
  ["Export", ["ส่งออก"]],
  ["Save", ["บันทึก"]],
  ["Submit", ["ส่ง"]],
  ["Cancel", ["ยกเลิก"]],
  ["Delete", ["ลบ"]],
  ["Remove", ["นำออก", "ลบ"]],
  ["Edit", ["แก้ไข"]],
  ["Search", ["ค้นหา"]],
  ["Print", ["พิมพ์"]],
  ["Back", ["ย้อนกลับ", "^กลับ(?!มา)", "(?<!ตอบ)(?<!ติดต่อ)กลับ(?=ไป)"]], // elsewhere "กลับ" is part of reply, return and the like
  ["Close", ["(?<!เ)ปิด"]], // "เปิด" is "open"
  ["Download", ["ดาวน์โหลด"]],
  ["Upload", ["อัปโหลด"]],
  ["Add", ["เพิ่ม(?!เติม)"]],
  ["View", ["ดู(?!แล)"]],
  ["Filter", ["ตัวกรอง", "กรอง"]],
  ["Sort", ["เรียงลำดับ", "จัดเรียง", "เรียง"]],
  ["Import", ["นำเข้า"]],
];

const HAS_THAI = /[฀-๿]/;

// An inserted word is marked first, so the spacing can be decided once every word is in.
const OPEN = "\u0001", CLOSE = "\u0002";
const mark = (word: string): string => OPEN + word + CLOSE;

const spaced = (text: string): string => text
  .replace(/(?<=[฀-๿A-Za-z0-9}\u0002])\u0001/g, " \u0001")
  .replace(/\u0002(?=[฀-๿A-Za-z0-9{])/g, "\u0002 ")
  .replace(/[\u0001\u0002]/g, "");

const size = (form: string): number => form.replace(/\(\?.*?\)/g, "").length;
const inText = (forms: string[]): RegExp => new RegExp([...forms].sort((a, b) => size(b) - size(a)).join("|"), "g");

const RULES: Rule[] = [
  ...ENTRIES.map(([term, forms]) => rule(term, inText(forms), (_matched, found) => mark(englishWord(term, found, false)))),
  ...ACTIONS.map(([term, forms]) => rule(term, inText(forms), () => mark(term))),
];

/** The Thai text with the listed words of its English wording written in English. */
export function keepWordsInThai(english: string, thai: string): string {
  if (!HAS_THAI.test(thai)) return thai;
  const source = english.replace(/setting(?!s)/gi, " ").replace(/grand total/gi, " ");
  // "ใบกำกับภาษี" is the whole of "tax invoice": swapping its two halves separately would read backwards.
  const text = /tax invoice/i.test(source) ? thai.replace(/ใบกำกับภาษี/g, "ใบกำกับ") : thai;
  const out = applyRules(RULES, source, text);
  return out === text ? thai : spaced(out);
}
