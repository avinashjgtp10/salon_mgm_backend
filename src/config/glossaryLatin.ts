// ═══════════════════════════════════════════════════════════════════════════════
// "Do Not Translate" words INSIDE Indonesian, Vietnamese and Malay sentences: "Batalkan janji temu" reads
// "Cancel Appointment".
//
// These are written in the Latin alphabet, so placeholders, tags, links and addresses are set aside first, and only whole
// words are replaced. Indonesian and Malay keep "-nya" ("pelanggannya" reads "Client-nya") and a doubled word is a plural
// ("produk-produk" reads "Products"). Words carrying other endings or beginnings ("menyimpan") stay as written, and so
// do today / tomorrow. The engine and the English-side rules are in glossarySentences.ts.
// Kept identical in salon_mgm_frontend/src/utils and salon_mgm_backend/src/config.
// ═══════════════════════════════════════════════════════════════════════════════
import { applyRules, englishWord, rule, type Rule } from "./glossarySentences";

/** [word on the list, its spellings]. Order matters: a longer phrase comes before the words inside it. */
type Entry = [term: string, forms: string[]];

/** planIsPackage: the language has one word for both, so a text that says both in English keeps its own. */
interface Language { words: Entry[]; actions: Entry[]; ending: string; planIsPackage?: boolean }

const INDONESIAN: Language = {
  ending: "nya",
  planIsPackage: true,
  words: [
    ["Cash Register", ["laci kas"]], ["Low Stock", ["stok rendah", "stok menipis"]], ["Gift Card", ["kartu hadiah"]],
    ["Time Slot", ["slot waktu"]], ["Loyalty Points", ["poin loyalitas"]], ["QR Code", ["kode qr"]], ["Waiting List", ["daftar tunggu"]],
    ["Short Link", ["tautan pendek"]], ["No-show", ["tidak hadir"]], ["Reschedule", ["jadwalkan ulang", "penjadwalan ulang", "menjadwalkan ulang"]],
    ["Receptionist", ["resepsionis"]], ["Quotation", ["penawaran harga"]],
    ["Dashboard", ["dasbor"]], ["Password", ["kata sandi"]], ["Email", ["surel"]], ["App", ["aplikasi"]], ["Link", ["tautan"]],
    ["Settings", ["pengaturan"]], ["Profile", ["profil"]], ["Report", ["laporan"]], ["Notification", ["notifikasi", "pemberitahuan"]],
    ["Reminder", ["pengingat"]], ["Online", ["daring"]], ["Offline", ["luring"]], ["Database", ["basis data"]], ["Backup", ["cadangan"]],
    ["Sync", ["sinkronisasi", "sinkron"]], ["Version", ["versi"]], ["Update", ["pembaruan", "perbarui", "memperbarui"]],
    ["User", ["pengguna"]], ["Role", ["peran"]], ["Branch", ["cabang"]], ["Franchise", ["waralaba"]], ["Subscription", ["langganan"]],
    ["Plan", ["paket"]], ["Error", ["kesalahan", "galat"]], ["Warning", ["peringatan"]], ["Success", ["keberhasilan", "sukses"]],
    ["Calendar", ["kalender"]], ["Schedule", ["jadwalkan", "jadwal"]],
    ["Appointment", ["janji temu"]], ["Booking", ["pemesanan", "reservasi"]], ["Booked", ["dipesan"]], ["Confirmed", ["dikonfirmasi"]],
    ["Pending", ["tertunda"]], ["Completed", ["selesai"]], ["Cancelled", ["dibatalkan"]], ["Customer", ["pelanggan"]],
    ["Client", ["klien", "pelanggan"]], ["Feedback", ["umpan balik"]], ["Review", ["ulasan", "tinjauan", "tinjau"]],
    ["Rating", ["penilaian"]], ["Referral", ["rujukan"]],
    ["Invoice", ["faktur"]], ["Bill", ["tagihan"]], ["Receipt", ["struk", "kuitansi"]], ["Estimate", ["perkiraan", "estimasi"]],
    ["Unpaid", ["belum dibayar"]], ["Paid", ["sudah dibayar", "dibayar"]], ["Refund", ["pengembalian dana"]], ["Payment", ["pembayaran"]],
    ["Due", ["jatuh tempo", "terutang"]], ["Advance", ["uang muka"]], ["Balance", ["saldo"]], ["Total", ["(?<!total\\s)jumlah"]], ["Tax", ["pajak"]],
    ["Discount", ["diskon"]], ["Coupon", ["kupon"]], ["Offer", ["penawaran"]], ["Package", ["paket"]], ["Membership", ["keanggotaan"]],
    ["Wallet", ["dompet"]], ["Cash", ["tunai", "kas"]], ["Card", ["kartu"]], ["Credit", ["kredit"]],
    ["Staff", ["staf"]], ["Stylist", ["penata rambut", "penata gaya", "penata"]], ["Manager", ["manajer"]], ["Owner", ["pemilik"]],
    ["Commission", ["komisi"]], ["Incentive", ["insentif"]], ["Attendance", ["kehadiran"]], ["Leave", ["cuti"]], ["Overtime", ["lembur"]],
    ["Payroll", ["penggajian", "gaji"]], ["Salary", ["gaji"]],
    ["Stock", ["stok"]], ["Inventory", ["inventaris"]], ["Product", ["produk"]], ["Service", ["layanan"]], ["Brand", ["merek"]],
    ["Expiry", ["kedaluwarsa"]], ["Supplier", ["pemasok"]], ["Purchase", ["pembelian"]],
    ["Campaign", ["kampanye"]], ["Promotion", ["promosi"]], ["Free", ["gratis"]], ["Website", ["situs web"]],
  ],
  actions: [
    ["Save", ["simpan"]], ["Submit", ["kirim"]], ["Cancel", ["batalkan", "batal"]], ["Delete", ["hapus"]], ["Remove", ["hapus"]],
    ["Edit", ["ubah", "sunting"]], ["Search", ["pencarian", "cari"]], ["Print", ["cetak"]], ["Back", ["kembali"]], ["Close", ["tutup"]],
    ["Download", ["unduh"]], ["Upload", ["unggah"]], ["Add", ["tambahkan", "tambah"]], ["View", ["lihat"]], ["Filter", ["saring"]],
    ["Sort", ["urutkan"]], ["Export", ["ekspor"]], ["Import", ["impor"]],
  ],
};

