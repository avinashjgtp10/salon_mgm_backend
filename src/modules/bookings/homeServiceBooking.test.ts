import { parseHomeServiceConfig, isHomeBookable, homeLeadMinutes, isAtOrAfter, travelWindow } from "./homeServiceBooking";

describe("online home service rules", () => {
    it("is off unless the salon turned it on, whatever the stored value looks like", () => {
        for (const raw of [undefined, null, "", "not json", "{}", '{"enabled":"true"}']) {
            expect(parseHomeServiceConfig(raw).enabled).toBe(false);
        }
        expect(parseHomeServiceConfig('{"enabled":true,"online_notice_hours":2}')).toEqual({ enabled: true, noticeMinutes: 120 });
        expect(parseHomeServiceConfig({ enabled: true })).toEqual({ enabled: true, noticeMinutes: 0 });
    });

    it("needs both the switch and a price on the service", () => {
        expect(isHomeBookable({ home_service_enabled: true, home_service_price: "500.00" })).toBe(true);
        expect(isHomeBookable({ home_service_enabled: true, home_service_price: null })).toBe(false);
        expect(isHomeBookable({ home_service_enabled: false, home_service_price: "500.00" })).toBe(false);
    });

    it("uses the owner's notice, but never less than the travel time", () => {
        expect(homeLeadMinutes({ enabled: true, noticeMinutes: 0 }, 30)).toBe(30);
        expect(homeLeadMinutes({ enabled: true, noticeMinutes: 120 }, 30)).toBe(120);
    });

    it("compares salon-local moments across days", () => {
        const earliest = { dateStr: "2026-12-02", minutes: 60 };
        expect(isAtOrAfter({ dateStr: "2026-12-01", minutes: 1380 }, earliest)).toBe(false);
        expect(isAtOrAfter({ dateStr: "2026-12-02", minutes: 59 }, earliest)).toBe(false);
        expect(isAtOrAfter({ dateStr: "2026-12-02", minutes: 60 }, earliest)).toBe(true);
        expect(isAtOrAfter({ dateStr: "2026-12-03", minutes: 0 }, earliest)).toBe(true);
    });

    it("keeps the travel window within the day", () => {
        expect(travelWindow(660, 60, 30)).toEqual({ start: 630, end: 750 });
        expect(travelWindow(10, 60, 30)).toEqual({ start: 0, end: 100 });
        expect(travelWindow(1400, 30, 30)).toEqual({ start: 1370, end: 1440 });
    });
});
