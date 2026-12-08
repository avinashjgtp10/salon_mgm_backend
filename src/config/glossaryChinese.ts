// ═══════════════════════════════════════════════════════════════════════════════
// "Do Not Translate" words INSIDE Chinese sentences: "取消预约" reads "Cancel Appointment".
//
// Chinese has no spaces between words, so a space is put between an inserted English word and the Chinese next to it, and
// a spelling that also starts a longer word says what may not follow it (服务 "service", but not 服务器 "server").
// "今天" / "明天" stay, and so does "总计" in a text that says "Grand Total". The engine and the English-side rules are in
// glossarySentences.ts.
// Kept identical in salon_mgm_frontend/src/utils and salon_mgm_backend/src/config.
// ═══════════════════════════════════════════════════════════════════════════════
import { applyRules, englishWord, rule, type Rule } from "./glossarySentences";

/** [word on the list, its Chinese spellings; "a(?!b)" means a, unless b follows] */
type Entry = [term: string, forms: string[]];

// Order matters: a longer word comes before the words inside it (现金柜台 before 现金), and where two English words share
// one Chinese spelling (预约: Appointment, Booking) the earlier one wins when a sentence has both.
const ENTRIES: Entry[] = [
  ["Cash Register", ["收银机", "现金柜台"]],
  ["Low Stock", ["低库存", "库存不足", "库存偏低"]],
  ["Gift Card", ["礼品卡"]],
  ["Time Slot", ["时间段"]],
  ["Loyalty Points", ["忠诚积分", "会员积分", "忠诚度积分"]],
  ["QR Code", ["二维码"]],
  ["Waiting List", ["等候名单", "候补名单"]],
  ["Short Link", ["短链接"]],
  ["Walk-in", ["无预约散客", "散客"]],
  ["No-show", ["未到店", "爽约"]],
  ["Check-in", ["签到"]],
  ["Check-out", ["签退"]],
  ["Reschedule", ["重新安排时间", "改期"]],
  ["Receptionist", ["接待员", "前台接待"]],
  // Software words
  ["Dashboard", ["仪表盘", "仪表板"]],
  ["Logout", ["退出登录", "登出"]],
  ["Login", ["登录"]],
  ["Password", ["密码"]],
  ["OTP", ["一次性验证码", "验证码"]],
  ["Email", ["电子邮件", "电子邮箱", "邮箱", "邮件"]],
  ["SMS", ["短信"]],
  ["App", ["应用程序", "应用"]],
  ["Link", ["链接"]],
  ["Menu", ["菜单"]],
  ["Settings", ["设置"]],
  ["Profile", ["个人资料", "资料"]],
  ["Report", ["报表", "报告"]],
  ["Notification", ["通知"]],
  ["Reminder", ["提醒"]],
  ["Online", ["在线", "线上"]],
  ["Offline", ["离线", "线下"]],
  ["Server", ["服务器"]],
  ["Database", ["数据库"]],
  ["Backup", ["备份"]],
  ["Sync", ["同步"]],
  ["Version", ["版本"]],
  ["Update", ["更新"]],
  ["Admin", ["管理员"]],
  ["User", ["用户"]],
  ["Role", ["角色"]],
  ["Branch", ["分店", "分支机构"]],
  ["Franchise", ["加盟店", "加盟"]],
  ["Subscription", ["订阅"]],
  ["Plan", ["方案", "计划"]],
  ["Error", ["错误"]],
  ["Warning", ["警告"]],
  ["Success", ["成功"]],
  ["Calendar", ["日历"]],
  ["Schedule", ["排班表", "排班", "日程"]],
  // Booking and customer
  ["Appointment", ["预约"]],
  ["Booking", ["预订", "预约"]],
  ["Booked", ["已预订", "已预约"]],
  ["Slot", ["时段"]],
  ["Token", ["令牌"]],
  ["Confirmed", ["已确认"]],
  ["Pending", ["待处理", "待定"]],
  ["Completed", ["已完成"]],
  ["Cancelled", ["已取消", "取消"]],
  ["Customer", ["客户", "顾客"]],
  ["Client", ["客户", "顾客"]],
  ["Feedback", ["反馈"]],
  ["Review", ["评价", "评论", "审核"]],
  ["Rating", ["评分", "评级"]],
  ["Referral", ["推荐"]],
  // Billing
  ["Invoice", ["发票"]],
  ["Bill", ["账单"]],
  ["Receipt", ["小票", "收据"]],
  ["Estimate", ["估价单", "估算", "预估"]],
  ["Quotation", ["报价单", "报价"]],
  ["Unpaid", ["未支付", "未付款", "未付"]],
  ["Paid", ["已支付", "已付款", "已付"]],
  ["Payment", ["付款", "支付"]],
  ["Due", ["欠款", "应付"]],
  ["Advance", ["预支"]],
  ["Balance", ["余额"]],
  ["Refund", ["退款"]],
  ["Subtotal", ["小计"]],
  ["Total", ["总计", "合计", "共计", "总额", "总数", "总(?=金额|消费|收入|支出|营收|销售|数量|时长|价值)"]],
  ["Tax", ["税费", "税款", "税金", "税务", "税(?!号)"]],
  ["Discount", ["折扣"]],
  ["Coupon", ["优惠券"]],
  ["Voucher", ["优惠券", "代金券"]],
  ["Offer", ["优惠(?!券)"]],
  ["Package", ["套餐"]],
  ["Membership", ["会员资格", "会员卡", "会员"]],
  ["Wallet", ["钱包"]],
  ["Cash", ["现金"]],
  ["Card", ["银行卡", "卡片", "刷卡"]],
  ["Credit", ["信用额度", "信用", "额度"]],
  ["Debit", ["借记", "扣款"]],
  ["Tip", ["小费"]],
  // Staff
  ["Staff", ["员工"]],
  ["Stylist", ["发型师", "造型师"]],
  ["Therapist", ["理疗师", "治疗师"]],
  ["Trainer", ["培训师", "教练"]],
  ["Manager", ["经理"]],
  ["Owner", ["所有者", "店主", "老板"]],
  ["Commission", ["提成", "佣金"]],
  ["Incentive", ["激励奖金", "奖励金"]],
  ["Target", ["目标"]],
  ["Attendance", ["考勤", "出勤"]],
  ["Shift", ["班次"]],
  ["Leave", ["请假", "休假"]],
  ["Overtime", ["加班"]],
  ["Payroll", ["工资单", "薪资", "工资"]],
  ["Salary", ["工资", "薪资", "薪水"]],
  // Stock
  ["Stock", ["库存"]],
  ["Inventory", ["库存"]],
  ["Product", ["产品", "商品"]],
  ["Service", ["服务(?!器)"]],
  ["Brand", ["品牌"]],
  ["Batch", ["批次"]],
  ["Expiry", ["有效期", "到期", "过期"]],
  ["Vendor", ["供货商", "卖家"]],
  ["Supplier", ["供应商"]],
  ["Purchase", ["采购", "购买"]],
  // Marketing
  ["Campaign", ["营销活动", "活动"]],
  ["Promotion", ["促销"]],
  ["Combo", ["组合套餐"]],
  ["Free", ["免费"]],
  ["Website", ["网站"]],
];