const MALAY: Language = {
  ending: "nya",
  words: [
    ["Cash Register", ["laci tunai"]], ["Low Stock", ["stok rendah"]], ["Gift Card", ["kad hadiah"]], ["Time Slot", ["slot masa"]],
    ["Loyalty Points", ["mata kesetiaan"]], ["QR Code", ["kod qr"]], ["Waiting List", ["senarai menunggu"]], ["Short Link", ["pautan pendek"]],
    ["No-show", ["tidak hadir"]], ["Reschedule", ["penjadualan semula", "menjadualkan semula", "jadualkan semula", "jadual semula"]],
    ["Check-in", ["daftar masuk"]], ["Check-out", ["daftar keluar"]], ["Receptionist", ["penyambut tetamu"]], ["Quotation", ["sebut harga"]],
    ["Dashboard", ["papan pemuka"]], ["Logout", ["log keluar"]], ["Login", ["log masuk"]], ["Password", ["kata laluan"]], ["Email", ["e-mel"]],
    ["App", ["aplikasi"]], ["Link", ["pautan"]], ["Settings", ["tetapan"]], ["Profile", ["profil"]], ["Report", ["laporan"]],
    ["Notification", ["pemberitahuan"]], ["Reminder", ["peringatan"]], ["Online", ["dalam talian"]], ["Offline", ["luar talian"]],
    ["Server", ["pelayan"]], ["Database", ["pangkalan data"]], ["Backup", ["sandaran"]], ["Sync", ["penyegerakan", "segerak"]],
    ["Version", ["versi"]], ["Update", ["mengemas kini", "kemas kini", "kemaskini"]], ["Admin", ["pentadbir"]], ["User", ["pengguna"]],
    ["Role", ["peranan"]], ["Branch", ["cawangan"]], ["Franchise", ["francais"]], ["Subscription", ["langganan"]], ["Plan", ["pelan"]],
    ["Error", ["ralat"]], ["Warning", ["amaran"]], ["Calendar", ["kalendar"]], ["Schedule", ["jadualkan", "jadual"]],
    ["Appointment", ["temu janji"]], ["Booking", ["tempahan"]], ["Booked", ["ditempah"]], ["Confirmed", ["disahkan"]],
    ["Pending", ["belum selesai", "tertunda"]], ["Completed", ["selesai"]], ["Cancelled", ["dibatalkan"]], ["Customer", ["pelanggan"]],
    ["Client", ["pelanggan", "klien"]], ["Feedback", ["maklum balas"]], ["Review", ["ulasan", "semakan", "semak"]], ["Rating", ["penilaian"]],
    ["Referral", ["rujukan"]],
    ["Invoice", ["invois"]], ["Bill", ["bil"]], ["Receipt", ["resit"]], ["Estimate", ["anggaran"]], ["Unpaid", ["belum dibayar"]],
    ["Paid", ["dibayar"]], ["Refund", ["bayaran balik"]], ["Payment", ["pembayaran", "bayaran"]], ["Due", ["tertunggak", "tunggakan"]],
    ["Advance", ["pendahuluan"]], ["Balance", ["baki"]], ["Subtotal", ["subjumlah"]], ["Total", ["jumlah"]], ["Tax", ["cukai"]],
    ["Discount", ["diskaun"]], ["Coupon", ["kupon"]], ["Voucher", ["baucar"]], ["Offer", ["tawaran"]], ["Package", ["pakej"]],
    ["Membership", ["keahlian"]], ["Wallet", ["dompet"]], ["Cash", ["tunai"]], ["Card", ["kad"]], ["Credit", ["kredit"]],
    ["Staff", ["kakitangan", "staf"]], ["Stylist", ["penata rambut", "penata gaya", "penata"]], ["Manager", ["pengurus"]],
    ["Owner", ["pemilik"]], ["Commission", ["komisen"]], ["Incentive", ["insentif"]], ["Target", ["sasaran"]], ["Attendance", ["kehadiran"]],
    ["Shift", ["syif"]], ["Leave", ["cuti"]], ["Overtime", ["kerja lebih masa"]], ["Payroll", ["gaji"]], ["Salary", ["gaji"]],
    ["Stock", ["stok"]], ["Inventory", ["inventori"]], ["Product", ["produk"]], ["Service", ["perkhidmatan", "servis"]], ["Brand", ["jenama"]],
    ["Expiry", ["tarikh luput", "tamat tempoh"]], ["Supplier", ["pembekal"]], ["Purchase", ["pembelian", "belian"]],
    ["Campaign", ["kempen"]], ["Promotion", ["promosi"]], ["Free", ["percuma"]], ["Website", ["laman web"]],
  ],
  actions: [
    ["Save", ["simpan"]], ["Submit", ["hantar"]], ["Cancel", ["batalkan", "batal"]], ["Delete", ["padam"]], ["Remove", ["alih keluar", "buang", "padam"]],
    ["Edit", ["sunting"]], ["Search", ["carian", "cari"]], ["Print", ["cetak"]], ["Back", ["kembali"]], ["Close", ["tutup"]],
    ["Download", ["muat turun"]], ["Upload", ["muat naik"]], ["Add", ["tambah"]], ["View", ["lihat"]], ["Filter", ["penapis", "tapisan", "tapis"]],
    ["Sort", ["susun", "isih"]], ["Export", ["eksport"]],
  ],
};

