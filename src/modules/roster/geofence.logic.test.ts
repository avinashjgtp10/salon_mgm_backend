import { distanceMeters, geofenceFlag } from "./geofence.logic";

const branch = { latitude: 19.076, longitude: 72.8777, radius_m: 150 };

describe("geofence (QA plan P3-12 to P3-14)", () => {
    it("P3-12: 50 m from the branch is inside a 150 m radius, no flag", () => {
        const r = geofenceFlag({ latitude: 19.076 + 50 / 111_320, longitude: 72.8777 }, branch);
        expect(r.flag).toBeNull();
        expect(r.distance_m).toBeGreaterThan(40);
        expect(r.distance_m).toBeLessThan(60);
    });
    it("P3-13: 2 km away is flagged outside the branch", () => {
        const r = geofenceFlag({ latitude: 19.076 + 2000 / 111_320, longitude: 72.8777 }, branch);
        expect(r.flag).toBe("outside_branch");
        expect(r.distance_m).toBeGreaterThan(1900);
    });
    it("P3-14: no location from the phone is flagged unavailable", () => {
        expect(geofenceFlag({ latitude: null, longitude: null }, branch).flag).toBe("location_unavailable");
        expect(geofenceFlag(null, branch).flag).toBe("location_unavailable");
    });
    it("a branch without saved coordinates gives no flag", () => {
        expect(geofenceFlag({ latitude: 19, longitude: 72 }, { latitude: null, longitude: null, radius_m: 150 }).flag).toBeNull();
    });
    it("distance of the same point is 0", () => {
        expect(distanceMeters(19, 72, 19, 72)).toBe(0);
    });
});
