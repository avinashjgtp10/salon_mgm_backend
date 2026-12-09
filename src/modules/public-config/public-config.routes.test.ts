// GET /public/maps-config hands the web app the Google Maps browser key from the server's settings.

const mockConfig = { googleMaps: { browserKey: "" } };
jest.mock("../../config/env", () => ({ __esModule: true, default: mockConfig }));

import express from "express";
import request from "supertest";
import router from "./public-config.routes";

const app = express();
app.use("/public", router);

describe("GET /public/maps-config", () => {
  it("returns the configured key without needing a login", async () => {
    mockConfig.googleMaps.browserKey = "test-browser-key";
    const res = await request(app).get("/public/maps-config");
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ googleMapsApiKey: "test-browser-key" });
    expect(res.headers["cache-control"]).toBe("public, max-age=300");
  });

  it("returns null when no key is set, so the web app turns maps off", async () => {
    mockConfig.googleMaps.browserKey = "";
    const res = await request(app).get("/public/maps-config");
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ googleMapsApiKey: null });
  });
});