const VIETNAMESE: Language = {
  ending: "",
  planIsPackage: true,
  words: [
    ["Cash Register", ["két tiền mặt"]], ["Low Stock", ["tồn kho thấp", "sắp hết hàng"]], ["Gift Card", ["thẻ quà tặng"]],
    ["Time Slot", ["khung giờ"]], ["Loyalty Points", ["điểm tích lũy", "điểm thưởng"]], ["QR Code", ["mã qr"]], ["Waiting List", ["danh sách chờ"]],
    ["Short Link", ["liên kết ngắn"]], ["Walk-in", ["khách vãng lai"]], ["No-show", ["vắng mặt"]], ["Reschedule", ["dời lịch", "đổi lịch"]],
    ["Check-in", ["chấm công vào"]], ["Check-out", ["chấm công ra"]], ["Receptionist", ["lễ tân"]], ["Quotation", ["báo giá"]],
    ["Dashboard", ["bảng điều khiển"]], ["Logout", ["đăng xuất"]], ["Login", ["đăng nhập"]], ["Password", ["mật khẩu"]], ["App", ["ứng dụng"]],
    ["Link", ["liên kết"]], ["Menu", ["thực đơn"]], ["Settings", ["cài đặt"]], ["Profile", ["hồ sơ"]], ["Report", ["báo cáo"]],
    ["Notification", ["thông báo"]], ["Reminder", ["lời nhắc", "nhắc nhở"]], ["Online", ["trực tuyến"]], ["Offline", ["ngoại tuyến"]],
    ["Server", ["máy chủ"]], ["Database", ["cơ sở dữ liệu"]], ["Backup", ["sao lưu"]], ["Sync", ["đồng bộ"]], ["Version", ["phiên bản"]],
    ["Update", ["cập nhật"]], ["Admin", ["quản trị viên"]], ["User", ["người dùng"]], ["Role", ["vai trò"]], ["Branch", ["chi nhánh"]],
    ["Franchise", ["nhượng quyền"]], ["Subscription", ["gói đăng ký", "đăng ký"]], ["Plan", ["gói"]], ["Error", ["lỗi"]],
    ["Warning", ["cảnh báo"]], ["Success", ["thành công"]],
    ["Appointment", ["lịch hẹn", "cuộc hẹn"]], ["Booking", ["đặt lịch", "đặt chỗ"]], ["Booked", ["được đặt", "đã đặt"]],
    ["Schedule", ["lịch làm việc", "lịch trình", "lên lịch"]], ["Calendar", ["(?<!(?:đặt|lên|đổi|dời|du)\\s)lịch(?!\\s(?:sử|sự|hẹn|làm|trình))"]], // not history, booking, schedule ["Confirmed", ["đã xác nhận"]],
    ["Pending", ["đang chờ", "chờ xử lý"]], ["Completed", ["đã hoàn thành", "hoàn thành"]], ["Cancelled", ["đã hủy", "bị hủy", "đã huỷ", "bị huỷ"]],
    ["Customer", ["khách hàng", "khách"]], ["Client", ["khách hàng", "khách"]], ["Feedback", ["phản hồi"]],
    ["Review", ["đánh giá", "xem xét", "xem lại"]], ["Rating", ["đánh giá", "xếp hạng"]], ["Referral", ["giới thiệu"]],
    ["Coupon", ["phiếu giảm giá", "mã giảm giá"]], ["Voucher", ["phiếu quà tặng", "phiếu"]],
    ["Invoice", ["hóa đơn", "hoá đơn"]], ["Bill", ["hóa đơn", "hoá đơn"]], ["Receipt", ["biên lai"]], ["Estimate", ["ước tính"]],
    ["Unpaid", ["chưa thanh toán"]], ["Paid", ["đã thanh toán", "đã trả"]], ["Refund", ["hoàn tiền"]], ["Payment", ["thanh toán"]],
    ["Due", ["còn nợ", "đến hạn"]], ["Advance", ["tạm ứng", "tiền ứng"]], ["Balance", ["số dư"]], ["Subtotal", ["tạm tính"]],
    ["Total", ["tổng cộng", "tổng"]], ["Tax", ["thuế"]], ["Discount", ["giảm giá", "chiết khấu"]], ["Offer", ["ưu đãi"]],
    ["Membership", ["thẻ thành viên", "hội viên"]], ["Package", ["gói"]], ["Wallet", ["ví"]], ["Cash", ["tiền mặt"]], ["Card", ["thẻ"]],
    ["Credit", ["tín dụng"]], ["Tip", ["tiền boa", "tiền tip"]],
    ["Staff", ["nhân viên"]], ["Stylist", ["nhà tạo mẫu", "thợ làm tóc"]], ["Manager", ["quản lý"]], ["Owner", ["chủ sở hữu", "chủ"]],
    ["Commission", ["hoa hồng"]], ["Target", ["mục tiêu"]], ["Attendance", ["chấm công"]], ["Shift", ["ca"]], ["Leave", ["nghỉ phép"]],
    ["Overtime", ["làm thêm giờ", "tăng ca"]], ["Payroll", ["bảng lương", "lương"]], ["Salary", ["lương"]],
    ["Inventory", ["tồn kho", "kho hàng"]], ["Stock", ["tồn kho", "kho"]], ["Product", ["sản phẩm"]], ["Service", ["dịch vụ"]],
    ["Brand", ["thương hiệu"]], ["Batch", ["lô"]], ["Expiry", ["hết hạn"]], ["Supplier", ["nhà cung cấp"]], ["Purchase", ["mua hàng", "mua"]],
    ["Campaign", ["chiến dịch"]], ["Promotion", ["khuyến mãi"]], ["Free", ["miễn phí"]],
  ],
  actions: [
    ["Save", ["lưu"]], ["Submit", ["gửi"]], ["Cancel", ["hủy", "huỷ"]], ["Delete", ["xóa bỏ", "xoá bỏ", "xóa", "xoá"]], ["Remove", ["gỡ bỏ", "xóa bỏ", "xoá bỏ", "gỡ", "xóa", "xoá"]],
    ["Edit", ["chỉnh sửa", "sửa"]], ["Search", ["tìm kiếm", "tìm"]], ["Print", ["in"]], ["Back", ["quay lại"]], ["Close", ["đóng"]],
    ["Download", ["tải xuống", "tải về"]], ["Upload", ["tải lên"]], ["Add", ["thêm"]], ["View", ["xem"]], ["Filter", ["bộ lọc", "lọc"]],
    ["Sort", ["sắp xếp"]], ["Export", ["xuất"]], ["Import", ["nhập"]],
  ],
};