/** Action words. Chinese writes the action and the command the same way, so each swaps directly. */
const ACTIONS: Entry[] = [
  ["Save", ["保存"]],
  ["Submit", ["提交"]],
  ["Cancel", ["取消"]],
  ["Delete", ["删除"]],
  ["Remove", ["移除", "删除"]],
  ["Edit", ["编辑"]],
  ["Search", ["搜索", "查找"]],
  ["Print", ["打印"]],
  ["Back", ["返回"]],
  ["Close", ["关闭"]],
  ["Download", ["下载"]],
  ["Upload", ["上传"]],
  ["Add", ["添加", "新增"]],
  ["View", ["查看"]],
  ["Filter", ["筛选"]],
  ["Sort", ["排序"]],
  ["Export", ["导出"]],
  ["Import", ["导入"]],
];

const HAS_CHINESE = /[㐀-鿿]/;

// An inserted word is marked first, so the spacing can be decided once every word is in.
const OPEN = "\u0001", CLOSE = "\u0002";
const mark = (word: string): string => OPEN + word + CLOSE;

const spaced = (text: string): string => text
  .replace(/(?<=[㐀-鿿A-Za-z0-9}\u0002])\u0001/g, " \u0001")
  .replace(/\u0002(?=[㐀-鿿A-Za-z0-9{])/g, "\u0002 ")
  .replace(/[\u0001\u0002]/g, "");

// Longest spelling first, not counting what may or may not follow it.
const size = (form: string): number => form.replace(/\(\?.*\)/, "").length;
const inText = (forms: string[]): RegExp => new RegExp([...forms].sort((a, b) => size(b) - size(a)).join("|"), "g");

const RULES: Rule[] = [
  ...ENTRIES.map(([term, forms]) => rule(term, inText(forms), (_matched, found) => mark(englishWord(term, found, false)))),
  ...ACTIONS.map(([term, forms]) => rule(term, inText(forms), () => mark(term))),
];

/** The Chinese text with the listed words of its English wording written in English. */
export function keepWordsInChinese(english: string, chinese: string): string {
  if (!HAS_CHINESE.test(chinese)) return chinese;
  // "Setting up" is not the Settings screen; "Grand Total" keeps its Chinese, which is the same word as "total".
  const source = english.replace(/setting(?!s)/gi, " ").replace(/grand total/gi, " ");
  const out = applyRules(RULES, source, chinese);
  return out === chinese ? chinese : spaced(out);
}