// A letter, an accent, or a hyphen: a spelling next to one is only part of a longer word.
const PART = "[\\p{L}\\p{M}\\p{N}_-]";

/** Groups: the word, its doubling, the kept ending. */
const inText = (forms: string[], ending: string): RegExp => {
  const words = [...forms].sort((a, b) => b.length - a.length).map((f) => f.normalize("NFC").replace(/ /g, "\\s+")).join("|");
  const tail = ending ? `(-?${ending})?` : "()";
  return new RegExp(`(?<!${PART})(${words})(-\\1)?${tail}(?!${PART})`, "giu");
};

const compile = ({ words, actions, ending }: Language): Rule[] => [
  ...words.map(([term, forms]) => rule(term, inText(forms, ending), (_matched, found, [, doubled, tail]) =>
    englishWord(term, found, !!doubled) + (tail ? `-${ending}` : ""))),
  ...actions.map(([term, forms]) => rule(term, inText(forms, ending), (_matched, _found, [, , tail]) => term + (tail ? `-${ending}` : ""))),
];

// Never rewritten: placeholders, tags, links and e-mail addresses.
const SET_ASIDE = /(\{\{[^}]*\}\}|<[^>]*>|https?:\/\/\S+|\S+@\S+)/;

function keeper(language: Language): (english: string, text: string) => string {
  const rules = compile(language);
  return (english, text) => {
    // "Welcome back", "wrote back" and the like are not the Back button.
    let source = english.replace(/setting(?!s)/gi, " ").replace(/grand total/gi, " ").replace(/(welcome|get|wrote|write|written|come) back/gi, " ");
    if (language.planIsPackage && /\bplans?\b/i.test(source) && /\bpackages?\b/i.test(source)) source = source.replace(/\b(plans?|packages?)\b/gi, " ");
    return text.split(SET_ASIDE).map((piece, i) => (i % 2 || !piece ? piece : applyRules(rules, source, piece))).join("");
  };
}

/** The text with the listed words of its English wording written in English. */
export const keepWordsInIndonesian = keeper(INDONESIAN);
export const keepWordsInMalay = keeper(MALAY);
export const keepWordsInVietnamese = keeper(VIETNAMESE);
